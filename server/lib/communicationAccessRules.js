// server/lib/communicationAccessRules.js
//
// Who may read and write a Communication through the communications.* methods
// (security sweep 2026-12-22, finding C-1).
//
//   - an administrator may read and write any message;
//   - a clinician may too, while settings.private.accessControl
//     .practitionerFullAccess is on (the default);
//   - anyone else may READ a message that is about one of their own patient
//     records, or that they sent or received;
//   - anyone else may WRITE a message only when its subject, if it has one, is
//     one of their own patient records, and the message is about their patient
//     or names them as sender or recipient. Naming yourself as the sender is
//     never enough to file a message on another patient's chart.
//
// "Their own patient records" is the caller's patient set (the linked record
// plus records linked to it), worked out by the caller of these functions.
//
// Also here: the Mongo form of the read rule (so a search is scoped in the
// database rather than filtered after a limit), and the field whitelist for
// records the client sends.
//
// Pure and CommonJS (tests/unit/server/lib/communicationAccessRules.test.mjs).

const ADMIN_ROLES = ['admin', 'sysadmin'];
const CLINICIAN_ROLES = [
  'healthcare practitioner', 'healthcare-practitioner', 'practitioner',
  'healthcare provider', 'healthcare-provider'
];

const COMMUNICATION_STATUSES = [
  'preparation', 'in-progress', 'not-done', 'on-hold', 'stopped', 'completed', 'entered-in-error', 'unknown'
];

// The FHIR R4 Communication elements a client may set. Not here on purpose:
// _id and id (the server assigns them), resourceType (forced), meta (security
// labels and provenance are not the client's to write), and anything that is
// not a Communication element.
const WRITABLE_FIELDS = [
  'status', 'statusReason', 'category', 'priority', 'medium', 'subject', 'topic', 'about',
  'encounter', 'sent', 'received', 'recipient', 'sender', 'reasonCode', 'reasonReference',
  'payload', 'note', 'identifier', 'basedOn', 'partOf', 'inResponseTo', 'text', 'language'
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

function nonEmptyStrings(list) {
  return (Array.isArray(list) ? list : []).filter(function(value) {
    return typeof value === 'string' && value.length > 0;
  });
}

// caller: { roles, userId, practitionerId, memberPatientIds, practitionerFullAccess }
function hasFullAccess(caller) {
  const names = roleNames(caller && caller.roles);
  if (names.some(function(role) { return ADMIN_ROLES.includes(role); })) {
    return true;
  }
  const clinician = names.some(function(role) { return CLINICIAN_ROLES.includes(role); });
  return clinician && (caller.practitionerFullAccess !== false);
}

// The reference strings that mean "one of the caller's patient records".
function patientReferences(caller) {
  const references = [];
  nonEmptyStrings(caller && caller.memberPatientIds).forEach(function(id) {
    references.push('Patient/' + id, 'urn:uuid:' + id);
  });
  return references;
}

// The reference strings that mean "the caller" as a sender or recipient. The
// message form writes Practitioner/<account id> for whoever is signed in, so
// the account id counts under both resource types.
function identityReferences(caller) {
  const references = patientReferences(caller);
  if (caller && typeof caller.userId === 'string' && caller.userId.length > 0) {
    references.push('Practitioner/' + caller.userId, 'Patient/' + caller.userId);
  }
  if (caller && typeof caller.practitionerId === 'string' && caller.practitionerId.length > 0) {
    references.push('Practitioner/' + caller.practitionerId);
  }
  return references;
}

function referenceOf(value) {
  return value && typeof value === 'object' && typeof value.reference === 'string' ? value.reference : null;
}

function subjectIsCallersPatient(record, caller) {
  const subject = referenceOf(record && record.subject);
  return subject !== null && patientReferences(caller).includes(subject);
}

function callerIsParticipant(record, caller) {
  const mine = identityReferences(caller);
  const sender = referenceOf(record && record.sender);
  if (sender !== null && mine.includes(sender)) {
    return true;
  }
  const recipients = Array.isArray(record && record.recipient) ? record.recipient : [];
  return recipients.some(function(recipient) {
    const reference = referenceOf(recipient);
    return reference !== null && mine.includes(reference);
  });
}

function mayReadCommunication(record, caller) {
  if (!record || typeof record !== 'object' || !caller) {
    return false;
  }
  if (hasFullAccess(caller)) {
    return true;
  }
  return subjectIsCallersPatient(record, caller) || callerIsParticipant(record, caller);
}

function mayWriteCommunication(record, caller) {
  if (!record || typeof record !== 'object' || !caller) {
    return false;
  }
  if (hasFullAccess(caller)) {
    return true;
  }
  // Anything in the subject slot must resolve to the caller's own patient: a
  // subject that is present but not a plain reference to one is refused too.
  const hasSubject = record.subject !== undefined && record.subject !== null;
  if (hasSubject && !subjectIsCallersPatient(record, caller)) {
    return false;
  }
  return subjectIsCallersPatient(record, caller) || callerIsParticipant(record, caller);
}

// The read rule as a Mongo selector, to AND onto a search. null means "no
// restriction" (full access). A caller with no patient record and no identity
// gets a selector that matches nothing.
function buildCommunicationScopeQuery(caller) {
  if (!caller) {
    return { _id: { $in: [] } };
  }
  if (hasFullAccess(caller)) {
    return null;
  }
  const clauses = [];
  const patients = patientReferences(caller);
  if (patients.length > 0) {
    clauses.push({ 'subject.reference': { $in: patients } });
  }
  const mine = identityReferences(caller);
  if (mine.length > 0) {
    clauses.push({ 'sender.reference': { $in: mine } });
    clauses.push({ 'recipient.reference': { $in: mine } });
  }
  if (clauses.length === 0) {
    return { _id: { $in: [] } };
  }
  return { $or: clauses };
}

// Copy only the writable Communication elements out of what the client sent.
function pickWritableFields(input) {
  const output = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return output;
  }
  WRITABLE_FIELDS.forEach(function(field) {
    if (Object.prototype.hasOwnProperty.call(input, field) && input[field] !== undefined) {
      output[field] = input[field];
    }
  });
  return output;
}

function isValidStatus(status) {
  return typeof status === 'string' && COMMUNICATION_STATUSES.includes(status);
}

// Equality filters a search may use, from named string params. Anything that
// is not a non-empty string is ignored, so an operator object cannot get in.
const SEARCH_FILTER_PATHS = {
  status: 'status',
  subject: 'subject.reference',
  sender: 'sender.reference',
  recipient: 'recipient.reference',
  category: 'category.coding.code'
};

function buildSearchFilter(params) {
  const filter = {};
  Object.keys(SEARCH_FILTER_PATHS).forEach(function(name) {
    const value = params && params[name];
    if (typeof value === 'string' && value.length > 0) {
      filter[SEARCH_FILTER_PATHS[name]] = value;
    }
  });
  return filter;
}

function clampLimit(value, fallback, maximum) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) {
    return fallback;
  }
  return Math.min(number, maximum);
}

// AND the caller's scope onto a filter. Kept as $and so a filter with its own
// $or is not overwritten by the scope's $or.
function scopeQuery(filter, caller) {
  const scope = buildCommunicationScopeQuery(caller);
  if (scope === null) {
    return filter || {};
  }
  if (!filter || Object.keys(filter).length === 0) {
    return scope;
  }
  return { $and: [filter, scope] };
}

module.exports = {
  COMMUNICATION_STATUSES,
  WRITABLE_FIELDS,
  hasFullAccess,
  mayReadCommunication,
  mayWriteCommunication,
  buildCommunicationScopeQuery,
  scopeQuery,
  pickWritableFields,
  isValidStatus,
  buildSearchFilter,
  clampLimit
};
