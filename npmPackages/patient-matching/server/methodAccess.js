// npmPackages/patient-matching/server/methodAccess.js
//
// The host's caller-binding and audit helper (Meteor.MethodAccess,
// server/rpc/methodAccess.js). A server without it refuses the call rather
// than carrying on unchecked.
import { Meteor } from 'meteor/meteor';

export function methodAccess() {
  const access = Meteor.MethodAccess;
  if (!access) {
    throw new Meteor.Error('not-authorized', 'Access control is not available on this server.');
  }
  return access;
}

// The Patients collection, or a 500 when the host has not registered it.
export function patientsCollection() {
  const Patients = Meteor.Collections ? Meteor.Collections.Patients : null;
  if (!Patients) {
    throw new Meteor.Error(500, 'Patients collection not available');
  }
  return Patients;
}

// Load the patient a caller named, after requirePatientAccess has accepted the
// id. The primary key is tried first; the FHIR id is a fallback, never an OR.
export async function findPatientByPlainId(patientId) {
  const Patients = patientsCollection();
  const byPrimaryKey = await Patients.findOneAsync({ _id: patientId });
  if (byPrimaryKey) {
    return byPrimaryKey;
  }
  return await Patients.findOneAsync({ id: patientId });
}
