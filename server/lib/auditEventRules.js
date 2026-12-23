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

// The security events the server records about itself (M-3).
const SECURITY_EVENTS = {
  'client-registered': 'OAuth client registered',
  'token-issued': 'Access token issued',
  'token-refreshed': 'Access token refreshed',
  'token-refused': 'Token request refused',
  'token-revoked': 'Token revoked',
  'token-introspected': 'Token introspected',
  'request-authenticated': 'Request authenticated',
  'request-authentication-failed': 'Request authentication failed'
};
const SECURITY_EVENT_SYSTEM = 'urn:honeycomb:security-event';

function shortText(value, max) {
  return typeof value === 'string' && value.length > 0 ? value.slice(0, max) : null;
}

// The FHIR AuditEvent for one security event, or null for an unknown event.
// input: { event, success, clientId, userId, patientId, address, description,
//          grant, credential, now }
// Never pass a token, code or secret: nothing here reads one, and the
// description is the caller's own fixed text.
function buildSecurityAuditEvent(input) {
  const event = input && input.event;
  if (!Object.prototype.hasOwnProperty.call(SECURITY_EVENTS, event)) {
    return null;
  }
  const clientId = shortText(input.clientId, 200);
  const userId = shortText(input.userId, 200);
  const patientId = shortText(input.patientId, 200);
  const address = shortText(input.address, 100);
  const recorded = (input.now instanceof Date ? input.now : new Date()).toISOString();

  const agent = { requestor: true };
  if (userId) {
    agent.who = { reference: 'User/' + userId, display: userId };
  } else if (clientId) {
    agent.who = { identifier: { system: 'urn:ietf:params:oauth:client-id', value: clientId }, display: clientId };
  } else {
    agent.who = { display: 'Anonymous' };
  }
  if (address) {
    agent.network = { address: address, type: '2' };
  }

  const subtype = [{ system: SECURITY_EVENT_SYSTEM, code: event, display: SECURITY_EVENTS[event] }];
  const grant = shortText(input.grant, 60);
  if (grant) {
    subtype.push({ system: 'urn:ietf:params:oauth:grant-type', code: grant });
  }
  const credential = shortText(input.credential, 40);
  if (credential) {
    subtype.push({ system: SECURITY_EVENT_SYSTEM + ':credential', code: credential });
  }

  const auditEvent = {
    resourceType: 'AuditEvent',
    type: { system: 'http://dicom.nema.org/resources/ontology/DCM', code: '110114', display: 'User Authentication' },
    subtype: subtype,
    action: 'E',
    recorded: recorded,
    outcome: input.success === true ? '0' : '4',
    agent: [agent],
    source: {
      observer: { display: 'Honeycomb FHIR Server' },
      type: [{ system: 'http://terminology.hl7.org/CodeSystem/security-source-type', code: '4', display: 'Application Server' }]
    }
  };
  const description = shortText(input.description, 500);
  if (description) {
    auditEvent.outcomeDesc = description;
  }

  const entity = [];
  if (clientId) {
    entity.push({
      what: { identifier: { system: 'urn:ietf:params:oauth:client-id', value: clientId } },
      type: { system: 'http://terminology.hl7.org/CodeSystem/audit-entity-type', code: '2', display: 'System Object' }
    });
  }
  if (patientId) {
    entity.push({
      what: { reference: 'Patient/' + patientId },
      type: { system: 'http://terminology.hl7.org/CodeSystem/audit-entity-type', code: '1', display: 'Person' }
    });
  }
  if (entity.length > 0) {
    auditEvent.entity = entity;
  }
  return auditEvent;
}

// Whether a successful request authentication is recorded. Every FHIR request
// with a credential produces one, so a deployment can keep the failures and
// drop these: settings.private.modules.AuditEvents.recordAuthenticationSuccess = false.
function recordsAuthenticationSuccess(settings) {
  if (!securityAuditEnabled(settings)) {
    return false;
  }
  const value = settings.private.modules.AuditEvents;
  return !(value && typeof value === 'object' && value.recordAuthenticationSuccess === false);
}

module.exports = {
  SECURITY_EVENTS,
  SECURITY_EVENT_SYSTEM,
  buildSecurityAuditEvent,
  recordsAuthenticationSuccess,
  ALLOWED_EXTRA_FIELDS,
  OUTCOME_CODES,
  MAX_EXTRA_BYTES,
  resolveActor,
  normalizeAction,
  sanitizeAdditionalData,
  sanitizeEntities,
  securityAuditEnabled
};
