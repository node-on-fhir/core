// packages/pacio-core/server/methods/pfeExchange.js
//
// Server methods for PFE data exchange (HIE simulation).
// Exports and imports PFE assessment bundles.

import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';
import { Random } from 'meteor/random';
import { methodAccess, authorizeImportedResource } from '../methodAccess.js';

/**
 * Export a PFE transaction Bundle for specific assessments.
 */
Meteor.ServerMethods.define('pacio.pfeExchange.exportBundle', {
  description: 'Export a PFE transaction Bundle of a patient\'s assessment resources',
  phi: true,
  // Signed-in callers; the handler binds patientId to the caller's patient
  // access and audits the export.
  allow: 'authenticated',
  positionalParams: ['patientId', 'assessmentIds'],
  schemaObject: {
    type: 'object',
    properties: {
      patientId: { type: 'string' },
      assessmentIds: { type: 'array', items: { type: 'string' } }
    },
    required: ['patientId']
  }
}, async function(params, context) {
    const patientId = params.patientId;
    const assessmentIds = params.assessmentIds;

    context.log.debug('pfeExchange.exportBundle Exporting for patient', { patientId });

    const access = methodAccess();
    await access.requirePatientAccess(context, patientId);
    if (assessmentIds !== undefined && assessmentIds !== null) {
      if (!Array.isArray(assessmentIds)) {
        throw new Meteor.Error('invalid-params', 'assessmentIds must be a list of ids.');
      }
      assessmentIds.forEach(function(assessmentId) { access.assertPlainId(assessmentId, 'assessmentIds'); });
    }

    const entries = [];
    const patientRef = 'Patient/' + patientId;

    // Get Patient resource
    const Patients = get(global, 'Collections.Patients');
    if (Patients) {
      let patient = await Patients.findOneAsync({ _id: patientId });
      if (!patient) {
        patient = await Patients.findOneAsync({ id: patientId });
      }
      if (patient) {
        entries.push({
          fullUrl: 'urn:uuid:' + get(patient, 'id', patient._id),
          resource: patient,
          request: { method: 'POST', url: 'Patient' }
        });
      }
    }

    // Get QuestionnaireResponses
    const QuestionnaireResponses = get(global, 'Collections.QuestionnaireResponses');
    if (QuestionnaireResponses) {
      const query = {
        'subject.reference': { $in: [patientRef, 'urn:uuid:' + patientId] }
      };

      // Filter by specific assessment IDs if provided
      if (assessmentIds && assessmentIds.length > 0) {
        query._id = { $in: assessmentIds };
      }

      const qrs = await QuestionnaireResponses.find(query).fetchAsync();
      qrs.forEach(function(qr) {
        entries.push({
          fullUrl: 'urn:uuid:' + get(qr, 'id', qr._id),
          resource: qr,
          request: { method: 'POST', url: 'QuestionnaireResponse' }
        });
      });
    }

    // Get PFE Observations
    const Observations = get(global, 'Collections.Observations');
    if (Observations) {
      const obsQuery = {
        'subject.reference': { $in: [patientRef, 'urn:uuid:' + patientId] },
        'category.coding.code': 'survey'
      };

      const obs = await Observations.find(obsQuery).fetchAsync();
      obs.forEach(function(ob) {
        entries.push({
          fullUrl: 'urn:uuid:' + get(ob, 'id', ob._id),
          resource: ob,
          request: { method: 'POST', url: 'Observation' }
        });
      });
    }

    const bundle = {
      resourceType: 'Bundle',
      id: Random.id(),
      type: 'transaction',
      timestamp: new Date().toISOString(),
      meta: {
        tag: [{
          system: 'http://hl7.org/fhir/us/pacio-pfe',
          code: 'pfe-exchange',
          display: 'PFE Data Exchange Bundle'
        }]
      },
      entry: entries
    };

    context.log.info('pfeExchange.exportBundle Bundle created', { entryCount: entries.length });
    await access.audit(context, {
      method: 'pacio.pfeExchange.exportBundle',
      action: 'read',
      patientId: patientId,
      resourceType: 'Bundle',
      count: entries.length,
      description: 'PFE exchange bundle exported (' + entries.length + ' resources)'
    });
    return bundle;
});

/**
 * Import a PFE Bundle -- parse and store resources.
 */
Meteor.ServerMethods.define('pacio.pfeExchange.importBundle', {
  description: 'Import a PFE transaction Bundle, upserting its resources into local collections',
  phi: true,
  // Signed-in callers; each entry is authorized in the handler
  // (authorizeImportedResource): clinicians import for any patient, anyone
  // else only into their own record, and the import is audited.
  allow: 'authenticated',
  positionalParams: ['bundleJson'],
  schemaObject: {
    type: 'object',
    properties: { bundleJson: { type: 'object' } },
    required: ['bundleJson']
  }
}, async function(params, context) {
    const bundleJson = params.bundleJson;

    context.log.info('pfeExchange.importBundle Importing PFE bundle');

    if (get(bundleJson, 'resourceType') !== 'Bundle') {
      throw new Meteor.Error('invalid-resource', 'Expected a Bundle resource');
    }

    const access = methodAccess();
    const caller = await access.requireCaller(context);

    const entries = Array.isArray(get(bundleJson, 'entry')) ? bundleJson.entry : [];
    let importedCount = 0;
    const errors = [];
    const importedResources = [];
    const patientIds = [];

    for (let i = 0; i < entries.length; i++) {
      const resource = get(entries[i], 'resource');
      if (!resource || typeof resource !== 'object') continue;

      const resourceType = String(get(resource, 'resourceType', 'unknown')).slice(0, 60);

      try {
        if (!resource._id && resource.id) {
          resource._id = resource.id;
        }
        if (!resource._id) {
          resource._id = Random.id();
          resource.id = resource._id;
        }

        // Known resource type, no operator keys, and a record this caller may write.
        const collection = await authorizeImportedResource(access, caller, resource);

        // Tag as imported
        if (!resource.meta || typeof resource.meta !== 'object') resource.meta = {};
        if (!Array.isArray(resource.meta.tag)) resource.meta.tag = [];
        resource.meta.tag.push({
          system: 'http://hl7.org/fhir/us/pacio-pfe',
          code: 'imported',
          display: 'Imported via PFE exchange'
        });
        resource.meta.lastUpdated = new Date().toISOString();

        await collection.updateAsync(
          { _id: resource._id },
          { $set: resource },
          { upsert: true }
        );

        importedCount++;
        importedResources.push({
          resourceType: resourceType,
          id: resource._id
        });
        const aboutPatientId = resourceType === 'Patient' ? resource._id : access.patientIdOfRecord(resource);
        if (aboutPatientId && !patientIds.includes(aboutPatientId)) {
          patientIds.push(aboutPatientId);
        }
      } catch (error) {
        context.log.warn('pfeExchange.importBundle entry not imported', { resourceType: resourceType, reason: get(error, 'reason', error.message) });
        errors.push(resourceType + '/' + String(get(resource, '_id', '')).slice(0, 80) + ': ' + get(error, 'reason', error.message));
      }
    }

    await access.audit(context, {
      method: 'pacio.pfeExchange.importBundle',
      action: 'create',
      patientId: patientIds.length === 1 ? patientIds[0] : undefined,
      resourceType: 'Bundle',
      count: importedCount,
      description: 'PFE exchange bundle imported (' + importedCount + ' resources, ' + errors.length + ' refused or failed, '
        + patientIds.length + ' patient(s))'
    });

    context.log.info('pfeExchange.importBundle Imported resources', { importedCount });
    return {
      importedCount: importedCount,
      errors: errors,
      importedResources: importedResources
    };
});
