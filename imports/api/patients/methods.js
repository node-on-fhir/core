// /imports/api/patients/methods.js

import { Meteor } from 'meteor/meteor';
import { Random } from 'meteor/random';
import { get } from 'lodash';
import { Patients } from '../../lib/schemas/SimpleSchemas/Patients';
import { DocumentReferences } from '../../lib/schemas/SimpleSchemas/DocumentReferences';
import { resolvePatientForPhotoWrite } from './photoAccess.js';
import { recordPatientCreator, patientWasCreatedFor } from './patientOwnership.js';
import MethodAccess from '/server/rpc/methodAccess.js';
import complianceMode from '/server/lib/complianceMode.js';
import patientLinkRules from '/server/lib/patientLinkRules.js';
import portraitHistoryModule from '../../../server/lib/portraitHistory.js';
const { buildPortraitDocumentReference } = portraitHistoryModule;
import patientPhotoListModule from '../../../server/lib/patientPhotoList.js';
const { buildPhotoList } = patientPhotoListModule;

const log = (Meteor.Logger ? Meteor.Logger.for('PatientsMethods') : console);

const US_CORE_RACE_URL = 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-race';
const US_CORE_ETHNICITY_URL = 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-ethnicity';

// Sanitize a patient's extension array before persistence.
// - Keeps simple-valued extensions (valueCode/valueCodeableConcept) AND complex
//   extensions (nested sub-extensions, e.g. US Core race/ethnicity) — the old
//   filter silently dropped the latter.
// - Race/ethnicity collection is settings-gated and forbidden in some
//   jurisdictions: when the gate is off, us-core-race/us-core-ethnicity
//   extensions are stripped server-side even if a client submits them
//   (defense-in-depth beyond hiding the UI fields).
function sanitizePatientExtensions(extensions) {
  if (!Array.isArray(extensions)) { return extensions; }
  const raceEthnicityEnabled = get(Meteor, 'settings.public.modules.patientDemographics.raceEthnicity', false);
  return extensions.filter(function(ext) {
    if (!ext || !ext.url) { return false; }
    if (!raceEthnicityEnabled && (ext.url === US_CORE_RACE_URL || ext.url === US_CORE_ETHNICITY_URL)) {
      log.debug('[patients] race/ethnicity gate off — dropping extension', { url: ext.url });
      return false;
    }
    return !!(ext.valueCode || ext.valueCodeableConcept || (Array.isArray(ext.extension) && ext.extension.length > 0));
  });
}

// Pre-migration this method required login ('User must be logged in to create
// patients') — requireAuth default (true) preserves that posture.
Meteor.ServerMethods.define('patients.insert', {
  allow: 'authenticated',   // creating a Patient record is a clinician action; this IS the create, so no patient-binding
  description: 'Create a new FHIR Patient record from sanitized demographic data',
  phi: true,
  schemaObject: { type: 'object' }   // arbitrary Patient payload; whitelisted field-by-field below
}, async function(params, context) {
  const patientData = params;

  // Clean up the patient data to avoid parallel array indexing issues
  const cleanPatient = {
    resourceType: 'Patient',
    active: patientData.active !== undefined ? patientData.active : true
  };

  // The FHIR id is generated here. Only a clinician or administrator may
  // choose one (for example to keep an id from another system); for anyone
  // else a client-supplied id is ignored, because the creator may then link
  // their account to this record, and a chosen id could be made to collide
  // with another patient's (security sweep 2026-12-22, C-2).
  const creator = await Meteor.users.findOneAsync({ _id: context.userId }, { fields: { roles: 1 } });
  const creatorMayChooseId = patientLinkRules.isClinicianOrAdministrator(get(creator, 'roles', []));
  const requestedId = (typeof patientData.id === 'string') ? patientData.id.trim() : '';
  if (creatorMayChooseId && requestedId !== '') {
    cleanPatient.id = requestedId;
  } else {
    if (requestedId !== '') {
      log.debug('[patients.insert] Ignoring the client-supplied id');
    }
    cleanPatient.id = Random.id();
  }

  // Set _id based on environment variable
  if (process.env.USE_MONGO_OBJECTID) {
    // Use MongoDB ObjectID for consistency with existing data
    const { Mongo } = Package.mongo;
    const objectId = new Mongo.ObjectID();
    // Convert to hex string for Meteor
    cleanPatient._id = objectId.toHexString();
    context.log.info('[patients.insert] Using MongoDB ObjectID (as hex string)', { id: cleanPatient._id }); // phi-audit: ok
  } else {
    // Default: Set _id to match id (Meteor string ID)
    cleanPatient._id = cleanPatient.id;
    log.debug('[patients.insert] Using Meteor string ID', { id: cleanPatient._id });
  }

  // Handle name - ensure it's an array with at least one entry
  if (patientData.name && patientData.name.length > 0) {
    cleanPatient.name = patientData.name.map(n => ({
      use: n.use || 'official',
      text: n.text || '',
      family: n.family || '',
      given: Array.isArray(n.given) ? n.given : [n.given || '']
    }));
  } else {
    throw new Meteor.Error('invalid-patient', 'Patient must have a name');
  }

  // Handle single value fields
  if (patientData.gender) cleanPatient.gender = patientData.gender;
  if (patientData.birthDate) cleanPatient.birthDate = patientData.birthDate;

  // Handle telecom array
  if (patientData.telecom && patientData.telecom.length > 0) {
    cleanPatient.telecom = patientData.telecom.filter(t => t.value).map(t => ({
      system: t.system || 'phone',
      value: t.value,
      use: t.use || 'home'
    }));
  }

  // Handle address array
  if (patientData.address && patientData.address.length > 0) {
    cleanPatient.address = patientData.address.map(a => ({
      use: a.use || 'home',
      type: a.type || 'both',
      line: Array.isArray(a.line) ? a.line.filter(l => l) : [],
      city: a.city || '',
      state: a.state || '',
      postalCode: a.postalCode || '',
      country: a.country || ''
    }));
  }

  // Handle communication array
  if (patientData.communication && patientData.communication.length > 0) {
    cleanPatient.communication = patientData.communication;
  }

  // Handle maritalStatus
  if (patientData.maritalStatus) {
    cleanPatient.maritalStatus = patientData.maritalStatus;
  }

  // Handle identifier array
  if (patientData.identifier && patientData.identifier.length > 0) {
    cleanPatient.identifier = patientData.identifier.map(id => ({
      use: id.use || 'usual',
      value: id.value || '',
      system: id.system,
      type: id.type
    })).filter(id => id.value);
  }

  // Handle extensions separately to avoid parallel array issues.
  // sanitizePatientExtensions keeps complex (nested) extensions and enforces
  // the race/ethnicity settings gate.
  if (patientData.extension && patientData.extension.length > 0) {
    cleanPatient.extension = sanitizePatientExtensions(patientData.extension);
  }

  // Validate required fields
  if (!get(cleanPatient, 'name[0].family') || !get(cleanPatient, 'name[0].given[0]')) {
    throw new Meteor.Error('invalid-patient', 'Patient must have a name');
  }

  try {
    log.phi('[patients.insert] Inserting patient', cleanPatient, { action: 'create' });
    const result = await Patients.insertAsync(cleanPatient);
    // Remember who created the record: an account may link itself only to a
    // record created for it (imports/api/patients/patientOwnership.js).
    await recordPatientCreator(context.userId, cleanPatient);
    log.debug('[patients.insert] insertAsync returned ID', { id: result });

    // DIAGNOSTIC: Verify the patient was actually inserted
    const verifyPatient = await Patients.findOneAsync({ _id: result });
    if (verifyPatient) {
      log.debug('[patients.insert] Verified patient exists in database with ID', { id: result });
    } else {
      context.log.error('[patients.insert] insertAsync returned ID but patient NOT in database — serious database issue'); // phi-audit: ok
    }

    return result;
  } catch (error) {
    context.log.error('[patients.insert] Error details', { // phi-audit: ok
      message: error.message,
      stack: error.stack,
      details: error.details,
      reason: error.reason
    });
    // If it's a validation error, include more details
    if (error.validationErrors) {
      context.log.error('[patients.insert] Validation errors', { validationErrors: error.validationErrors }); // phi-audit: ok
    }
    throw new Meteor.Error('insert-failed', error.message || 'Failed to insert patient', error.details);
  }
});

// The Patient record a caller may change, found by its Mongo _id alone
// (CareCommons security assessment 2026-12-23, CC-2). A caller may change a
// record when the record is in their own patient set, when it was created for
// their account, or when they are a clinician / administrator. The last case
// reaches other people's records, so the caller is told whether to audit it.
async function resolvePatientForWrite(context, mongoId, what) {
  MethodAccess.assertPlainId(mongoId, 'patient _id');
  const caller = await MethodAccess.requireCaller(context);
  const patient = await Patients.findOneAsync({ _id: mongoId });
  if (!patient) {
    return { caller: caller, patient: null, ownRecord: false };
  }
  const ownRecord = caller.memberPatientIds.includes(patient._id)
    || (typeof patient.id === 'string' && caller.memberPatientIds.includes(patient.id))
    || await patientWasCreatedFor(caller.userId, patient);
  if (!ownRecord && !caller.fullAccess) {
    context.log.warn('[' + what + '] refused: record is outside the caller\'s patient set'); // phi-audit: ok
    throw new Meteor.Error('not-authorized', 'You do not have access to that patient record.');
  }
  return { caller: caller, patient: patient, ownRecord: ownRecord };
}

// Pre-migration this method required login — requireAuth default (true).
Meteor.ServerMethods.define('patients.update', {
  allow: 'clinician',   // caller already patient-bound internally via resolvePatientForWrite (PR#315); do not double-bind
  description: 'Update an existing FHIR Patient record with sanitized demographic data',
  phi: true,
  positionalParams: ['selector', 'modifier'],
  schemaObject: {
    type: 'object',
    properties: { selector: { type: 'object' }, modifier: { type: 'object' } },
    required: ['selector', 'modifier']
  }
}, async function(params, context) {
  // The wire shape is unchanged ({ selector: { _id }, modifier: { $set } }),
  // but neither part reaches Mongo as sent: the selector must name one record
  // by its _id, and the only modifier is a $set, rebuilt below from a fixed
  // list of demographic fields (CC-2; this method used to pass both through).
  const selectorKeys = Object.keys(params.selector || {});
  if (selectorKeys.length !== 1 || selectorKeys[0] !== '_id') {
    throw new Meteor.Error('invalid-params', 'patients.update takes a selector of exactly { _id }.');
  }
  const modifierKeys = Object.keys(params.modifier || {});
  if (modifierKeys.length !== 1 || modifierKeys[0] !== '$set'
    || !params.modifier.$set || typeof params.modifier.$set !== 'object' || Array.isArray(params.modifier.$set)) {
    throw new Meteor.Error('invalid-params', 'patients.update takes a modifier of exactly { $set: { ...fields } }.');
  }
  MethodAccess.assertNoOperators(params.modifier.$set, 'modifier.$set');

  const target = await resolvePatientForWrite(context, params.selector._id, 'patients.update');
  if (!target.patient) {
    context.log.info('[patients.update] No patient with that _id; nothing updated'); // phi-audit: ok
    return 0;
  }
  const selector = { _id: target.patient._id };
  const modifier = { $set: params.modifier.$set };

  // If we're doing a $set operation, clean the data
  if (modifier.$set) {
    const patientData = modifier.$set;
    const cleanPatient = {};

    // Copy over simple fields
    ['resourceType', 'id', 'active', 'gender', 'birthDate'].forEach(field => {
      if (patientData[field] !== undefined) {
        cleanPatient[field] = patientData[field];
      }
    });

    // Handle name array
    if (patientData.name) {
      cleanPatient.name = patientData.name.map(n => ({
        use: n.use || 'official',
        text: n.text || '',
        family: n.family || '',
        given: Array.isArray(n.given) ? n.given : [n.given || '']
      }));
    }

    // Handle telecom array - filter out empty values
    if (patientData.telecom) {
      cleanPatient.telecom = patientData.telecom.filter(t => t.value).map(t => ({
        system: t.system || 'phone',
        value: t.value,
        use: t.use || 'home'
      }));
    }

    // Handle address array
    if (patientData.address) {
      cleanPatient.address = patientData.address.map(a => ({
        use: a.use || 'home',
        type: a.type || 'both',
        line: Array.isArray(a.line) ? a.line.filter(l => l) : [],
        city: a.city || '',
        state: a.state || '',
        postalCode: a.postalCode || '',
        country: a.country || ''
      }));
    }

    // Handle other complex fields
    if (patientData.communication) cleanPatient.communication = patientData.communication;
    if (patientData.maritalStatus) cleanPatient.maritalStatus = patientData.maritalStatus;

    // Handle identifier array
    if (patientData.identifier) {
      cleanPatient.identifier = patientData.identifier.map(id => ({
        use: id.use || 'usual',
        value: id.value || '',
        system: id.system,
        type: id.type
      })).filter(id => id.value);
    }

    // Handle extensions (keep complex extensions; enforce race/ethnicity gate)
    if (patientData.extension) {
      cleanPatient.extension = sanitizePatientExtensions(patientData.extension);
    }

    modifier.$set = cleanPatient;
  }

  try {
    log.phi('[patients.update] Updating with', modifier, { action: 'update' });
    const result = await Patients.updateAsync(selector, modifier);
    context.log.info('[patients.update] Updated patient', { result: result }); // phi-audit: ok
    if (!target.ownRecord) {
      await MethodAccess.audit(context, {
        method: 'patients.update', action: 'update', roles: target.caller.roles,
        patientId: target.patient._id, resourceType: 'Patient', resourceId: target.patient._id,
        description: 'Demographics updated by a clinician or administrator'
      });
    } else {
      context.log.debug('[patients.update] Own record; no cross-patient audit event'); // phi-audit: ok
    }
    return result;
  } catch (error) {
    context.log.error('[patients.update] Error', { message: error.message }); // phi-audit: ok
    throw new Meteor.Error('update-failed', error.message);
  }
});

// Dedicated photo writer — patients.update whitelists demographic fields and
// silently drops `photo`, so the avatar dialog goes through here. Every set
// also records a portrait history entry (DocumentReference) in the same call.
// Only the account owner or an admin/sysadmin may write (photoAccess.js).
Meteor.ServerMethods.define('patients.updatePhoto', {
  allow: 'authenticated',
  description: 'Set or clear the photo on a Patient record; setting it also records a portrait history entry',
  phi: true,
  schemaObject: {
    type: 'object',
    properties: {
      patientId: { type: 'string' },
      photo: { type: ['array', 'null'] },
      portrait: { type: ['object', 'null'] }
    },
    required: ['patientId']
  }
}, async function(params, context) {
  const photo = params.photo;
  const resolved = await resolvePatientForPhotoWrite(params.patientId, context.userId);
  const patient = resolved.patient;

  if (!Array.isArray(photo) || photo.length === 0) {
    log.phi('[patients.updatePhoto] Clearing photo', { patientId: patient._id }, { action: 'update' });
    const cleared = await Patients.updateAsync({ _id: patient._id }, { $unset: { photo: '' } });
    return { updated: cleared, historyRecorded: false, documentReferenceId: null };
  }

  const attachment = photo[0];
  if (!get(attachment, 'url') && !get(attachment, 'data')) {
    throw new Meteor.Error('invalid-photo', 'Photo attachment must carry a url or base64 data');
  }
  // ~5 MB binary ≈ ~7 MB base64
  if (String(get(attachment, 'data', '')).length > 7 * 1024 * 1024) {
    throw new Meteor.Error('photo-too-large', 'Photo must be 5 MB or smaller');
  }
  const portrait = (params.portrait && typeof params.portrait === 'object') ? params.portrait : null;
  if (String(get(portrait, 'original.data', '')).length > 7 * 1024 * 1024) {
    throw new Meteor.Error('photo-too-large', 'Photo must be 5 MB or smaller');
  }

  const current = { contentType: get(attachment, 'contentType', 'image/jpeg') };
  if (get(attachment, 'url')) { current.url = attachment.url; }
  if (get(attachment, 'data')) { current.data = attachment.data; }
  // photo[0] is the current photo; the urls of earlier photos follow it (server/lib/patientPhotoList.js)
  const cleanPhoto = buildPhotoList(current, patient.photo);

  log.phi('[patients.updatePhoto] Setting photo', { patientId: patient._id }, { action: 'update' });
  const updated = await Patients.updateAsync({ _id: patient._id }, { $set: { photo: cleanPhoto } });

  // History needs inline bytes; a url-only photo has nothing to keep.
  let historyRecorded = false;
  let documentReferenceId = null;
  if (get(attachment, 'data') || get(portrait, 'original.data')) {
    try {
      const newId = Random.id();
      const documentReference = buildPortraitDocumentReference({
        id: newId,
        patient: patient,
        userId: context.userId,
        userDisplay: get(resolved, 'user.username', ''),
        attachment: cleanPhoto[0],
        portrait: portrait,
        houseStyleName: get(Meteor, 'settings.public.imageGeneration.houseStyleName', ''),
        now: new Date()
      });
      await DocumentReferences.insertAsync(documentReference);
      historyRecorded = true;
      documentReferenceId = newId;
    } catch (error) {
      log.error('[patients.updatePhoto] Photo set but portrait history was not recorded', { message: error.message });
    }
  } else {
    log.info('[patients.updatePhoto] url-only photo; no portrait history entry');
  }

  return { updated: updated, historyRecorded: historyRecorded, documentReferenceId: documentReferenceId };
});

// Pre-migration this method required login — requireAuth default (true). The
// TEST_RUN / allowPatientDeletion production gate is preserved verbatim.
Meteor.ServerMethods.define('patients.remove', {
  allow: 'clinician',   // caller already patient-bound internally via resolvePatientForWrite (PR#315); do not double-bind
  description: 'Remove a Patient record by MongoDB _id (restricted outside test mode)',
  phi: true,
  positionalParams: ['patientId'],
  schemaObject: {
    type: 'object',
    properties: { patientId: { type: 'string' } },
    required: ['patientId']
  }
}, async function(params, context) {
  const patientId = params.patientId;

  // In production, only allow deletion in test mode or from specific contexts
  // (e.g., MyProfile page would have additional checks)
  // HIPAA compliance mode forbids Patient hard-deletion outright; otherwise the
  // pre-existing TEST_RUN / allowPatientDeletion gate is preserved verbatim.
  if (complianceMode.hipaaModeEnabled(Meteor.settings)
    || (!process.env.TEST_RUN && !get(Meteor, 'settings.public.defaults.allowPatientDeletion', false))) {
    context.log.info('[patients.remove] Deletion blocked (HIPAA mode or not permitted by settings)'); // phi-audit: ok
    throw new Meteor.Error('not-allowed', 'Patient deletion is restricted in production mode');
  }

  // Only a record the caller may reach (their own, one created for them, or
  // any record for a clinician / administrator); every removal is audited.
  const target = await resolvePatientForWrite(context, patientId, 'patients.remove');
  if (!target.patient) {
    context.log.info('[patients.remove] No patient with that _id; nothing removed'); // phi-audit: ok
    return 0;
  }

  try {
    // IMPORTANT: Use _id only for lookups per CLAUDE.md anti-pattern guidelines
    // Never use $or logic which can cause ID collisions
    const result = await Patients.removeAsync({ _id: target.patient._id });
    log.debug('[patients.remove] Removed patient with _id', { patientId, result });
    await MethodAccess.audit(context, {
      method: 'patients.remove', action: 'delete', roles: target.caller.roles,
      patientId: target.patient._id, resourceType: 'Patient', resourceId: target.patient._id,
      description: target.ownRecord ? 'Patient record removed by its own account' : 'Patient record removed by a clinician or administrator'
    });
    return result;
  } catch (error) {
    context.log.error('[patients.remove] Error', { message: error.message }); // phi-audit: ok
    throw new Meteor.Error('remove-failed', error.message);
  }
});

// Shared anonymous Patient for de-identified imports (imports/lib/FhirDeidentify.js
// consumers: Apple Health today, PDF/Data/Social-Media importers later). One
// well-known record found by identifier, created on first use — repeated
// anonymous imports all reference the same Patient rather than spawning one
// per import run.
export const ANONYMOUS_PATIENT_IDENTIFIER = {
  system: 'http://honeycomb.healthcare/anonymous',
  value: 'anonymous'
};

Meteor.ServerMethods.define('patients.findOrCreateAnonymous', {
  allow: 'clinician',
  description: 'Find or create the shared anonymous Patient used by de-identified imports',
  schemaObject: { type: 'object', properties: {} }
}, async function(params, context) {
  try {
    let patient = await Patients.findOneAsync({
      'identifier.system': ANONYMOUS_PATIENT_IDENTIFIER.system,
      'identifier.value': ANONYMOUS_PATIENT_IDENTIFIER.value
    });

    if (!patient) {
      const anonId = Random.id();
      patient = {
        resourceType: 'Patient',
        id: anonId,
        _id: anonId,
        active: true,
        name: [{ use: 'anonymous', text: 'Anonymous Patient' }],
        identifier: [ANONYMOUS_PATIENT_IDENTIFIER]
      };
      await Patients.insertAsync(patient);
      context.log.info('[patients.findOrCreateAnonymous] Created shared anonymous patient', { id: anonId }); // phi-audit: ok
    } else {
      log.debug('[patients.findOrCreateAnonymous] Reusing anonymous patient', { id: patient.id });
    }

    return {
      _id: patient._id,
      id: patient.id,
      reference: 'Patient/' + patient.id,
      display: get(patient, 'name.0.text', 'Anonymous Patient')
    };
  } catch (error) {
    context.log.error('[patients.findOrCreateAnonymous] Error', { message: error.message }); // phi-audit: ok
    throw new Meteor.Error('anonymous-patient-failed', error.message);
  }
});

// Pre-migration this method required login (heavily used by tests AFTER the
// alice login step) — requireAuth default (true) preserves that posture.
Meteor.ServerMethods.define('patients.findOne', {
  allow: 'clinician',
  description: 'Fetch a single Patient record by MongoDB _id',
  phi: true,
  positionalParams: ['patientId'],
  schemaObject: {
    type: 'object',
    properties: { patientId: { type: 'string' } },
    required: ['patientId']
  }
}, async function(params, context) {
  const patientId = params.patientId;
  // The param IS the target Patient's id (looked up by _id below); bind to it.
  await MethodAccess.requirePatientAccess(context, patientId);

  try {
    // IMPORTANT: Use _id only for lookups per CLAUDE.md anti-pattern guidelines
    // Never use $or logic which can cause ID collisions
    const patient = await Patients.findOneAsync({ _id: patientId });
    log.debug('[patients.findOne] Found patient with _id', { patientId, exists: !!patient });
    return patient;
  } catch (error) {
    context.log.error('[patients.findOne] Error', { message: error.message }); // phi-audit: ok
    throw new Meteor.Error('find-failed', error.message);
  }
});
