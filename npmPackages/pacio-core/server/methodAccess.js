// npmPackages/pacio-core/server/methodAccess.js
//
// How this package's server methods and publications reach the host's access
// helper (Meteor.MethodAccess, server/rpc/methodAccess.js) without importing a
// host path, plus the two checks several pacio methods share:
//
//   - which resource types a client-supplied reference or Bundle entry may
//     name (never "any collection the server has");
//   - whether the caller may write one resource of an imported Bundle.
//
// A server that has no Meteor.MethodAccess refuses the call (methods) or
// publishes nothing (publications); it never carries on unchecked.
// (CareCommons security assessment 2026-12-23: NF-4, NF-9, M-cluster.)

import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';

const log = (Meteor.Logger ? Meteor.Logger.for('pacio-core') : console);

export function methodAccess() {
  const access = Meteor.MethodAccess;
  if (!access) {
    throw new Meteor.Error('not-authorized', 'Access control is not available on this server.');
  }
  return access;
}

// For publications: the helper, or null (the publication then publishes nothing).
export function publicationAccess(publicationName) {
  const access = Meteor.MethodAccess;
  if (!access) {
    log.error('Access control is not available on this server; publishing nothing', { publication: publicationName });
    return null;
  }
  return access;
}

// May this caller work across patients? Clinicians and administrators do
// (compiling transfer bundles, placing orders); the control for them is the
// role gate plus an audit record, not a per-patient restriction.
export function isClinicalStaff(caller) {
  return !!(caller && (caller.isClinician || caller.isAdministrator));
}

// The bare patient id inside a reference ("Patient/x", "urn:uuid:x", a full
// URL ending in Patient/x, or a bare id), or null.
export function patientIdFromReference(reference) {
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

// Resource types a client-supplied reference or Bundle entry may name.
// Records about one patient:
const PATIENT_SCOPED_TYPES = [
  'AllergyIntolerance', 'CarePlan', 'CareTeam', 'Composition', 'Condition',
  'Consent', 'Coverage', 'Device', 'DiagnosticReport', 'DocumentReference',
  'Encounter', 'Goal', 'Immunization', 'List', 'MedicationAdministration',
  'MedicationDispense', 'MedicationRequest', 'MedicationStatement',
  'NutritionOrder', 'Observation', 'Procedure', 'QuestionnaireResponse',
  'RelatedPerson', 'ServiceRequest', 'Specimen'
];
// Records shared between patients (people, places, definitions):
const SHARED_TYPES = [
  'Location', 'Medication', 'Organization', 'Practitioner', 'PractitionerRole',
  'Provenance', 'Questionnaire'
];

export function isKnownResourceType(resourceType) {
  return resourceType === 'Patient'
    || PATIENT_SCOPED_TYPES.includes(resourceType)
    || SHARED_TYPES.includes(resourceType);
}

export function collectionForResourceType(resourceType) {
  if (!isKnownResourceType(resourceType)) {
    return null;
  }
  return get(global, ['Collections', resourceType + 's']) || null;
}

// Decide whether the caller may write one resource of an imported Bundle, and
// return the collection to write it to. Throws a Meteor.Error naming the
// reason otherwise.
//
//   - the resource type must be one this package imports;
//   - the resource must carry no Mongo operator keys, and a plain-string _id;
//   - clinicians and administrators may import records for any patient (the
//     import is audited by the calling method);
//   - anyone else may only write records about a patient in their own set,
//     may not overwrite a stored record they cannot reach, and may not
//     overwrite shared records (Practitioner, Organization, ...) at all.
export async function authorizeImportedResource(access, caller, resource) {
  const resourceType = get(resource, 'resourceType');
  if (typeof resourceType !== 'string' || !isKnownResourceType(resourceType)) {
    throw new Meteor.Error('unsupported-resource', 'Resource type not accepted for import: ' + String(resourceType).slice(0, 60));
  }
  const collection = collectionForResourceType(resourceType);
  if (!collection || typeof collection.updateAsync !== 'function') {
    throw new Meteor.Error('not-available', 'Collection not found: ' + resourceType + 's');
  }
  access.assertNoOperators(resource, resourceType);
  access.assertPlainId(resource._id, resourceType + '._id');

  if (isClinicalStaff(caller)) {
    return collection;
  }

  const existing = await collection.findOneAsync({ _id: resource._id });

  if (resourceType === 'Patient') {
    if (!existing || !access.canAccessPatient(caller, String(existing._id))) {
      throw new Meteor.Error('not-authorized', 'You can only import into a patient record that is already yours.');
    }
    return collection;
  }

  if (SHARED_TYPES.includes(resourceType)) {
    if (existing) {
      throw new Meteor.Error('not-authorized', resourceType + '/' + resource._id + ' already exists and is shared; it was left unchanged.');
    }
    return collection;
  }

  const incomingPatientId = access.patientIdOfRecord(resource);
  if (!incomingPatientId || !access.canAccessPatient(caller, incomingPatientId)) {
    throw new Meteor.Error('not-authorized', 'You can only import records about a patient in your own record set.');
  }
  if (existing) {
    const storedPatientId = access.patientIdOfRecord(existing);
    if (!storedPatientId || !access.canAccessPatient(caller, storedPatientId)) {
      throw new Meteor.Error('not-authorized', resourceType + '/' + resource._id + ' belongs to a record you cannot reach; it was left unchanged.');
    }
  }
  return collection;
}
