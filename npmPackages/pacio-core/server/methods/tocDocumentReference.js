// packages/pacio-core/server/methods/tocDocumentReference.js
//
// Server methods for TOCDocumentReference CRUD operations.

import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';
import { Random } from 'meteor/random';
import { methodAccess, patientIdFromReference } from '../methodAccess.js';

const DOCUMENT_REFERENCE_STATUSES = ['current', 'superseded', 'entered-in-error'];

const TOC_DOC_REF_PROFILE = 'http://hl7.org/fhir/us/pacio-toc/StructureDefinition/TOC-DocumentReference';

/**
 * Create a TOCDocumentReference.
 */
Meteor.ServerMethods.define('pacio.tocDocumentReference.create', {
  description: 'Create a TOC (Transfer of Care) DocumentReference',
  phi: true,
  // Signed-in callers; the handler binds the document's subject to a patient
  // the caller may reach (their own record, or a clinician / administrator)
  // and audits the creation.
  allow: 'authenticated',
  positionalParams: ['data'],
  schemaObject: {
    type: 'object',
    properties: { data: { type: 'object' } },
    required: ['data']
  }
}, async function(params, context) {
    const data = params.data;

    context.log.info('tocDocumentReference.create Creating TOC DocumentReference');

    // The document is filed under data.subject.reference: that must be a
    // patient this caller may reach. Nothing in data may carry operator keys.
    const access = methodAccess();
    access.assertNoOperators(data, 'data');
    const subjectPatientId = patientIdFromReference(get(data, 'subject.reference'));
    await access.requirePatientAccess(context, subjectPatientId);
    if (get(data, 'status') !== undefined && !DOCUMENT_REFERENCE_STATUSES.includes(data.status)) {
      throw new Meteor.Error('invalid-params', 'status must be one of: ' + DOCUMENT_REFERENCE_STATUSES.join(', '));
    }
    if (data.compositionId) {
      access.assertPlainId(data.compositionId, 'compositionId');
    }

    const docRefId = Random.id();
    const docRef = {
      resourceType: 'DocumentReference',
      _id: docRefId,
      id: docRefId,
      meta: {
        profile: [TOC_DOC_REF_PROFILE],
        lastUpdated: new Date().toISOString()
      },
      status: get(data, 'status', 'current'),
      type: {
        coding: [{
          system: 'http://loinc.org',
          code: '18761-7',
          display: 'Transfer Summary Note'
        }]
      },
      category: get(data, 'category', [{
        coding: [{
          system: 'http://hl7.org/fhir/us/core/CodeSystem/us-core-documentreference-category',
          code: 'clinical-note',
          display: 'Clinical Note'
        }]
      }]),
      subject: get(data, 'subject', {}),
      date: get(data, 'date', new Date().toISOString()),
      author: get(data, 'author', [{
        reference: 'Practitioner/' + context.userId
      }]),
      description: get(data, 'description', ''),
      content: get(data, 'content', [{
        attachment: {
          contentType: 'application/fhir+json',
          creation: new Date().toISOString()
        }
      }]),
      context: get(data, 'context', {})
    };

    // Link to Composition if provided
    if (data.compositionId) {
      docRef.content[0].attachment.url = 'Composition/' + data.compositionId;
      docRef.context.related = [{
        reference: 'Composition/' + data.compositionId
      }];
    }

    const DocumentReferences = get(global, 'Collections.DocumentReferences');
    if (DocumentReferences && typeof DocumentReferences.insertAsync === 'function') {
      await DocumentReferences.insertAsync(docRef);
      context.log.info('tocDocumentReference.create Created', { docRefId });
      await access.audit(context, {
        method: 'pacio.tocDocumentReference.create',
        action: 'create',
        patientId: subjectPatientId,
        resourceType: 'DocumentReference',
        resourceId: docRefId,
        description: 'Transfer of Care DocumentReference created'
      });
    } else {
      throw new Meteor.Error('not-available', 'DocumentReferences collection not available');
    }

    return docRefId;
});

/**
 * Update a TOCDocumentReference.
 */
Meteor.ServerMethods.define('pacio.tocDocumentReference.update', {
  description: 'Update a TOC (Transfer of Care) DocumentReference',
  phi: true,
  // Signed-in callers; the handler loads the document and binds it to a
  // patient the caller may reach before changing it, and audits the change.
  allow: 'authenticated',
  positionalParams: ['docRefId', 'updates'],
  schemaObject: {
    type: 'object',
    properties: { docRefId: { type: 'string' }, updates: { type: 'object' } },
    required: ['docRefId', 'updates']
  }
}, async function(params, context) {
    const docRefId = params.docRefId;
    const updates = params.updates;

    context.log.info('tocDocumentReference.update Updating', { docRefId });

    const DocumentReferences = get(global, 'Collections.DocumentReferences');
    if (!DocumentReferences) {
      throw new Meteor.Error('not-available', 'DocumentReferences collection not available');
    }

    const access = methodAccess();
    access.assertPlainId(docRefId, 'docRefId');
    access.assertNoOperators(updates, 'updates');

    const existing = await DocumentReferences.findOneAsync({ _id: docRefId });
    if (!existing) {
      throw new Meteor.Error('not-found', 'DocumentReference not found: ' + docRefId);
    }

    // The caller must be able to reach the patient this document is about.
    await access.requireRecordAccess(context, existing);
    if (updates.status !== undefined && updates.status !== null && updates.status !== ''
        && !DOCUMENT_REFERENCE_STATUSES.includes(updates.status)) {
      throw new Meteor.Error('invalid-params', 'status must be one of: ' + DOCUMENT_REFERENCE_STATUSES.join(', '));
    }
    if (updates.description !== undefined && updates.description !== null && typeof updates.description !== 'string') {
      throw new Meteor.Error('invalid-params', 'description must be text.');
    }

    const updateFields = {};
    if (updates.status) updateFields.status = updates.status;
    if (updates.description) updateFields.description = updates.description;
    if (updates.content) updateFields.content = updates.content;
    if (updates.category) updateFields.category = updates.category;
    updateFields['meta.lastUpdated'] = new Date().toISOString();

    await DocumentReferences.updateAsync(
      { _id: docRefId },
      { $set: updateFields }
    );

    context.log.info('tocDocumentReference.update Updated', { docRefId });
    await access.audit(context, {
      method: 'pacio.tocDocumentReference.update',
      action: 'update',
      patientId: access.patientIdOfRecord(existing) || undefined,
      resourceType: 'DocumentReference',
      resourceId: docRefId,
      description: 'Transfer of Care DocumentReference updated'
    });
    return 1;
});
