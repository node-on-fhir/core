// server/lib/methodAccessRules.js
//
// Who may call a server method, and what a method may take from its caller
// (CareCommons security assessment 2026-12-23: SYS, CC-1, NF-1, NF-4).
//
// ServerMethods.define used to authorize only when a method declared
// `allow: { roles: [...] }`, and the role it compared was one of three FHIR
// access labels, so an `admin` gate could never pass. The rules here:
//
//   - `allow` is one of 'public', 'authenticated', 'clinician', 'admin', or
//     { roles: [...] }. 'clinician' also admits an administrator.
//   - a method that declares nothing is treated as the deployment's default
//     (settings.private.rpc.undeclaredAccess: 'authenticated' unless set to
//     'clinician', 'admin' or 'deny').
//   - a value that names a record (a patient id, a resource id) must be a
//     plain string, and an object that becomes part of a Mongo selector must
//     not carry an operator key.
//   - the dev/test fixtures (rpcTest.*, which can mint a signed-in session for
//     any role) are registered only for a test run or a local development boot.
//
// Pure and CommonJS (tests/unit/server/lib/methodAccessRules.test.mjs).

const patientLinkRules = require('./patientLinkRules.js');

const ACCESS_CLASSES = ['public', 'authenticated', 'clinician', 'admin'];
const UNDECLARED_CHOICES = ['authenticated', 'clinician', 'admin', 'deny'];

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

// What a method's `allow` option asks for:
//   { kind: 'public' | 'authenticated' | 'clinician' | 'admin' }
//   { kind: 'roles', roles: [...] }
//   { kind: 'undeclared' }   nothing declared
//   { kind: 'invalid' }      declared, but not something this file knows (denied)
function normalizeAllow(allow) {
  if (allow === undefined || allow === null) {
    return { kind: 'undeclared' };
  }
  if (typeof allow === 'string') {
    return ACCESS_CLASSES.includes(allow) ? { kind: allow } : { kind: 'invalid' };
  }
  if (typeof allow === 'object' && !Array.isArray(allow)) {
    if (typeof allow.access === 'string') {
      return ACCESS_CLASSES.includes(allow.access) ? { kind: allow.access } : { kind: 'invalid' };
    }
    const roles = roleNames(allow.roles);
    if (roles.length > 0) {
      return { kind: 'roles', roles: roles };
    }
    // { roles: [] } used to mean "anyone signed in"; keep that reading.
    if (Array.isArray(allow.roles)) {
      return { kind: 'authenticated' };
    }
  }
  return { kind: 'invalid' };
}

function undeclaredAccess(setting) {
  return UNDECLARED_CHOICES.includes(setting) ? setting : 'authenticated';
}

function allowed() {
  return { allowed: true };
}

function refused(reason) {
  return { allowed: false, reason: reason };
}

// input: { allow, userId, roles, contextRole, undeclaredSetting, methodName }
// contextRole is the role an HTTP credential resolved to ('SYSTEM' for the
// operator's system secret); roles is the account's own roles array.
function decide(input) {
  const details = input || {};
  let wanted = normalizeAllow(details.allow);
  const name = typeof details.methodName === 'string' ? details.methodName : 'this method';

  if (wanted.kind === 'invalid') {
    return refused(name + ' declares an access rule the server does not recognise');
  }
  if (wanted.kind === 'undeclared') {
    const fallback = undeclaredAccess(details.undeclaredSetting);
    if (fallback === 'deny') {
      return refused(name + ' declares no access rule and this deployment refuses undeclared methods');
    }
    wanted = { kind: fallback };
  }
  if (wanted.kind === 'public') {
    return allowed();
  }
  if (details.contextRole === 'SYSTEM' || details.contextRole === 'system') {
    return allowed();
  }
  if (!details.userId) {
    return refused('You must be signed in to call ' + name);
  }
  if (wanted.kind === 'authenticated') {
    return allowed();
  }

  // The account's own roles, plus the role an HTTP credential resolved to.
  const roles = roleNames(details.roles).concat(typeof details.contextRole === 'string' ? [details.contextRole] : []);
  const isAdministrator = patientLinkRules.isAdministrator(roles);
  if (wanted.kind === 'admin') {
    return isAdministrator ? allowed() : refused(name + ' is limited to administrators');
  }
  if (wanted.kind === 'clinician') {
    return (isAdministrator || patientLinkRules.isClinician(roles))
      ? allowed()
      : refused(name + ' is limited to clinicians and administrators');
  }
  // An explicit role list. An administrator passes any of them.
  if (isAdministrator) {
    return allowed();
  }
  return wanted.roles.some(function(role) { return roles.includes(role); })
    ? allowed()
    : refused(name + ' requires one of: ' + wanted.roles.join(', '));
}

// A value that names one record: a non-empty string of ordinary length.
// An object here ({ $ne: null }, { $regex: ... }) is how a selector is injected.
function isPlainId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 256;
}

// The first operator key found anywhere inside a value ('$where', '$ne', ...),
// or null. Also reports a non-plain object (a RegExp, a Date passed as a
// selector value is fine and is not reported).
function findOperatorKey(value, depth) {
  const level = typeof depth === 'number' ? depth : 0;
  if (level > 12) {
    return '(nested too deeply)';
  }
  if (value === null || typeof value !== 'object') {
    return null;
  }
  if (value instanceof RegExp) {
    return '(RegExp)';
  }
  if (value instanceof Date) {
    return null;
  }
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) {
      const found = findOperatorKey(value[index], level + 1);
      if (found) {
        return found;
      }
    }
    return null;
  }
  const keys = Object.keys(value);
  for (let index = 0; index < keys.length; index++) {
    const key = keys[index];
    if (key.charAt(0) === '$') {
      return key;
    }
    const found = findOperatorKey(value[key], level + 1);
    if (found) {
      return found;
    }
  }
  return null;
}

// Escape text so it can sit inside a RegExp as a literal.
function escapeRegExp(text) {
  return String(text === undefined || text === null ? '' : text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hostnameOf(rootUrl) {
  if (typeof rootUrl !== 'string' || rootUrl.length === 0) {
    return null;
  }
  try {
    return new URL(rootUrl).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  } catch (parseError) {
    return null;
  }
}

function isLoopbackHostname(hostname) {
  return hostname === 'localhost' || hostname === '::1' || hostname === '0.0.0.0'
    || (typeof hostname === 'string' && (/^127\./.test(hostname) || /\.localhost$/.test(hostname)));
}

// Whether the dev/test fixture methods are registered.
// input: { isProduction, isDevelopment, testRun, setting, rootUrl }
//   - never in a production build;
//   - always for a test run (TEST_RUN);
//   - settings.private.rpc.testFixtures true / false decides a development boot;
//   - otherwise a development boot registers them only when it serves a
//     loopback address. `meteor run` on a shared or staging host is still a
//     development boot whatever NODE_ENV says, and must not hand out sessions.
function testFixturesEnabled(input) {
  const details = input || {};
  if (details.isProduction === true) {
    return false;
  }
  if (details.testRun) {
    return true;
  }
  if (details.isDevelopment !== true) {
    return false;
  }
  if (details.setting === true) {
    return true;
  }
  if (details.setting === false) {
    return false;
  }
  return isLoopbackHostname(hostnameOf(details.rootUrl));
}

// Whether a development / operations feature (relaying an import to another
// server, fetching from an address the operator typed) may run.
// input: { isProduction, setting }
//   setting true  -> on everywhere (the operator chose it)
//   setting false -> off everywhere
//   otherwise     -> on outside production, off in production
function devOpsFeatureEnabled(input) {
  const details = input || {};
  if (details.setting === true) {
    return true;
  }
  if (details.setting === false) {
    return false;
  }
  return details.isProduction !== true;
}

const ACTION_CODES = { create: 'C', read: 'R', update: 'U', delete: 'D', execute: 'E', C: 'C', R: 'R', U: 'U', D: 'D', E: 'E' };

function shortText(value, max) {
  return typeof value === 'string' && value.length > 0 ? value.slice(0, max) : null;
}

// Whether method-access audit events are written. Unlike the server's own
// sign-in events these are on unless the deployment switches the audit trail
// off (settings.private.modules.AuditEvents false, or { enabled: false }):
// several methods let a clinician reach any patient's record, and the record
// of who did so is the control.
function accessAuditEnabled(settings) {
  const value = settings && settings.private && settings.private.modules
    ? settings.private.modules.AuditEvents
    : undefined;
  if (value === false) {
    return false;
  }
  if (value && typeof value === 'object' && !Array.isArray(value) && value.enabled === false) {
    return false;
  }
  return true;
}

// The FHIR AuditEvent for one method call that read, wrote, exported or sent
// patient data. input: { method, action, userId, roles, patientId,
//   resourceType, resourceId, description, success, address, destination,
//   count, now }
// Never pass record content, a token or a key; nothing here reads one.
function buildAccessAuditEvent(input) {
  const details = input || {};
  const method = shortText(details.method, 200);
  if (!method) {
    return null;
  }
  const action = ACTION_CODES[details.action] || 'E';
  const userId = shortText(details.userId, 200);
  const recorded = (details.now instanceof Date ? details.now : new Date()).toISOString();

  const agent = { requestor: true };
  agent.who = userId ? { reference: 'User/' + userId, display: userId } : { display: 'Anonymous' };
  const roles = roleNames(details.roles).slice(0, 10);
  if (roles.length > 0) {
    agent.role = roles.map(function(role) { return { text: role.slice(0, 80) }; });
  }
  const address = shortText(details.address, 100);
  if (address) {
    agent.network = { address: address, type: '2' };
  }

  const auditEvent = {
    resourceType: 'AuditEvent',
    type: { system: 'http://dicom.nema.org/resources/ontology/DCM', code: '110110', display: 'Patient Record' },
    subtype: [{ system: 'urn:honeycomb:method-access', code: method, display: method }],
    action: action,
    recorded: recorded,
    outcome: details.success === false ? '4' : '0',
    agent: [agent],
    source: {
      observer: { display: 'Honeycomb FHIR Server' },
      type: [{ system: 'http://terminology.hl7.org/CodeSystem/security-source-type', code: '4', display: 'Application Server' }]
    }
  };
  const description = shortText(details.description, 500);
  if (description) {
    auditEvent.outcomeDesc = description;
  }

  const entity = [];
  const patientId = shortText(details.patientId, 200);
  if (patientId) {
    entity.push({
      what: { reference: 'Patient/' + patientId },
      type: { system: 'http://terminology.hl7.org/CodeSystem/audit-entity-type', code: '1', display: 'Person' },
      role: { system: 'http://terminology.hl7.org/CodeSystem/object-role', code: '1', display: 'Patient' }
    });
  }
  const resourceType = shortText(details.resourceType, 80);
  const resourceId = shortText(details.resourceId, 200);
  if (resourceType && /^[A-Za-z]+$/.test(resourceType)) {
    const what = resourceId ? { reference: resourceType + '/' + resourceId } : { display: resourceType };
    const item = {
      what: what,
      type: { system: 'http://terminology.hl7.org/CodeSystem/audit-entity-type', code: '2', display: 'System Object' }
    };
    if (Number.isInteger(details.count) && details.count >= 0) {
      item.detail = [{ type: 'count', valueString: String(details.count) }];
    }
    entity.push(item);
  }
  const destination = shortText(details.destination, 300);
  if (destination) {
    entity.push({
      what: { display: destination },
      type: { system: 'http://terminology.hl7.org/CodeSystem/audit-entity-type', code: '2', display: 'System Object' },
      role: { system: 'http://terminology.hl7.org/CodeSystem/object-role', code: '8', display: 'Destination' }
    });
  }
  if (entity.length > 0) {
    auditEvent.entity = entity;
  }
  return auditEvent;
}

// The host part of a URL, for an audit entry: never the path or query, which
// can carry a key or an identifier.
function destinationOf(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0) {
    return null;
  }
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol + '//' + parsed.host;
  } catch (parseError) {
    return null;
  }
}

module.exports = {
  ACCESS_CLASSES,
  normalizeAllow,
  undeclaredAccess,
  decide,
  isPlainId,
  findOperatorKey,
  escapeRegExp,
  isLoopbackHostname,
  testFixturesEnabled,
  devOpsFeatureEnabled,
  accessAuditEnabled,
  buildAccessAuditEvent,
  destinationOf
};
