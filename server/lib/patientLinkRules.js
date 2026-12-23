// server/lib/patientLinkRules.js
//
// Who may change which patient record an account is tied to (security sweep
// 2026-12-22, finding C-2 and the H-2 / H-8 findings it depends on).
//
// Every patient-scoped read trusts the account's linked patient and the
// Patient.link entries that extend it into a set. So the ways of changing
// those have to be at least as strict as the reads:
//
//   - an account may link ITSELF only to a record that was created for it (by
//     hand, by a hospital sync or by a file upload) and that no other account
//     is linked to; an administrator or clinician may link to any record;
//   - two Patient records may be linked to each other only when the caller can
//     reach BOTH of them (reaching one is not enough: that is how a record
//     gets pulled into someone else's set);
//   - only a clinician or administrator may search the patient roster for a
//     record to link, or mark an account as a practitioner.
//
// settings.private.accessControl.localFamilyMode (a single-owner install where
// one person manages every record) lifts the first three, as it did before.
//
// Pure and CommonJS (tests/unit/server/lib/patientLinkRules.test.mjs).

const ADMIN_ROLES = ['admin', 'sysadmin'];
const CLINICIAN_ROLES = [
  'healthcare practitioner', 'healthcare-practitioner', 'practitioner',
  'healthcare provider', 'healthcare-provider'
];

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

function isAdministrator(roles) {
  return roleNames(roles).some(function(role) { return ADMIN_ROLES.includes(role); });
}

function isClinician(roles) {
  return roleNames(roles).some(function(role) { return CLINICIAN_ROLES.includes(role); });
}

function isClinicianOrAdministrator(roles) {
  return isAdministrator(roles) || isClinician(roles);
}

function allow(via) {
  return { allowed: true, via: via };
}

function refuse(reason) {
  return { allowed: false, reason: reason };
}

// input: { localFamilyMode, roles, createdForCaller, linkedToAnotherAccount }
function mayLinkAccountToPatient(input) {
  if (!input || typeof input !== 'object') {
    return refuse('no caller');
  }
  if (input.localFamilyMode === true) {
    return allow('localFamilyMode');
  }
  if (isClinicianOrAdministrator(input.roles)) {
    return allow('role');
  }
  if (input.createdForCaller !== true) {
    return refuse('You can only link your account to a patient record that was created for you. Ask an administrator or clinician to link an existing record.');
  }
  if (input.linkedToAnotherAccount !== false) {
    return refuse('That patient record is already linked to another account.');
  }
  return allow('own-record');
}

// input: { localFamilyMode, roles, reachableA, reachableB }
// "reachable" = in the caller's patient set, or created for the caller.
function mayLinkPatientRecords(input) {
  if (!input || typeof input !== 'object') {
    return refuse('no caller');
  }
  if (input.localFamilyMode === true) {
    return allow('localFamilyMode');
  }
  if (isClinicianOrAdministrator(input.roles)) {
    return allow('role');
  }
  if (input.reachableA === true && input.reachableB === true) {
    return allow('both-reachable');
  }
  return refuse('You can only link two patient records that are both already yours.');
}

// input: { localFamilyMode, roles }
function maySearchPatientRoster(input) {
  if (!input || typeof input !== 'object') {
    return refuse('no caller');
  }
  if (input.localFamilyMode === true) {
    return allow('localFamilyMode');
  }
  if (isClinicianOrAdministrator(input.roles)) {
    return allow('role');
  }
  return refuse('Searching for patient records to link is limited to clinicians and administrators.');
}

// input: { roles }. Linking an account to a Practitioner record, or flagging
// it as a practitioner, changes what the practitioner-scoped reads return.
function mayActAsPractitioner(input) {
  if (!input || typeof input !== 'object') {
    return refuse('no caller');
  }
  if (isClinicianOrAdministrator(input.roles)) {
    return allow('role');
  }
  return refuse('Only a clinician or administrator account can be linked to a practitioner record.');
}

module.exports = {
  isAdministrator,
  isClinician,
  isClinicianOrAdministrator,
  mayLinkAccountToPatient,
  mayLinkPatientRecords,
  maySearchPatientRoster,
  mayActAsPractitioner
};
