// imports/api/imageGeneration/methods.js
//
// Portrait methods: history (first section) and generation (second section).
// All access goes through resolvePatientForPhotoWrite: owner or admin/sysadmin.

import { Meteor } from 'meteor/meteor';
import { Random } from 'meteor/random';
import { get } from 'lodash';
import { Patients } from '../../lib/schemas/SimpleSchemas/Patients';
import { DocumentReferences } from '../../lib/schemas/SimpleSchemas/DocumentReferences';
import { resolvePatientForPhotoWrite } from '../patients/photoAccess.js';
import portraitHistoryModule from '../../../server/lib/portraitHistory.js';
const {
  buildPortraitDocumentReference, stripPortraitData, readPortraitProvenance,
  portraitHistoryQuery, PORTRAIT_TYPE_CODE
} = portraitHistoryModule;

const log = (Meteor.Logger ? Meteor.Logger.for('Portraits') : console);

function summarize(documentReference) {
  const provenance = readPortraitProvenance(documentReference);
  return {
    documentReferenceId: documentReference._id,
    date: get(documentReference, 'date', ''),
    prompt: get(documentReference, 'description', ''),
    contentType: get(documentReference, 'content.0.attachment.contentType', 'image/jpeg'),
    source: provenance.source,
    role: provenance.role,
    houseStyleName: provenance.houseStyleName,
    provider: provenance.provider
  };
}

// Load a portrait DocumentReference and check the caller may touch its patient.
async function resolvePortrait(documentReferenceId, userId) {
  if (!documentReferenceId || typeof documentReferenceId !== 'string') {
    throw new Meteor.Error('not-found', 'Portrait not found');
  }
  const documentReference = await DocumentReferences.findOneAsync({ _id: documentReferenceId });
  if (!documentReference || get(documentReference, 'type.coding.0.code') !== PORTRAIT_TYPE_CODE) {
    throw new Meteor.Error('not-found', 'Portrait not found');
  }
  const patientId = String(get(documentReference, 'subject.reference', '')).replace(/^Patient\//, '');
  const resolved = await resolvePatientForPhotoWrite(patientId, userId);
  return { documentReference: documentReference, patient: resolved.patient, user: resolved.user };
}

Meteor.ServerMethods.define('portraits.history', {
  description: 'List a patient\'s past portraits, newest first, without image data.',
  phi: true,
  schemaObject: {
    type: 'object',
    properties: { patientId: { type: 'string' } },
    required: ['patientId']
  }
}, async function(params, context) {
  const resolved = await resolvePatientForPhotoWrite(params.patientId, context.userId);
  const records = await DocumentReferences.find(
    portraitHistoryQuery(resolved.patient),
    { sort: { date: -1 }, limit: 100, fields: { 'content.attachment.data': 0 } }
  ).fetchAsync();
  return records.map(function(record) { return summarize(stripPortraitData(record)); });
});

Meteor.ServerMethods.define('portraits.get', {
  description: 'Return one past portrait including its image.',
  phi: true,
  schemaObject: {
    type: 'object',
    properties: { documentReferenceId: { type: 'string' } },
    required: ['documentReferenceId']
  }
}, async function(params, context) {
  const resolved = await resolvePortrait(params.documentReferenceId, context.userId);
  const summary = summarize(resolved.documentReference);
  summary.data = get(resolved.documentReference, 'content.0.attachment.data', '');
  return summary;
});

Meteor.ServerMethods.define('portraits.restore', {
  description: 'Make a past portrait the current photo again and record that in the history.',
  phi: true,
  schemaObject: {
    type: 'object',
    properties: { documentReferenceId: { type: 'string' } },
    required: ['documentReferenceId']
  }
}, async function(params, context) {
  const resolved = await resolvePortrait(params.documentReferenceId, context.userId);
  const attachment = get(resolved.documentReference, 'content.0.attachment', {});
  if (!attachment.data) {
    throw new Meteor.Error('not-found', 'That portrait has no stored image');
  }
  const photo = [{ contentType: get(attachment, 'contentType', 'image/jpeg'), data: attachment.data }];
  log.phi('[portraits.restore] Restoring portrait', { patientId: resolved.patient._id }, { action: 'update' });
  await Patients.updateAsync({ _id: resolved.patient._id }, { $set: { photo: photo } });

  const previous = readPortraitProvenance(resolved.documentReference);
  const newId = Random.id();
  await DocumentReferences.insertAsync(buildPortraitDocumentReference({
    id: newId,
    patient: resolved.patient,
    userId: context.userId,
    userDisplay: get(resolved, 'user.username', ''),
    attachment: photo[0],
    portrait: {
      source: 'restored',
      prompt: get(resolved.documentReference, 'description', ''),
      provider: previous.provider,
      model: previous.model,
      role: previous.role
    },
    houseStyleName: previous.houseStyleName,
    now: new Date()
  }));
  return { restored: true, documentReferenceId: newId };
});
