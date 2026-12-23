// server/lib/auditEventRules.js
//
// Rules for what a caller may put into the audit trail, and for whether the
// server writes its own security audit events at all. Pure CommonJS with no
// Meteor imports, so it runs under `node --test` as well as inside the app.
//
// Security sweep 2026-12-22:
//   M-6  auditEvents.log took the acting user from the caller and copied any
//        extra field onto the stored AuditEvent.
//   M-3  token, registration and sign-in events on the OAuth and FHIR
//        endpoints were not written to the audit trail.

// Extra fields a caller may attach to an audit event. Anything else is dropped:
// the fields that say who did what, when, and where it was recorded (agent,
// source, recorded, type, resourceType, id, _id, meta) are set by the server.
const ALLOWED_EXTRA_FIELDS = [
  'userName', 'collectionName', 'patientId', 'patientName', 'fhirResource',
  'outcome', 'outcomeDesc', 'subtype', 'purposeOfEvent', 'period'
];

// FHIR AuditEvent.outcome codes: success, minor failure, serious failure, major failure.
const OUTCOME_CODES = ['0', '4', '8', '12'];

// Upper bound on the serialized extra fields of one event.
const MAX_EXTRA_BYTES = 64 * 1024;

const ACTION_VERBS = { CREATE: 'C', READ: 'R', UPDATE: 'U', DELETE: 'D', EXECUTE: 'E' };

// Who the event is attributed to.
//
// A call made by server code (an in-process invoke, or a method call with no
// connection behind it) may name the user it is reporting on. A call that
// arrives over a connection is attributed to the signed-in caller, or to
// nobody when signed out; the user id it sends is ignored.
function resolveActor(input) {
  const transport = input && input.transport;
  const inProcess = Boolean(input && input.inProcess) || transport === 'server';
  const contextUserId = (input && typeof input.contextUserId === 'string' && input.contextUserId) || null;
  const claimedUserId = (input && typeof input.claimedUserId === 'string' && input.claimedUserId) || null;

  if (inProcess) {
    return { userId: claimedUserId || contextUserId, trusted: true, claimIgnored: false };
  }
  return {
    userId: contextUserId,
    trusted: false,
    claimIgnored: Boolean(claimedUserId) && claimedUserId !== contextUserId
  };
}

// The FHIR action code for a verb or a code; anything unrecognized is 'E' (execute).
function normalizeAction(action) {
  if (action === undefined || action === null || action === '') {
    return undefined;
  }
  const raw = String(action).toUpperCase();
  if (ACTION_VERBS[raw]) {
    return ACTION_VERBS[raw];
  }
  return ['C', 'R', 'U', 'D', 'E'].includes(raw) ? raw : 'E';
}

// Keeps the allowed extra fields and reports what was dropped.
// Returns { fields, dropped, tooLarge }.
function sanitizeAdditionalData(additionalData) {
  const result = { fields: {}, dropped: [], tooLarge: false };
  if (!additionalData || typeof additionalData !== 'object' || Array.isArray(additionalData)) {
    return result;
  }
  Object.keys(additionalData).forEach(function(key) {
    if (key === 'entity' || key === 'action') {
      return; // handled by the caller of this helper
    }
    if (!ALLOWED_EXTRA_FIELDS.includes(key)) {
      result.dropped.push(key);
      return;
    }
    if (key === 'outcome' && !OUTCOME_CODES.includes(String(additionalData[key]))) {
      result.dropped.push(key);
      return;
    }
    result.fields[key] = key === 'outcome' ? String(additionalData[key]) : additionalData[key];
  });

  let size = 0;
  try {
    size = JSON.stringify(result.fields).length;
  } catch (error) {
    // Not serializable (circular): nothing from it is kept.
    result.dropped = result.dropped.concat(Object.keys(result.fields));
    result.fields = {};
    return result;
  }
  if (size > MAX_EXTRA_BYTES) {
    result.tooLarge = true;
    result.dropped = result.dropped.concat(Object.keys(result.fields));
    result.fields = {};
  }
  return result;
}

// An entity list a caller may attach: an array of plain objects, at most 20.
function sanitizeEntities(entity) {
  if (!Array.isArray(entity)) {
    return undefined;
  }
  const kept = entity.filter(function(item) {
    return item && typeof item === 'object' && !Array.isArray(item);
  }).slice(0, 20);
  return kept.length > 0 ? kept : undefined;
}

// Whether the server writes its own security audit events (M-3). Not every
// deployment keeps an audit trail, so this is off unless
// settings.private.modules.AuditEvents is set: `true`, or an object that does
// not say `enabled: false`.
function securityAuditEnabled(settings) {
  const value = settings && settings.private && settings.private.modules
    ? settings.private.modules.AuditEvents
    : undefined;
  if (value === true) {
    return true;
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value.enabled !== false;
  }
  return false;
}

module.exports = {
  ALLOWED_EXTRA_FIELDS,
  OUTCOME_CODES,
  MAX_EXTRA_BYTES,
  resolveActor,
  normalizeAction,
  sanitizeAdditionalData,
  sanitizeEntities,
  securityAuditEnabled
};
