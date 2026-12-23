// npmPackages/data-importer/server/importAccess.js
//
// What an import may write, decided per caller (CareCommons security
// assessment 2026-12-23, NF-6).
//
// Importing is something people do with their own records, so it stays open to
// every signed-in account. What changed is what a non-clinician's import may
// touch:
//
//   - it may create new records;
//   - it may update a stored record only when that record is about a patient
//     the caller can reach (their own patient set, or a Patient record one of
//     their own imports created);
//   - it may not write a record about, or link a Patient to, a patient record
//     that is stored here and is not theirs.
//
// Clinicians and administrators keep the previous behaviour; the control for
// them is the audit event written per import call.
//
// "Created by one of their own imports" reuses the importer's existing
// provenance, the same two server-written lists that
// imports/api/patients/patientOwnership.js reads: createdPatientIds on the
// account, and createdPatientMongoIds on the ImportRuns records whose userId is
// the account. Both hold Mongo _ids. A FHIR id is never proof on its own: an
// uploaded file chooses its own ids.

import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';
import importWriteRules from '../lib/importWriteRules.js';

const log = (Meteor.Logger ? Meteor.Logger.for('data-importer') : console);

// Patient.link types the patient-set resolver follows (imports/lib/patientSetCore.js).
const TRAVERSED_LINK_TYPES = ['seealso', 'replaces', 'replaced-by'];

export function methodAccess() {
  const access = Meteor.MethodAccess;
  if (!access) {
    throw new Meteor.Error('not-authorized', 'Access control is not available on this server.');
  }
  return access;
}

function patientsCollection() {
  return get(global, 'Collections.Patients') || get(Meteor, 'Collections.Patients') || null;
}

function bareReference(reference) {
  if (typeof reference !== 'string' || reference.length === 0) {
    return null;
  }
  const bare = reference.replace(/^urn:uuid:/, '');
  const marker = bare.lastIndexOf('Patient/');
  if (marker >= 0) {
    return bare.slice(marker + 'Patient/'.length).split('/')[0] || null;
  }
  return bare.indexOf('/') === -1 ? bare : null;
}

// Who is importing. Throws unless someone is signed in.
// Returns { access, caller, userId, privileged, ownedPatientMongoIds, cache }.
export async function describeImporter(context) {
  const access = methodAccess();
  const caller = await access.requireCaller(context);
  const privileged = caller.isAdministrator === true || caller.isClinician === true;
  const owned = new Set();

  if (!privileged) {
    const user = await Meteor.users.findOneAsync({ _id: caller.userId }, { fields: { createdPatientIds: 1 } });
    (get(user, 'createdPatientIds') || []).forEach(function(id) {
      if (typeof id === 'string' && id.length > 0) {
        owned.add(id);
      }
    });
    const ImportRuns = get(global, 'Collections.ImportRuns');
    if (ImportRuns) {
      const runs = await ImportRuns.find(
        { userId: caller.userId, createdPatientMongoIds: { $exists: true } },
        { fields: { createdPatientMongoIds: 1 } }
      ).fetchAsync();
      runs.forEach(function(run) {
        (get(run, 'createdPatientMongoIds') || []).forEach(function(id) {
          if (typeof id === 'string' && id.length > 0) {
            owned.add(id);
          }
        });
      });
    } else {
      log.debug('ImportRuns collection not available; ownership read from the account only');
    }
  }

  return {
    access: access,
    caller: caller,
    userId: caller.userId,
    privileged: privileged,
    isAdministrator: caller.isAdministrator === true,
    ownedPatientMongoIds: owned,
    cache: new Map()
  };
}

// Note a Patient this call just inserted, so later entries in the same bundle
// (its observations, a re-listed copy of it) are recognised as the caller's.
export function noteImporterCreatedPatient(importer, resource) {
  if (!importer || !resource || resource.resourceType !== 'Patient' || !resource._id) {
    return;
  }
  importer.ownedPatientMongoIds.add(String(resource._id));
  importer.cache.clear();
}

// May this caller reach this stored Patient record?
export function patientDocReachable(importer, patientDoc) {
  if (importer.privileged) {
    return true;
  }
  if (!patientDoc || patientDoc._id === undefined || patientDoc._id === null) {
    return false;
  }
  const mongoId = String(patientDoc._id);
  if (importer.ownedPatientMongoIds.has(mongoId)) {
    return true;
  }
  if (importer.access.canAccessPatient(importer.caller, mongoId)) {
    return true;
  }
  const fhirId = get(patientDoc, 'id');
  return typeof fhirId === 'string' && fhirId.length > 0 && importer.access.canAccessPatient(importer.caller, fhirId);
}

// The stored Patient records a bare id could name: the one with that _id, and
// every one with that FHIR id. Two separate queries, never an OR between them.
async function storedPatientsNamed(bareId) {
  const Patients = patientsCollection();
  if (!Patients) {
    return null;
  }
  const fields = { fields: { _id: 1, id: 1 } };
  const found = [];
  const byMongoId = await Patients.findOneAsync({ _id: bareId }, fields);
  if (byMongoId) {
    found.push(byMongoId);
  }
  const byFhirId = await Patients.find({ id: bareId }, { fields: { _id: 1, id: 1 }, limit: 50 }).fetchAsync();
  byFhirId.forEach(function(doc) {
    if (!found.some(function(seen) { return String(seen._id) === String(doc._id); })) {
      found.push(doc);
    }
  });
  return found;
}

// May this caller write a record that names this patient?
//   strict false: a patient id that names no stored record is allowed (the
//                 Patient is new, or arrives later in the same bundle).
//   strict true:  the id must name a record the caller can reach (used before
//                 overwriting a stored record, and for Patient.link).
export async function patientReferenceReachable(importer, patientId, strict) {
  if (importer.privileged) {
    return true;
  }
  const bareId = bareReference(patientId);
  if (!bareId || bareId.length > 256) {
    return false;
  }
  const cacheKey = (strict ? 'strict:' : 'lenient:') + bareId;
  if (importer.cache.has(cacheKey)) {
    return importer.cache.get(cacheKey);
  }
  let reachable;
  const stored = await storedPatientsNamed(bareId);
  if (stored === null) {
    // No Patients collection to check against: refuse rather than guess.
    reachable = false;
  } else if (stored.length === 0) {
    reachable = strict ? importer.access.canAccessPatient(importer.caller, bareId) : true;
  } else {
    // Every stored record the id could name must be the caller's: a FHIR id
    // shared with somebody else's record is not theirs to write under.
    reachable = stored.every(function(doc) { return patientDocReachable(importer, doc); });
  }
  importer.cache.set(cacheKey, reachable);
  return reachable;
}

// Drop Patient.link entries that would join this record to a patient the
// caller cannot reach. The patient-set resolver follows these links in both
// directions, so an imported link is an access grant. Returns how many were
// dropped.
export async function dropUnreachablePatientLinks(importer, patientResource) {
  if (importer.privileged || !patientResource || !Array.isArray(patientResource.link)) {
    return 0;
  }
  const kept = [];
  let dropped = 0;
  for (const link of patientResource.link) {
    const traversed = TRAVERSED_LINK_TYPES.indexOf(get(link, 'type')) !== -1;
    const otherReference = get(link, 'other.reference');
    const otherId = bareReference(otherReference);
    // Not a record lookup: is the link pointing back at this same resource?
    const ownIds = [patientResource._id, patientResource.id];
    const selfReference = otherId !== null && ownIds.includes(otherId);
    if (!traversed || selfReference) {
      kept.push(link);
    } else if (otherId !== null && await patientReferenceReachable(importer, otherId, true)) {
      kept.push(link);
    } else {
      dropped++;
    }
  }
  if (dropped > 0) {
    patientResource.link = kept;
    if (kept.length === 0) {
      delete patientResource.link;
    }
  }
  return dropped;
}

// May this caller's import write this resource type at all?
// Returns { allowed, reason }.
//   - the server's own collections (OAuthClients, ImportRuns, ...) are an
//     administrator's to write;
//   - a non-clinician's import writes FHIR resource types only, and not the
//     audit trail;
//   - clinicians keep every other type, FHIR or app-defined.
export function mayWriteResourceType(importer, resourceType) {
  if (importWriteRules.isServerCollectionType(resourceType)) {
    return importer.isAdministrator
      ? { allowed: true }
      : { allowed: false, reason: 'that collection belongs to the server, and only an administrator may import into it' };
  }
  if (!importer.privileged && !importWriteRules.isFhirResourceType(resourceType)) {
    return { allowed: false, reason: 'it is not a FHIR resource type' };
  }
  if (!importer.privileged && importWriteRules.isServerOwnedResourceType(resourceType)) {
    return { allowed: false, reason: 'that resource type is written by the server only' };
  }
  return { allowed: true };
}

// The ids of a Patient resource that references could be written against.
async function patientIdsAreCallers(importer, ids) {
  for (const id of ids) {
    if (typeof id === 'string' && id.length > 0 && !(await patientReferenceReachable(importer, id, false))) {
      return false;
    }
  }
  return true;
}

// May this caller create this new record? Returns { allowed, reason }.
export async function mayCreateRecord(importer, resource) {
  if (importer.privileged) {
    return { allowed: true };
  }
  if (resource.resourceType === 'Consent') {
    // Access decisions are derived from Consent records: a non-clinician may
    // only add one about a stored patient record of their own.
    const consentPatientId = importer.access.patientIdOfRecord(resource);
    if (!consentPatientId || !(await patientReferenceReachable(importer, consentPatientId, true))) {
      return { allowed: false, reason: 'a consent must be about a patient record of your own' };
    }
    return { allowed: true };
  }
  if (resource.resourceType === 'Patient') {
    // A new Patient may not take the FHIR id of a stored record that is not
    // the caller's: references are written against the FHIR id.
    const ids = [];
    if (typeof resource.id === 'string' && resource.id.length > 0) {
      ids.push(resource.id);
    }
    if (typeof resource._id === 'string' && resource._id.length > 0 && ids.indexOf(resource._id) === -1) {
      ids.push(resource._id);
    }
    for (const id of ids) {
      if (!(await patientReferenceReachable(importer, id, false))) {
        return { allowed: false, reason: 'a patient record that is not yours already uses that id' };
      }
    }
    return { allowed: true };
  }
  const patientId = importer.access.patientIdOfRecord(resource);
  if (patientId && !(await patientReferenceReachable(importer, patientId, false))) {
    return { allowed: false, reason: 'it is about a patient record you do not have access to' };
  }
  return { allowed: true };
}

// May this caller change this stored record? Returns { allowed, reason }.
export async function mayUpdateRecord(importer, existing, incoming) {
  if (importer.privileged) {
    return { allowed: true };
  }
  if (get(existing, 'resourceType') === 'Patient' || get(incoming, 'resourceType') === 'Patient') {
    if (!patientDocReachable(importer, existing)) {
      return { allowed: false, reason: 'that patient record is not yours to change' };
    }
    // The update may not give this record the id of somebody else's: the
    // FHIR id is what references, and the caller's patient set, are keyed on.
    const incomingId = get(incoming, 'id');
    if (incomingId !== get(existing, 'id') && !(await patientIdsAreCallers(importer, [incomingId]))) {
      return { allowed: false, reason: 'a patient record that is not yours already uses that id' };
    }
    return { allowed: true };
  }
  if (get(incoming, 'resourceType') === 'Consent') {
    const consentPatientId = importer.access.patientIdOfRecord(incoming);
    if (!consentPatientId || !(await patientReferenceReachable(importer, consentPatientId, true))) {
      return { allowed: false, reason: 'a consent must be about a patient record of your own' };
    }
  }
  const storedPatientId = importer.access.patientIdOfRecord(existing);
  if (!storedPatientId) {
    return { allowed: false, reason: 'it is a shared record (it names no patient), which only a clinician or administrator may change' };
  }
  if (!(await patientReferenceReachable(importer, storedPatientId, true))) {
    return { allowed: false, reason: 'the stored record is about a patient you do not have access to' };
  }
  const incomingPatientId = importer.access.patientIdOfRecord(incoming);
  if (incomingPatientId && incomingPatientId !== storedPatientId
    && !(await patientReferenceReachable(importer, incomingPatientId, false))) {
    return { allowed: false, reason: 'it would move the record to a patient you do not have access to' };
  }
  return { allowed: true };
}

// Refuse a run id that belongs to another account (the same rule as
// importRuns.start). Clinicians and administrators are not restricted.
export async function assertImportRunIsCallers(importer, importRunId) {
  if (importer.privileged || !importRunId) {
    return;
  }
  const ImportRuns = get(global, 'Collections.ImportRuns');
  if (!ImportRuns) {
    return;
  }
  const run = await ImportRuns.findOneAsync({ _id: importRunId }, { fields: { userId: 1 } });
  if (run && get(run, 'userId') && get(run, 'userId') !== importer.userId) {
    log.warn('import refused: the run id belongs to another account', { importRunId: importRunId });
    throw new Meteor.Error('not-authorized', 'That import run belongs to another account.');
  }
}
