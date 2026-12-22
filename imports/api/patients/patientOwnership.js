// imports/api/patients/patientOwnership.js
//
// "Was this Patient record created for this account?" — the proof an account
// needs before it may link itself to a record, or link two records together
// (server/lib/patientLinkRules.js; security sweep 2026-12-22, C-2 / H-2).
//
// The answer comes only from things the server wrote:
//   - createdPatientIds on the account's own user document, added by
//     patients.insert when that account creates a record by hand;
//   - createdPatientMongoIds on an ImportRuns record whose userId is the
//     account, added by the importers (file upload through the warehouse,
//     hospital sync) for each Patient a run inserts.
// Both hold Mongo _ids, and a record is matched by its _id alone. A FHIR id
// is not proof: an uploaded file chooses its own FHIR ids, so one could be
// made to equal another patient's. (ImportRuns.createdPatientIds, which holds
// FHIR ids for flushing a run, is deliberately not read here.)
// Nothing on the Patient record itself is consulted either: a record's own
// fields, tags included, can be written by whoever can write the record.
//
// Server only.

import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';

function importRunsCollection() {
  return get(global, 'Collections.ImportRuns') || null;
}

function mongoIdOf(patientDoc) {
  const mongoId = get(patientDoc, '_id');
  return (mongoId === undefined || mongoId === null || mongoId === '') ? null : String(mongoId);
}

function addStrings(target, values) {
  (Array.isArray(values) ? values : []).forEach(function(value) {
    if (typeof value === 'string' && value.length > 0 && !target.includes(value)) {
      target.push(value);
    }
  });
}

// Note that `userId` created this Patient record by hand.
export async function recordPatientCreator(userId, patientDoc) {
  const mongoId = mongoIdOf(patientDoc);
  if (!userId || mongoId === null) {
    return;
  }
  await Meteor.users.updateAsync({ _id: userId }, { $addToSet: { createdPatientIds: mongoId } });
}

// The Mongo _id of every Patient record created for this account.
export async function patientIdsCreatedFor(userId) {
  if (!userId) {
    return [];
  }
  const ids = [];
  const user = await Meteor.users.findOneAsync({ _id: userId }, { fields: { createdPatientIds: 1 } });
  addStrings(ids, get(user, 'createdPatientIds'));
  const ImportRuns = importRunsCollection();
  if (ImportRuns) {
    const runs = await ImportRuns.find(
      { userId: userId, createdPatientMongoIds: { $exists: true } },
      { fields: { createdPatientMongoIds: 1 } }
    ).fetchAsync();
    runs.forEach(function(run) { addStrings(ids, run.createdPatientMongoIds); });
  }
  return ids;
}

export async function patientWasCreatedFor(userId, patientDoc) {
  const mongoId = mongoIdOf(patientDoc);
  if (!userId || mongoId === null) {
    return false;
  }
  return (await patientIdsCreatedFor(userId)).includes(mongoId);
}

// Is this Patient record tied to anyone else? True when another account is
// linked to it (by its _id or its FHIR id), or when a different Patient record
// carries the same FHIR id: references are written against the FHIR id, so a
// shared one would hand this account the other record's data.
export async function patientLinkedToAnotherAccount(userId, patientDoc) {
  const mongoId = mongoIdOf(patientDoc);
  if (mongoId === null) {
    return true;
  }
  const keys = [mongoId];
  const fhirId = get(patientDoc, 'id');
  if (fhirId !== undefined && fhirId !== null && fhirId !== '' && String(fhirId) !== mongoId) {
    keys.push(String(fhirId));
  }
  const otherAccount = await Meteor.users.findOneAsync({ _id: { $ne: userId }, patientId: { $in: keys } }, { fields: { _id: 1 } });
  if (otherAccount) {
    return true;
  }
  const Patients = get(global, 'Collections.Patients') || get(Meteor, 'Collections.Patients') || null;
  if (!Patients) {
    return true;
  }
  if (fhirId !== undefined && fhirId !== null && fhirId !== '') {
    const sameFhirId = await Patients.findOneAsync({ id: fhirId, _id: { $ne: patientDoc._id } }, { fields: { _id: 1 } });
    if (sameFhirId) {
      return true;
    }
  }
  return false;
}
