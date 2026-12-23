// server/lib/consentAccessRules.js
//
// Pure rules for who may create, change or remove a Consent record through
// the consents.* methods (security sweep 2026-12-22, H-9). Those methods only
// checked that someone was signed in, so any account could rewrite or delete
// any patient's consent, and the seeded access-control defaults too.
//
//   - an administrator may write any consent;
//   - a clinician with full access may write any patient's consent, but not
//     the seeded access-control defaults;
//   - anyone else may write only a consent that names one of their own
//     patients in Consent.patient, and never a seeded default.
//
// "Their own patients" is the caller's patient set, resolved by the caller of
// these functions; this file does not decide what belongs in that set.
//
// caller: { userId, isAdministrator, fullAccess, memberPatientIds }
//         (the shape server/lib/publicationRules.js describeCaller returns)
//
// CommonJS, no dependencies: used by Meteor and by node --test.

// The Consent records the default access-policy pack seeds
// (server/lib/defaultAccessPolicyConsents.json), plus the hand-written
// ConsentCitizenPublic that older databases still hold.
const SEEDED_POLICY_IDS = require('./defaultAccessPolicyConsents.json')
  .map(function(consent) { return consent.id; })
  .concat(['ConsentCitizenPublic']);
const SEEDED_POLICY_ID_SET = new Set(SEEDED_POLICY_IDS);

function isSeededPolicyConsent(record) {
  if (!record || typeof record !== 'object') {
    return false;
  }
  return SEEDED_POLICY_ID_SET.has(record.id) || SEEDED_POLICY_ID_SET.has(record._id);
}

// The bare patient id a consent names, or null when Consent.patient is absent
// or is not a plain reference string.
function consentPatientId(record) {
  const reference = record && record.patient && typeof record.patient === 'object' ? record.patient.reference : undefined;
  if (typeof reference !== 'string' || reference.length === 0) {
    return null;
  }
  let value = reference;
  if (value.indexOf('urn:uuid:') === 0) {
    value = value.substring('urn:uuid:'.length);
  }
  const slash = value.lastIndexOf('/');
  if (slash !== -1) {
    const prefix = value.substring(0, slash);
    if (prefix !== 'Patient') {
      return null;                                   // Group/…, Practitioner/…, an absolute URL
    }
    value = value.substring(slash + 1);
  }
  return value.length > 0 ? value : null;
}

// { allowed, reason }
function mayWriteConsent(record, caller) {
  if (!caller || typeof caller.userId !== 'string' || caller.userId.length === 0) {
    return { allowed: false, reason: 'You must be signed in.' };
  }
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    return { allowed: false, reason: 'A consent record is required.' };
  }
  if (caller.isAdministrator === true) {
    return { allowed: true, reason: 'administrator' };
  }
  if (isSeededPolicyConsent(record)) {
    return { allowed: false, reason: 'Only an administrator may change the access-control default consents.' };
  }
  if (caller.fullAccess === true) {
    return { allowed: true, reason: 'clinician' };
  }
  const patientId = consentPatientId(record);
  const mine = Array.isArray(caller.memberPatientIds) ? caller.memberPatientIds : [];
  if (patientId !== null && mine.includes(patientId)) {
    return { allowed: true, reason: 'own patient' };
  }
  return { allowed: false, reason: 'You may only manage consents for your own patient record.' };
}

// An update is allowed when the caller may write the stored consent and the
// consent as it would be afterwards (so it cannot be moved to another patient
// or turned into a seeded default).
function mayUpdateConsent(storedRecord, changes, caller) {
  const before = mayWriteConsent(storedRecord, caller);
  if (!before.allowed) {
    return before;
  }
  // The changes are applied with $set, where a dotted key ("patient.reference")
  // reaches inside a field and would slip past the whole-record check below.
  const keys = changes && typeof changes === 'object' && !Array.isArray(changes) ? Object.keys(changes) : [];
  if (keys.some(function(key) { return key.indexOf('.') !== -1 || key.charAt(0) === '$'; })) {
    return { allowed: false, reason: 'Consent changes must be whole top-level fields.' };
  }
  const after = Object.assign({}, storedRecord, changes && typeof changes === 'object' ? changes : {});
  return mayWriteConsent(after, caller);
}

module.exports = { SEEDED_POLICY_IDS, isSeededPolicyConsent, consentPatientId, mayWriteConsent, mayUpdateConsent };
