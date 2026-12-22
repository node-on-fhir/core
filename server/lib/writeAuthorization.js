// server/lib/writeAuthorization.js
//
// Who may create, update, patch or delete a resource through the FHIR REST
// API (security sweep 2026-12-22, finding C-3). The write handlers used to
// check only that the caller had SOME recognised role: a patient account could
// create a record on another patient, write shared directory resources, and
// move its own record onto another patient by editing its subject.
//
// authorizeWrite() answers in four steps:
//
//   1. Scope. An OAuth token must carry a write scope for the resource type
//      and interaction (create / update / delete).
//   2. Privilege. These callers are not held to a patient compartment:
//      SYSTEM and noauth; clinicians while practitionerFullAccess is on; an
//      administrator signed in with a Meteor login (never an OAuth token); and
//      a token whose write scope for the type is a system/ scope.
//   3. Type. Anyone else needs the role's existing "access" grant for the
//      resource type. (The access-control list has no separate write actions.)
//   4. Compartment. Anyone else may write only inside their own patient's
//      compartment: the record must point at the caller's patient, every
//      patient reference on it must, and on update or patch that has to hold
//      for the stored record AND for the record as it would be afterwards.
//      They may also not change Patient.link, which decides which other
//      records an account can reach.
//
// The compartment test here is stricter than the read one in
// patientCompartment.js on purpose: reads treat an 'unrestricted' security
// label and the shared directory types (Organization, Practitioner, ...) as
// open, which is right for reading and wrong for writing.
//
// Pure and CommonJS (tests/unit/server/lib/writeAuthorization.test.mjs).

const { get, set, cloneDeep, isEqual } = require('lodash');

const INTERACTION_LETTER = { create: 'c', update: 'u', delete: 'd' };
const ADMIN_ROLES = ['admin', 'sysadmin'];
const CLINICIAN_ROLES = ['healthcare practitioner', 'healthcare provider'];
const SCOPE_PATTERN = /^(patient|user|system)\/([A-Za-z]+|\*)\.([a-z*]+)(\?.*)?$/;
const LETTER_PERMISSIONS = /^[cruds]+$/;

// Where a resource names the patient it belongs to.
const PATIENT_REFERENCE_PATHS = ['subject.reference', 'patient.reference', 'beneficiary.reference', 'for.reference'];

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

// True for a user document's roles that include admin or sysadmin.
function isAdministratorRoles(roles) {
  return roleNames(roles).some(function(role) { return ADMIN_ROLES.includes(role); });
}

// ---- scopes ---------------------------------------------------------------

// 'patient/Observation.cruds?category=x' -> { context, resourceType, permissions, query }
function parseScope(scope) {
  if (typeof scope !== 'string') {
    return null;
  }
  const match = scope.match(SCOPE_PATTERN);
  if (!match) {
    return null;
  }
  return { context: match[1], resourceType: match[2], permissions: match[3], query: match[4] ? match[4].slice(1) : '' };
}

function permissionsAllow(permissions, interaction) {
  if (permissions === '*' || permissions === 'write') {
    return true;
  }
  if (permissions === 'read') {
    return false;
  }
  // SMART v2 letters. Guard against words that are not a letter set.
  if (!LETTER_PERMISSIONS.test(permissions)) {
    return false;
  }
  return permissions.includes(INTERACTION_LETTER[interaction]);
}

// The scopes in a scope string that allow `interaction` on `resourceType`.
// A scope limited by a query (patient/Observation.cruds?category=...) is not
// counted: this server filters reads by such limits but does not check a
// written record against them, so it grants no write.
function writeScopesFor(scopeString, resourceType, interaction) {
  if (typeof scopeString !== 'string' || !INTERACTION_LETTER[interaction]) {
    return [];
  }
  return scopeString.trim().split(/\s+/).map(parseScope).filter(function(parsed) {
    return parsed !== null
      && parsed.query === ''
      && (parsed.resourceType === resourceType || parsed.resourceType === '*')
      && permissionsAllow(parsed.permissions, interaction);
  });
}

// ---- compartment ----------------------------------------------------------

function patientReferenceVariants(patientId) {
  return [patientId, 'Patient/' + patientId, 'urn:uuid:' + patientId];
}

// Does this record sit inside the caller's own patient compartment, for the
// purpose of writing it?
//   - a Patient resource: it IS the caller's patient (by id);
//   - anything else: it names a patient in at least one of the usual places,
//     and every place that is filled in names the caller's patient.
function recordInWriteCompartment(record, authorizationContext, resourceType) {
  if (!record || typeof record !== 'object') {
    return false;
  }
  const patientId = get(authorizationContext, 'patientId');
  if (typeof patientId !== 'string' || patientId.length === 0) {
    return false;
  }
  if (resourceType === 'Patient') {
    return get(record, 'id') === patientId;
  }
  const allowed = patientReferenceVariants(patientId);
  let named = 0;
  for (const path of PATIENT_REFERENCE_PATHS) {
    const holder = get(record, path.split('.')[0]);
    if (holder === undefined || holder === null) {
      continue;
    }
    // The slot is filled in: it must be a plain reference to the caller's patient.
    if (!allowed.includes(get(record, path))) {
      return false;
    }
    named += 1;
  }
  return named > 0;
}

// A record's link entries, with "no links" in one shape however it is stored.
function linksOf(record) {
  const links = record && typeof record === 'object' ? record.link : undefined;
  return Array.isArray(links) && links.length > 0 ? links : [];
}

// ---- privilege ------------------------------------------------------------

// Callers not held to a patient compartment when writing. Also decides who
// may set meta.security labels.
function isPrivilegedWriter(input) {
  const context = input && input.authorizationContext;
  if (!context || typeof context !== 'object') {
    return false;
  }
  const role = context.role;
  if (role === 'SYSTEM' || role === 'noauth') {
    return true;
  }
  if (context.isOAuthToken === true) {
    // A token is privileged only through a system/ write scope for this type.
    return writeScopesFor(context.scope, input.resourceType, input.interaction || 'update').some(function(scope) {
      return scope.context === 'system';
    });
  }
  if (CLINICIAN_ROLES.includes(role) && input.practitionerFullAccess !== false) {
    return true;
  }
  return context.isAdmin === true;
}

// ---- the decision ---------------------------------------------------------

function refuse(status, reason) {
  return { allowed: false, status: status, reason: reason };
}

// input: {
//   authorizationContext   as FhirAuth.parseUserAuthorization returns it
//   resourceType           the route's resource type
//   interaction            'create' | 'update' | 'delete'  (patch is 'update')
//   incomingRecord         the record as it will be stored (create, update)
//   existingRecord         the stored record (update, delete)
//   practitionerFullAccess settings.private.accessControl.practitionerFullAccess
//   roleHasAccess          does the role hold the "access" grant for the type
//   accessControlDisabled  settings.private.fhir.disableAccessControl
// }
// Returns { allowed: true } or { allowed: false, status, reason }.
function authorizeWrite(input) {
  const context = input && input.authorizationContext;
  if (!context || typeof context !== 'object') {
    return refuse(401, 'not authenticated');
  }
  const interaction = input.interaction;
  if (!INTERACTION_LETTER[interaction]) {
    return refuse(403, 'unknown interaction');
  }
  const resourceType = input.resourceType;

  // 1. Scope
  if (context.isOAuthToken === true && writeScopesFor(context.scope, resourceType, interaction).length === 0) {
    return refuse(403, 'the token has no scope that allows ' + interaction + ' on ' + resourceType);
  }

  // An explicitly disabled access-control list switches off the role and
  // compartment checks (the instance handlers already behave this way);
  // production refuses to boot with it set unless it is a declared sandbox.
  if (input.accessControlDisabled === true) {
    return { allowed: true, via: 'access-control-disabled' };
  }

  // 2. Privilege
  if (isPrivilegedWriter(input)) {
    return { allowed: true, via: 'privileged' };
  }

  // 3. Type
  if (input.roleHasAccess !== true) {
    return refuse(403, 'this role may not write ' + resourceType + ' resources');
  }

  // 4. Compartment
  if (interaction !== 'create') {
    if (!input.existingRecord) {
      return refuse(403, 'no stored record to authorize against');
    }
    if (!recordInWriteCompartment(input.existingRecord, context, resourceType)) {
      return refuse(403, 'the resource is outside the caller\'s patient compartment');
    }
  }
  if (interaction !== 'delete') {
    if (!recordInWriteCompartment(input.incomingRecord, context, resourceType)) {
      return refuse(403, 'the resource would be outside the caller\'s patient compartment');
    }
    // Patient.link decides which other records an account can reach, so a
    // caller held to a compartment may not write it through this API. Links
    // are made by patients.link, which checks both records.
    if (resourceType === 'Patient' && !isEqual(linksOf(input.incomingRecord), linksOf(input.existingRecord))) {
      return refuse(403, 'Patient.link cannot be changed through this API');
    }
  }
  return { allowed: true, via: 'compartment' };
}

// ---- patch helpers --------------------------------------------------------

const FORBIDDEN_PATCH_KEYS = ['_id', 'id', 'resourceType'];
const FORBIDDEN_PATCH_SEGMENTS = ['__proto__', 'constructor', 'prototype'];

// The patch handler takes field paths from the query string. Paths that must
// never be patched: the record's identity, its type, anything that is a Mongo
// operator, and anything that walks the prototype chain.
function forbiddenPatchKeys(keys) {
  return (Array.isArray(keys) ? keys : []).filter(function(key) {
    if (typeof key !== 'string' || key.length === 0) {
      return true;
    }
    const segments = key.split('.');
    if (FORBIDDEN_PATCH_KEYS.includes(segments[0])) {
      return true;
    }
    return segments.some(function(segment) {
      return segment.length === 0 || segment.charAt(0) === '$' || FORBIDDEN_PATCH_SEGMENTS.includes(segment);
    });
  });
}

// The record as it would be after a { path: value } patch is $set onto it.
function previewPatch(existingRecord, setObject) {
  const preview = cloneDeep(existingRecord || {});
  Object.keys(setObject || {}).forEach(function(path) {
    set(preview, path, setObject[path]);
  });
  return preview;
}

// The record as it would be after an update that $sets the body's top-level
// fields onto the stored record (fields the body leaves out are kept).
function previewUpdate(existingRecord, incomingRecord) {
  return Object.assign({}, existingRecord || {}, incomingRecord || {});
}

module.exports = {
  PATIENT_REFERENCE_PATHS,
  isAdministratorRoles,
  parseScope,
  writeScopesFor,
  recordInWriteCompartment,
  isPrivilegedWriter,
  authorizeWrite,
  forbiddenPatchKeys,
  previewPatch,
  previewUpdate
};
