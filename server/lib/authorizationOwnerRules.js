// server/lib/authorizationOwnerRules.js
//
// Who may see and revoke an app authorization on My Profile > Authorized apps
// (ONC (g)(10) 9.3 token revocation):
//
//   - the patient the authorization is for (the account linked to that record);
//   - the person who created it: the user who approved the app on the patient
//     picker, or who started the EHR launch. A clinician who launches an app
//     for a patient is not linked to that patient's record, and without this
//     they could grant access and never withdraw it.
//
// A record whose current token came from the client_credentials grant is a
// backend service's own access, not anyone's authorization: nobody sees or
// revokes it here, whatever patient or creator an earlier launch left on it.
//
// Nobody else. The record carries the creator in `authorized_by_user_id`,
// written by oauth.completeWithPatient and oauth.createEhrLaunchContext; each
// new authorization on a client replaces it.
//
// Pure and CommonJS (tests/unit/server/lib/authorizationOwnerRules.test.mjs).

const SYSTEM_GRANT = 'client_credentials';

// What a user's authorization leaves on the client record: the patient and
// launch context, who granted it and how long it lasts. A client_credentials
// token replaces that authorization, so these are cleared when one is issued
// (the refresh token goes too, through storedSecrets.removalFields).
const USER_GRANT_CONTEXT_FIELDS = [
  'patient_id', 'encounter_id', 'imaging_study_id', 'gridfs_file_id',
  'user_id', 'authorized_by_user_id',
  'authorization_expires_at', 'session_duration_minutes',
  // launch_type is left alone: the launcher also reads it as a registration
  // attribute, and the next launch sets it again.
  'launch_context', 'launch_context_created_at'
];

function nonEmpty(value) {
  return typeof value === 'string' && value.length > 0;
}

// The Mongo clauses that pick out a caller's authorizations, or null when the
// caller owns none (never a selector that would match records lacking a field).
// caller: { userId, patientId }
function ownerClauses(caller) {
  const clauses = [];
  if (caller && nonEmpty(caller.patientId)) {
    clauses.push({ patient_id: caller.patientId });
  }
  if (caller && nonEmpty(caller.userId)) {
    clauses.push({ authorized_by_user_id: caller.userId });
  }
  return clauses.length > 0 ? clauses : null;
}

// The whole owner selector (to be AND-ed with "holds a token" and "not
// revoked"), or null when the caller owns nothing.
function ownerSelector(caller) {
  const clauses = ownerClauses(caller);
  if (!clauses) {
    return null;
  }
  return { $or: clauses, issuing_grant: { $ne: SYSTEM_GRANT } };
}

// { allowed, via } for one authorization record.
function mayManageAuthorization(authorization, caller) {
  if (!authorization || typeof authorization !== 'object' || !caller || typeof caller !== 'object') {
    return { allowed: false };
  }
  if (authorization.issuing_grant === SYSTEM_GRANT) {
    return { allowed: false };
  }
  if (nonEmpty(caller.patientId) && authorization.patient_id === caller.patientId) {
    return { allowed: true, via: 'patient' };
  }
  if (nonEmpty(caller.userId) && authorization.authorized_by_user_id === caller.userId) {
    return { allowed: true, via: 'creator' };
  }
  return { allowed: false };
}

module.exports = { SYSTEM_GRANT, USER_GRANT_CONTEXT_FIELDS, ownerClauses, ownerSelector, mayManageAuthorization };
