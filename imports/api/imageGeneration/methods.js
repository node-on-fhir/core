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
import patientPhotoListModule from '../../../server/lib/patientPhotoList.js';
const { buildPhotoList } = patientPhotoListModule;
const {
  buildPortraitDocumentReference, stripPortraitData, readPortraitProvenance,
  portraitHistoryQuery, portraitPatientMongoId, PORTRAIT_TYPE_CODE
} = portraitHistoryModule;

import { ImageGeneration } from './ImageGeneration.js';
import { getApiKeyForProvider } from '../userApiKeys/methods.js';
import portraitPromptModule from '../../../server/lib/portraitPrompt.js';
const { composePortraitPrompt } = portraitPromptModule;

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
  // Resolve the patient by the MongoDB _id recorded on the portrait, never by
  // parsing the FHIR reference (a FHIR id can equal another patient's _id).
  const patientMongoId = portraitPatientMongoId(documentReference);
  if (!patientMongoId) {
    throw new Meteor.Error('not-found', 'Portrait not found');
  }
  const resolved = await resolvePatientForPhotoWrite(patientMongoId, userId);
  if (resolved.patient._id !== patientMongoId) {
    throw new Meteor.Error('not-found', 'Portrait not found');
  }
  return { documentReference: documentReference, patient: resolved.patient, user: resolved.user };
}

Meteor.ServerMethods.define('portraits.history', {
  allow: 'authenticated',
  // Patient-bound internally via resolvePatientForPhotoWrite(patientId)
  // (linked patient owner or admin/sysadmin).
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
  allow: 'authenticated',
  // Patient-bound internally via resolvePortrait (resolvePatientForPhotoWrite).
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
  allow: 'authenticated',
  // Patient-bound internally via resolvePortrait (resolvePatientForPhotoWrite).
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
  // the restored portrait becomes photo[0]; the urls of earlier photos stay behind it
  const photo = buildPhotoList({ contentType: get(attachment, 'contentType', 'image/jpeg'), data: attachment.data }, resolved.patient.photo);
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

// ── Generation ─────────────────────────────────────────────────────────────

function imageGenerationSettings() {
  return {
    enabled: get(Meteor, 'settings.public.imageGeneration.enabled', false) === true,
    allowReferencePhoto: get(Meteor, 'settings.public.imageGeneration.allowReferencePhoto', false) === true,
    houseStyleName: String(get(Meteor, 'settings.public.imageGeneration.houseStyleName', '') || ''),
    houseStyle: String(get(Meteor, 'settings.private.imageGeneration.houseStyle', '') || ''),
    model: String(get(Meteor, 'settings.private.imageGeneration.model', '') || '')
  };
}

Meteor.ServerMethods.define('imageGeneration.status', {
  allow: 'authenticated',
  // No patientId to bind: this is a per-caller capability check (feature flag /
  // provider / the caller's own saved key), not a patient-data read.
  description: 'Whether portrait generation is available to the current user (feature flag, provider, saved key).',
  requireAuth: true,
  schemaObject: { type: 'object', properties: {} }
}, async function(params, context) {
  const settings = imageGenerationSettings();
  const provider = ImageGeneration.getProvider();
  const keyProvider = get(provider, 'keyProvider', '');
  const key = (provider && keyProvider) ? await getApiKeyForProvider(context.userId, keyProvider) : '';
  return {
    enabled: settings.enabled,
    hasProvider: Boolean(provider),
    hasKey: provider ? (keyProvider ? Boolean(key) : true) : false,
    allowReferencePhoto: settings.allowReferencePhoto,
    houseStyleName: settings.houseStyleName,
    keyProvider: keyProvider
  };
});

Meteor.ServerMethods.define('imageGeneration.generatePortrait', {
  allow: 'authenticated',
  // Patient-bound internally via resolvePatientForPhotoWrite(params.patientId)
  // below (linked patient owner or admin/sysadmin); do not double-bind.
  description: 'Generate one candidate portrait illustration for a patient using the caller\'s own API key. Saves nothing.',
  phi: true,
  schemaObject: {
    type: 'object',
    properties: {
      patientId: { type: 'string' },
      prompt: { type: 'string' },
      referenceImage: { type: ['object', 'null'] },
      stylization: { type: ['number', 'null'] }
    },
    required: ['patientId']
  }
}, async function(params, context) {
  const settings = imageGenerationSettings();
  if (!settings.enabled) {
    throw new Meteor.Error('feature-disabled',
      'Portrait generation is disabled. Set Meteor.settings.public.imageGeneration.enabled to true.');
  }
  const provider = ImageGeneration.getProvider();
  if (!provider) {
    throw new Meteor.Error('feature-disabled', 'No image generation provider is installed.');
  }

  const resolved = await resolvePatientForPhotoWrite(params.patientId, context.userId);

  let referenceImage = null;
  if (params.referenceImage && get(params.referenceImage, 'data')) {
    if (!settings.allowReferencePhoto) {
      throw new Meteor.Error('feature-disabled',
        'Reference photos are disabled. Set Meteor.settings.public.imageGeneration.allowReferencePhoto to true.');
    }
    if (String(params.referenceImage.data).length > 7 * 1024 * 1024) {
      throw new Meteor.Error('photo-too-large', 'Photo must be 5 MB or smaller');
    }
    referenceImage = {
      contentType: String(get(params.referenceImage, 'contentType', 'image/jpeg')),
      data: String(params.referenceImage.data)
    };
  }

  const apiKey = provider.keyProvider ? await getApiKeyForProvider(context.userId, provider.keyProvider) : '';
  if (provider.keyProvider && !apiKey) {
    throw ImageGeneration.error('no-key');
  }

  const collected = await ImageGeneration.collectFragments('portrait', {
    purpose: 'portrait', patient: resolved.patient, userId: context.userId
  });
  const composed = composePortraitPrompt({
    houseStyle: settings.houseStyle,
    fragments: collected.fragments,
    userPrompt: get(params, 'prompt', ''),
    hasReferenceImage: Boolean(referenceImage),
    stylization: referenceImage ? get(params, 'stylization', 50) : undefined
  });

  log.phi('[imageGeneration.generatePortrait] Generating', {
    patientId: resolved.patient._id, provider: provider.name, layers: composed.layers,
    hasReferenceImage: Boolean(referenceImage)
  }, { action: 'read' });

  let image;
  try {
    image = await provider.generate({
      instructions: composed.instructions,
      prompt: composed.prompt,
      referenceImage: referenceImage,
      apiKey: apiKey,
      model: settings.model,
      purpose: 'portrait'
    });
  } catch (error) {
    if (error instanceof Meteor.Error && ImageGeneration.ERROR_MESSAGES[error.error]) {
      log.warn('[imageGeneration.generatePortrait] Provider reported a failure', { provider: provider.name, code: error.error });
      throw ImageGeneration.error(error.error);
    }
    log.error('[imageGeneration.generatePortrait] Provider failed', { provider: provider.name, message: error.message });
    throw ImageGeneration.error('provider-error');
  }
  if (!get(image, 'data')) {
    log.warn('[imageGeneration.generatePortrait] Provider returned no image', { provider: provider.name });
    throw ImageGeneration.error('refused');
  }

  return {
    contentType: get(image, 'contentType', 'image/png'),
    data: image.data,
    provider: provider.name,
    model: String(get(image, 'model', settings.model) || ''),
    contributors: composed.layers.filter(function(layer) {
      return layer !== 'base' && layer !== 'houseStyle' && layer !== 'user';
    }),
    role: collected.role
  };
});
