// packages/pacio-core/server/methods/tocBundle.js
//
// Server methods for TOCBundle generation, import, and export.
// Assembles a document Bundle from a Composition and all section entry resources.

import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';
import { Random } from 'meteor/random';

import { isAdiDocument } from '../../lib/constants/AdiConstants';
import {
  methodAccess,
  isClinicalStaff,
  isKnownResourceType,
  authorizeImportedResource
} from '../methodAccess.js';

const TOC_BUNDLE_SCOPES = ['summary', 'full', 'everything'];

const TOC_BUNDLE_PROFILE = 'http://hl7.org/fhir/us/pacio-toc/StructureDefinition/TOC-Bundle';

/**
 * Generate a TOCBundle from a Composition and its referenced resources.
 * @param {string} compositionId - The _id of the Composition to bundle
 * @param {Object} [options] - { scope: 'summary' | 'full' | 'everything' }
 *   summary    — Composition + Patient + stored section refs + authors
 *   full       — summary plus the records backing each Continuity of Care
 *                section (server-side mirror of the ToC page's
 *                getSectionRecords matcher); section.entry gets populated
 *   everything — full plus every patient-matched record in every collection
 * @returns {Object} FHIR Bundle resource
 */
// Access: clinicians and administrators compile transfer bundles for any
// patient in the system, and every generation is audited (patient, scope,
// resource count). Anyone else may only bundle a Composition about a patient
// in their own record set, and only records about that patient are included.
async function generateTocBundle(params, context, methodName) {
    const access = methodAccess();
    const compositionId = access.assertPlainId(params.compositionId, 'compositionId');
    const options = params.options;

    const requestedScope = get(options, 'scope', 'full');
    if (!TOC_BUNDLE_SCOPES.includes(requestedScope)) {
      throw new Meteor.Error('invalid-params', 'scope must be one of: ' + TOC_BUNDLE_SCOPES.join(', '));
    }
    const scope = requestedScope;

    context.log.info('tocBundle.generate Generating TOCBundle', { compositionId, scope });

    // Find the Composition
    const Compositions = get(global, 'Collections.Compositions');
    if (!Compositions) {
      throw new Meteor.Error('not-available', 'Compositions collection not available');
    }

    const composition = await Compositions.findOneAsync({ _id: compositionId });
    if (!composition) {
      throw new Meteor.Error('not-found', 'Composition not found: ' + compositionId);
    }

    const caller = await access.requireCaller(context);
    const crossPatient = isClinicalStaff(caller);
    if (!crossPatient) {
      // Not a clinician: the Composition must be about one of the caller's own patients.
      await access.requireRecordAccess(context, composition);
    }

    // A record pulled in by reference (section entries, authors) rides along
    // only if this caller may see it: for a non-clinician, nothing about a
    // patient outside their own set.
    // boundPatientIds: the ids (Mongo _id and FHIR id) of the one patient this
    // Composition is about, filled in below once that patient is resolved.
    const boundPatientIds = new Set();
    function mayInclude(resource) {
      if (crossPatient) {
        return true;
      }
      if (get(resource, 'resourceType') === 'Patient') {
        return boundPatientIds.has(String(resource._id))
          || access.canAccessPatient(caller, String(resource._id));
      }
      const aboutPatientId = access.patientIdOfRecord(resource);
      return !aboutPatientId || boundPatientIds.has(aboutPatientId) || access.canAccessPatient(caller, aboutPatientId);
    }

    // Build the Bundle with de-duplicated entries (ResourceType/id keyed).
    const entries = [];
    const addedKeys = new Set();

    function addEntry(resource) {
      if (!resource || !get(resource, 'resourceType')) return;
      if (!mayInclude(resource)) {
        context.log.warn('tocBundle.generate left out a referenced record the caller cannot reach', { resourceType: get(resource, 'resourceType') });
        return;
      }
      const rid = get(resource, 'id', resource._id);
      const key = get(resource, 'resourceType') + '/' + rid;
      if (addedKeys.has(key)) return;
      addedKeys.add(key);
      entries.push({
        fullUrl: 'urn:uuid:' + rid,
        resource: sanitizeResource(resource)
      });
    }

    // First entry must be the Composition (bdl-11). Sanitize a copy now; the
    // full/everything scopes populate its section.entry below before the
    // bundle ships.
    const outboundComposition = sanitizeResource(composition);
    const compositionKey = 'Composition/' + get(composition, 'id', composition._id);
    addedKeys.add(compositionKey);
    entries.push({
      fullUrl: 'urn:uuid:' + get(composition, 'id', composition._id),
      resource: outboundComposition
    });

    // Add patient
    const patientRef = get(composition, 'subject.reference', '');
    const patientId = patientRef.replace('Patient/', '').replace('urn:uuid:', '');

    let patient = null;
    if (patientId) {
      patient = await findResource('Patients', patientId);
      // The access check above already tied this caller to patientId.
      boundPatientIds.add(patientId);
      if (patient) {
        boundPatientIds.add(String(patient._id));
        if (typeof patient.id === 'string' && patient.id.length > 0) {
          boundPatientIds.add(patient.id);
        }
        addEntry(patient);
      }
    }

    // Collect all entry references already stored on sections
    const sections = get(composition, 'section', []);
    const processedRefs = new Set();

    for (let i = 0; i < sections.length; i++) {
      const sectionEntries = get(sections[i], 'entry', []);
      for (let j = 0; j < sectionEntries.length; j++) {
        const ref = get(sectionEntries[j], 'reference', '');
        if (ref && !processedRefs.has(ref)) {
          processedRefs.add(ref);
          const resource = await resolveReference(ref);
          if (resource) {
            addEntry(resource);
          }
        }
      }
    }

    // Add author resources
    const authors = get(composition, 'author', []);
    for (let i = 0; i < authors.length; i++) {
      const authorRef = get(authors[i], 'reference', '');
      if (authorRef && !processedRefs.has(authorRef)) {
        processedRefs.add(authorRef);
        const resource = await resolveReference(authorRef);
        if (resource) {
          addEntry(resource);
        }
      }
    }

    // full / everything — gather the records backing the Continuity of Care
    // sections (the ToC page derives these reactively; the stored Composition's
    // section.entry arrays are empty) and populate the outbound section refs.
    if ((scope === 'full' || scope === 'everything') && patientId) {
      const query = patientReferenceQuery(patient, patientId);
      const sectionRecords = await gatherSectionRecords(query);

      const outboundSections = get(outboundComposition, 'section', []);
      outboundSections.forEach(function(section) {
        const sectionCode = get(section, 'code.coding.0.code', '');
        const records = sectionRecords[sectionCode] || [];
        if (records.length === 0) return;
        const existing = Array.isArray(section.entry) ? section.entry : [];
        const existingRefs = new Set(existing.map(function(e) { return get(e, 'reference', ''); }));
        records.forEach(function(record) {
          const rid = get(record, 'id', record._id);
          const urn = 'urn:uuid:' + rid;
          if (!existingRefs.has(urn)) {
            existing.push({ reference: urn });
            existingRefs.add(urn);
          }
          addEntry(record);
        });
        section.entry = existing;
      });

      // Records whose section didn't survive into this Composition still ride
      // along in the bundle — the receiving system gets the data either way.
      Object.keys(sectionRecords).forEach(function(sectionCode) {
        sectionRecords[sectionCode].forEach(addEntry);
      });
    }

    // everything — sweep every collection for patient-matched records.
    if (scope === 'everything' && patientId) {
      const query = patientReferenceQuery(patient, patientId);
      const collections = get(global, 'Collections', {});
      // FHIR resource collections only: never an operational collection that
      // happens to carry a subject/patient reference.
      const collectionNames = Object.keys(collections).filter(function(name) {
        return name !== 'Patients' && name.slice(-1) === 's' && isKnownResourceType(name.slice(0, -1));
      });
      for (let i = 0; i < collectionNames.length; i++) {
        const records = await fetchPatientScoped(collectionNames[i], query);
        records.forEach(addEntry);
      }
    }

    const bundle = {
      resourceType: 'Bundle',
      id: Random.id(),
      meta: {
        profile: [TOC_BUNDLE_PROFILE],
        lastUpdated: new Date().toISOString()
      },
      identifier: {
        system: 'urn:ietf:rfc:3986',
        value: 'urn:uuid:' + Random.id()
      },
      type: 'document',
      timestamp: new Date().toISOString(),
      entry: entries
    };

    context.log.info('tocBundle.generate Bundle created', { entryCount: entries.length });

    // Every generation is recorded: who compiled which patient's record, at
    // what scope, and how many resources left the server in the bundle.
    await access.audit(context, {
      method: methodName || 'pacio.tocBundle.generate',
      action: 'read',
      patientId: patientId || undefined,
      resourceType: 'Composition',
      resourceId: compositionId,
      count: entries.length,
      description: 'Transfer of Care bundle generated (scope: ' + scope + ', ' + entries.length + ' resources)'
        + (crossPatient ? '' : '; own record')
    });

    return bundle;
}

Meteor.ServerMethods.define('pacio.tocBundle.generate', {
  description: 'Assemble a TOC (Transfer of Care) document Bundle from a Composition',
  phi: true,
  // Signed-in callers; the handler binds a non-clinician to their own patient
  // set and audits every generation (see generateTocBundle).
  allow: 'authenticated',
  positionalParams: ['compositionId', 'options'],
  schemaObject: {
    type: 'object',
    properties: { compositionId: { type: 'string' }, options: { type: 'object' } },
    required: ['compositionId']
  }
}, async function(params, context) {
    return await generateTocBundle(params, context, 'pacio.tocBundle.generate');
});

/**
 * Import a TOCBundle -- parse and store resources into collections.
 * @param {Object} bundleJson - FHIR Bundle resource
 * @returns {{ importedCount, errors }}
 */
Meteor.ServerMethods.define('pacio.tocBundle.import', {
  description: 'Import a TOC document Bundle, upserting its resources into collections',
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

    context.log.info('tocBundle.import Importing TOCBundle');

    if (get(bundleJson, 'resourceType') !== 'Bundle') {
      throw new Meteor.Error('invalid-resource', 'Expected a Bundle resource');
    }

    const access = methodAccess();
    const caller = await access.requireCaller(context);

    const entries = Array.isArray(get(bundleJson, 'entry')) ? bundleJson.entry : [];
    let importedCount = 0;
    const errors = [];
    const patientIds = [];

    for (let i = 0; i < entries.length; i++) {
      const resource = get(entries[i], 'resource');
      if (!resource || typeof resource !== 'object') continue;

      const resourceType = String(get(resource, 'resourceType', 'unknown')).slice(0, 60);

      try {
        // Set _id from id if not present
        if (!resource._id && resource.id) {
          resource._id = resource.id;
        }
        if (!resource._id) {
          resource._id = Random.id();
          resource.id = resource._id;
        }

        // Known resource type, no operator keys, and a record this caller may write.
        const collection = await authorizeImportedResource(access, caller, resource);

        // Upsert to avoid duplicates
        await collection.updateAsync(
          { _id: resource._id },
          { $set: resource },
          { upsert: true }
        );
        importedCount++;
        const aboutPatientId = resourceType === 'Patient' ? resource._id : access.patientIdOfRecord(resource);
        if (aboutPatientId && !patientIds.includes(aboutPatientId)) {
          patientIds.push(aboutPatientId);
        }
      } catch (error) {
        context.log.warn('tocBundle.import entry not imported', { resourceType: resourceType, reason: get(error, 'reason', error.message) });
        errors.push(resourceType + '/' + String(get(resource, '_id', '')).slice(0, 80) + ': ' + get(error, 'reason', error.message));
      }
    }

    await access.audit(context, {
      method: 'pacio.tocBundle.import',
      action: 'create',
      patientId: patientIds.length === 1 ? patientIds[0] : undefined,
      resourceType: 'Bundle',
      count: importedCount,
      description: 'Transfer of Care bundle imported (' + importedCount + ' resources, ' + errors.length + ' refused or failed, '
        + patientIds.length + ' patient(s))'
    });

    context.log.info('tocBundle.import Imported resources', { importedCount, errorCount: errors.length });
    return { importedCount: importedCount, errors: errors };
});

/**
 * Export a TOCBundle as downloadable JSON.
 * Wrapper around generate that returns a stringified version.
 */
Meteor.ServerMethods.define('pacio.tocBundle.export', {
  description: 'Export a TOC document Bundle for a Composition as pretty-printed JSON',
  phi: true,
  // Same access rule and audit as pacio.tocBundle.generate.
  allow: 'authenticated',
  positionalParams: ['compositionId'],
  schemaObject: {
    type: 'object',
    properties: { compositionId: { type: 'string' } },
    required: ['compositionId']
  }
}, async function(params, context) {
    // Runs the generator in-process with this call's own context, so the
    // caller's identity (and the access check and audit that depend on it)
    // carries through on every transport.
    const bundle = await generateTocBundle({ compositionId: params.compositionId }, context, 'pacio.tocBundle.export');
    return JSON.stringify(bundle, null, 2);
});

/**
 * Find a resource by ID in global.Collections.
 */
async function findResource(collectionName, resourceId) {
  const collection = get(global, 'Collections.' + collectionName);
  if (!collection) return null;

  if (typeof collection.findOneAsync === 'function') {
    let resource = await collection.findOneAsync({ _id: resourceId });
    if (!resource) {
      resource = await collection.findOneAsync({ id: resourceId });
    }
    return resource;
  }
  return null;
}

/**
 * Match on BOTH reference fields and every id/URN variant: most clinical
 * resources use subject.reference, but AllergyIntolerance, Immunization,
 * NutritionOrder, and Device are patient.reference per FHIR R4. Mirrors the
 * ToC page's query builder.
 */
function patientReferenceQuery(patient, patientId) {
  const ids = new Set();
  if (patientId) ids.add(patientId);
  if (patient) {
    if (patient.id) ids.add(patient.id);
    if (patient._id) ids.add(patient._id);
  }
  const refs = [];
  ids.forEach(function(id) {
    refs.push('Patient/' + id);
    refs.push('urn:uuid:' + id);
  });
  return {
    $or: [
      { 'subject.reference': { $in: refs } },
      { 'patient.reference': { $in: refs } }
    ]
  };
}

/**
 * Fetch every record in a collection matching the patient query. Missing
 * collections and query errors resolve to an empty list — a transfer bundle
 * should never fail because one optional collection isn't registered.
 */
async function fetchPatientScoped(collectionName, query) {
  const collection = get(global, 'Collections.' + collectionName);
  if (!collection || typeof collection.find !== 'function') return [];
  try {
    return await collection.find(query).fetchAsync();
  } catch (error) {
    console.warn('[pacio.tocBundle.generate] Skipping ' + collectionName + ':', error.message);
    return [];
  }
}

function resourceHasCategory(resource, code) {
  return (get(resource, 'category', []) || []).some(function(cat) {
    return (get(cat, 'coding', []) || []).some(function(coding) { return coding.code === code; });
  });
}

function qrMatches(questionnaireResponse, regex) {
  return regex.test(get(questionnaireResponse, 'questionnaire', '') || '');
}

/**
 * Server-side mirror of TransitionOfCarePage's getSectionRecords: the records
 * backing each Continuity of Care section, keyed by section id (the section
 * code the page writes into composition.section[].code.coding[0].code).
 * Keep the two matchers in sync when section rules change.
 */
async function gatherSectionRecords(query) {
  const [
    conditions, medicationRequests, medicationStatements, allergyIntolerances,
    immunizations, observations, procedures, carePlans, careTeams,
    serviceRequests, nutritionOrders, devices, questionnaireResponses,
    documentReferences, encounters
  ] = await Promise.all([
    fetchPatientScoped('Conditions', query),
    fetchPatientScoped('MedicationRequests', query),
    fetchPatientScoped('MedicationStatements', query),
    fetchPatientScoped('AllergyIntolerances', query),
    fetchPatientScoped('Immunizations', query),
    fetchPatientScoped('Observations', query),
    fetchPatientScoped('Procedures', query),
    fetchPatientScoped('CarePlans', query),
    fetchPatientScoped('CareTeams', query),
    fetchPatientScoped('ServiceRequests', query),
    fetchPatientScoped('NutritionOrders', query),
    fetchPatientScoped('Devices', query),
    fetchPatientScoped('QuestionnaireResponses', query),
    fetchPatientScoped('DocumentReferences', query),
    fetchPatientScoped('Encounters', query)
  ]);

  // Medication resources are definitional (not patient-scoped) — carry only
  // the ones the patient's requests/statements actually reference.
  const medicationRefs = new Set();
  medicationRequests.concat(medicationStatements).forEach(function(record) {
    const ref = get(record, 'medicationReference.reference', '');
    if (ref.indexOf('Medication/') === 0) medicationRefs.add(ref);
  });
  const medications = [];
  for (const ref of medicationRefs) {
    const medication = await resolveReference(ref);
    if (medication) medications.push(medication);
  }

  return {
    'diagnoses': conditions,
    'medications': medications.concat(medicationRequests, medicationStatements),
    'allergies': allergyIntolerances,
    'functional-status': observations.filter(function(o) { return resourceHasCategory(o, 'functional-status'); })
      .concat(questionnaireResponses.filter(function(qr) { return qrMatches(qr, /promis-?10|global[-\s]?health|pfe|function|mobility|adl/i); })),
    'cognitive-status': questionnaireResponses.filter(function(qr) { return qrMatches(qr, /bims|brief[-\s]?interview|mental[-\s]?status|cognit|moca|mmse/i); }),
    'care-preferences': carePlans,
    'care-team': careTeams,
    'discharge-instructions': documentReferences.filter(function(d) { return !isAdiDocument(d); }),
    'advance-directives': documentReferences.filter(isAdiDocument),
    'nutrition': nutritionOrders,
    'skin-conditions': observations.filter(function(o) {
      return resourceHasCategory(o, 'exam') || (get(o, 'code.text', '') || '').toLowerCase().includes('skin');
    }),
    'immunizations': immunizations,
    'vital-signs': observations.filter(function(o) { return resourceHasCategory(o, 'vital-signs'); }),
    'social-history': observations.filter(function(o) { return resourceHasCategory(o, 'social-history'); }),
    'equipment': devices,
    'encounters': encounters,
    'procedures': procedures,
    'results': observations.filter(function(o) { return resourceHasCategory(o, 'laboratory'); }),
    'follow-up': serviceRequests,
    'behavioral-health': questionnaireResponses.filter(function(qr) { return qrMatches(qr, /gad-?7|phq|depress|anx|behav|pain[-\s]?interference/i); })
  };
}

/**
 * Resolve a FHIR reference (e.g., "Patient/123") to a resource.
 */
async function resolveReference(reference) {
  if (!reference) return null;

  const parts = reference.replace('urn:uuid:', '').split('/');
  if (parts.length < 2) return null;

  const resourceType = parts[parts.length - 2] || parts[0];
  const resourceId = parts[parts.length - 1];
  // The reference comes from a stored (possibly imported) Composition: it may
  // only name a FHIR resource type this package bundles, never an arbitrary
  // server collection.
  if (!isKnownResourceType(resourceType) || !resourceId) {
    return null;
  }
  const collectionName = resourceType + 's';

  return await findResource(collectionName, resourceId);
}

/**
 * Remove MongoDB-specific fields from a resource for export. `_id` must NOT
 * ride along: in FHIR JSON an underscore-prefixed key ("_id") means
 * "extensions of the id primitive", so external servers (HAPI-0450) reject the
 * whole payload as unparseable. The FHIR id lives in `id`; backfill it from
 * `_id` when absent, then drop the Mongo fields.
 */
function sanitizeResource(resource) {
  const clean = JSON.parse(JSON.stringify(resource || {}));
  if (!clean.id && clean._id) {
    clean.id = clean._id;
  }
  delete clean._id;
  delete clean._document;
  return clean;
}
