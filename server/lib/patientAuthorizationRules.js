// server/lib/patientAuthorizationRules.js
//
// Who may authorize a SMART app for a given patient: the person completing
// the standalone-launch patient picker (oauth.completeWithPatient) or creating
// an EHR launch context (oauth.createEhrLaunchContext).
//
//   - a clinician or administrator may act for any patient;
//   - anyone else may act only for the patient their account is linked to, or
//     a patient they are the guardian of.
//
// The check is made against the one id that will be bound to the
// authorization, never against a list of candidate ids.
//
// Pure and CommonJS (tests/unit/server/lib/patientAuthorizationRules.test.mjs).

const ANY_PATIENT_ROLES = ['healthcare practitioner', 'healthcare provider', 'admin', 'sysadmin'];

function roleNames(roles) {
  if (!Array.isArray(roles)) {
    return [];
  }
  return roles.map(function(entry) {
    if (typeof entry === 'string') {
      return entry;
    }
    return entry && typeof entry === 'object' && typeof entry._id === 'string' ? entry._id : null;
  }).filter(Boolean);
}

function mayActForAnyPatient(roles) {
  return roleNames(roles).some(function(role) { return ANY_PATIENT_ROLES.includes(role); });
}

// input: { user: { roles, patientId, guardianshipIds }, boundPatientId, hasAdministrativeRole }
// hasAdministrativeRole lets the caller pass the answer of a second role store.
function mayAuthorizePatient(input) {
  const user = input && input.user;
  const boundPatientId = input && input.boundPatientId;
  if (!user || typeof user !== 'object') {
    return { allowed: false, reason: 'not signed in' };
  }
  if (typeof boundPatientId !== 'string' || boundPatientId.length === 0) {
    return { allowed: false, reason: 'no patient to authorize' };
  }
  if (input.hasAdministrativeRole === true || mayActForAnyPatient(user.roles)) {
    return { allowed: true, via: 'role' };
  }
  if (typeof user.patientId === 'string' && user.patientId.length > 0 && user.patientId === boundPatientId) {
    return { allowed: true, via: 'own-record' };
  }
  const wards = Array.isArray(user.guardianshipIds) ? user.guardianshipIds : [];
  if (wards.some(function(id) { return typeof id === 'string' && id.length > 0 && id === boundPatientId; })) {
    return { allowed: true, via: 'guardian' };
  }
  return { allowed: false, reason: 'this account may not authorize an app for that patient' };
}

module.exports = { ANY_PATIENT_ROLES, mayActForAnyPatient, mayAuthorizePatient };
