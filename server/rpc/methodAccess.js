// server/rpc/methodAccess.js
//
// Meteor wiring for server/lib/methodAccessRules.js: what a server method uses
// to bind the ids it was handed to the person calling it, and to leave an
// audit record when it reads, writes, exports or sends patient data
// (CareCommons security assessment 2026-12-23).
//
// A method's role gate is declared, not coded:
//
//   Meteor.ServerMethods.define('orders.submit', {
//     requireAuth: true,
//     allow: 'clinician',            // 'public' | 'authenticated' | 'clinician' | 'admin' | { roles: [...] }
//     phi: true
//   }, async function(params, context) {
//     const access = Meteor.MethodAccess;
//     await access.requirePatientAccess(context, params.patientId);   // throws unless this caller may reach that patient
//     ...
//     await access.audit(context, { method: 'orders.submit', action: 'create', patientId: params.patientId, resourceType: 'ServiceRequest' });
//   });
//
// requirePatientAccess follows the same rule as the PHI publications
// (server/lib/publicationRules.js): an administrator, and a clinician while
// settings.private.accessControl.practitionerFullAccess is on, may reach any
// patient; anyone else only their own patient set. Because a clinician can
// reach any patient, methods that do so on a clinician's behalf call audit().
//
// Also registered as Meteor.MethodAccess so workflow packages can use it
// without importing a host path. A package that finds it missing must refuse
// the call (see requireMethodAccess in each package), never carry on unchecked.

import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';

import { AuditEvents } from '/imports/lib/schemas/SimpleSchemas/AuditEvents';
import methodAccessRules from '/server/lib/methodAccessRules.js';
import publicationRules from '/server/lib/publicationRules.js';
import patientLinkRules from '/server/lib/patientLinkRules.js';
import { resolvePublicationCaller, patientScopedSelector, findOptions, isProductionDeployment } from '/server/publications/publicationAccess.js';
import { safeOutboundFetch, assertSafeOutboundUrl } from '/imports/lib/outboundUrlPolicy.js';

const log = (Meteor.Logger ? Meteor.Logger.for('MethodAccess') : console);

function userIdOf(contextOrUserId) {
  if (typeof contextOrUserId === 'string') {
    return contextOrUserId;
  }
  return get(contextOrUserId, 'userId') || null;
}

function refuse(reason) {
  return new Meteor.Error('not-authorized', reason);
}

// Who is calling: { userId, roles, isAdministrator, isClinician, fullAccess,
// memberPatientIds, practitionerId }, or null when nobody is signed in.
// Accepts a method context, a publication's `this`, or a user id.
export async function resolveCaller(contextOrUserId) {
  return await resolvePublicationCaller(userIdOf(contextOrUserId));
}

// Throws unless someone is signed in. Returns the caller.
export async function requireCaller(contextOrUserId) {
  const caller = await resolveCaller(contextOrUserId);
  if (!caller) {
    throw refuse('You must be signed in.');
  }
  return caller;
}

export async function requireClinician(contextOrUserId, what) {
  const caller = await requireCaller(contextOrUserId);
  if (!(caller.isClinician || caller.isAdministrator)) {
    throw refuse((what || 'This action') + ' is limited to clinicians and administrators.');
  }
  return caller;
}

export async function requireAdmin(contextOrUserId, what) {
  const caller = await requireCaller(contextOrUserId);
  if (!caller.isAdministrator) {
    throw refuse((what || 'This action') + ' is limited to administrators.');
  }
  return caller;
}

// Whether the caller holds one of the named roles (an administrator always does).
export function callerHasRole(caller, roles) {
  if (!caller) {
    return false;
  }
  if (caller.isAdministrator) {
    return true;
  }
  const wanted = Array.isArray(roles) ? roles : [];
  return (caller.roles || []).some(function(role) {
    return wanted.includes(typeof role === 'string' ? role : get(role, '_id'));
  });
}

// May this caller reach that patient? patientId is the id the client sent
// (a Patient _id or FHIR id, or a "Patient/<id>" reference).
export function canAccessPatient(caller, patientId) {
  if (!caller || !methodAccessRules.isPlainId(patientId)) {
    return false;
  }
  const bare = patientId.replace(/^Patient\//, '').replace(/^urn:uuid:/, '');
  const scope = publicationRules.patientScope(caller, bare);
  return !(scope.none === true);
}

// Throws unless the caller may reach that patient. Returns the caller.
// A missing or non-string id is refused: an object here is a selector injection.
export async function requirePatientAccess(contextOrUserId, patientId) {
  const caller = await requireCaller(contextOrUserId);
  if (!methodAccessRules.isPlainId(patientId)) {
    throw new Meteor.Error('invalid-params', 'A patient id is required.');
  }
  if (!canAccessPatient(caller, patientId)) {
    log.warn('patient access refused', { userId: caller.userId });
    throw refuse('You do not have access to that patient record.');
  }
  return caller;
}

// The patient a stored record is about, as a bare id, or null.
export function patientIdOfRecord(record) {
  const paths = ['subject.reference', 'patient.reference', 'beneficiary.reference', 'for.reference'];
  for (let index = 0; index < paths.length; index++) {
    const direct = get(record, paths[index]);
    const reference = typeof direct === 'string' ? direct : get(record, paths[index].replace('.reference', '.0.reference'));
    if (typeof reference === 'string' && reference.length > 0) {
      const bare = reference.replace(/^urn:uuid:/, '');
      const marker = bare.lastIndexOf('Patient/');
      if (marker >= 0) {
        return bare.slice(marker + 'Patient/'.length).split('/')[0];
      }
      if (bare.indexOf('/') === -1) {
        return bare;
      }
    }
  }
  return null;
}

// Throws unless the caller may reach the patient a stored record is about.
// A record that names no patient is refused for anyone without full access.
export async function requireRecordAccess(contextOrUserId, record) {
  const caller = await requireCaller(contextOrUserId);
  if (caller.fullAccess) {
    return caller;
  }
  const patientId = record ? patientIdOfRecord(record) : null;
  if (!patientId || !canAccessPatient(caller, patientId)) {
    log.warn('record access refused', { userId: caller.userId });
    throw refuse('You do not have access to that record.');
  }
  return caller;
}

// Throws 'invalid-params' unless `value` is a plain non-empty string.
export function assertPlainId(value, name) {
  if (!methodAccessRules.isPlainId(value)) {
    throw new Meteor.Error('invalid-params', (name || 'id') + ' must be a plain string.');
  }
  return value;
}

// Throws 'invalid-params' when an object that will become part of a Mongo
// selector or document carries an operator key ($where, $ne, ...) or a RegExp.
export function assertNoOperators(value, name) {
  const found = methodAccessRules.findOperatorKey(value);
  if (found) {
    throw new Meteor.Error('invalid-params', (name || 'value') + ' may not contain ' + found + '.');
  }
  return value;
}

// Development / operations features (relaying an import to another server,
// fetching an address the operator typed): on outside production, off in a
// production deployment unless the named settings.private path is true.
export function devOpsFeatureEnabled(settingsPrivatePath) {
  return methodAccessRules.devOpsFeatureEnabled({
    isProduction: isProductionDeployment(),
    setting: settingsPrivatePath ? get(Meteor, 'settings.private.' + settingsPrivatePath) : undefined
  });
}

export function requireDevOpsFeature(settingsPrivatePath, what) {
  if (!devOpsFeatureEnabled(settingsPrivatePath)) {
    throw new Meteor.Error('feature-disabled',
      (what || 'This feature') + ' is off in a production deployment. Set Meteor.settings.private.' + settingsPrivatePath + ' to true to enable it.');
  }
}

// Write one AuditEvent for a method call that read, wrote, exported or sent
// patient data. details: { method, action ('read' | 'create' | 'update' |
// 'delete' | 'execute'), patientId, resourceType, resourceId, description,
// success, destination (a URL: only its origin is kept), count }.
// Never throws: the audit trail must not fail the clinical action, and a
// failure to write it is logged as an error.
export async function audit(context, details) {
  try {
    if (!methodAccessRules.accessAuditEnabled(Meteor.settings)) {
      return null;
    }
    const userId = userIdOf(context);
    let roles = get(details, 'roles');
    if (!Array.isArray(roles) && userId) {
      const user = await Meteor.users.findOneAsync({ _id: userId }, { fields: { roles: 1 } });
      roles = get(user, 'roles', []);
    }
    const auditEvent = methodAccessRules.buildAccessAuditEvent(Object.assign({}, details, {
      userId: userId,
      roles: roles,
      address: get(context, 'ip'),
      destination: methodAccessRules.destinationOf(get(details, 'destination')) || undefined
    }));
    if (!auditEvent) {
      log.error('Audit event not recorded: no method name given');
      return null;
    }
    return await AuditEvents.insertAsync(auditEvent);
  } catch (error) {
    log.error('Could not store a method-access audit event', { method: get(details, 'method'), message: error.message });
    return null;
  }
}

const MethodAccess = {
  rules: methodAccessRules,
  resolveCaller: resolveCaller,
  requireCaller: requireCaller,
  requireClinician: requireClinician,
  requireAdmin: requireAdmin,
  callerHasRole: callerHasRole,
  canAccessPatient: canAccessPatient,
  requirePatientAccess: requirePatientAccess,
  requireRecordAccess: requireRecordAccess,
  patientIdOfRecord: patientIdOfRecord,
  patientScopedSelector: patientScopedSelector,
  findOptions: findOptions,
  assertPlainId: assertPlainId,
  assertNoOperators: assertNoOperators,
  escapeRegExp: methodAccessRules.escapeRegExp,
  isClinicianRoles: patientLinkRules.isClinician,
  isAdministratorRoles: patientLinkRules.isAdministrator,
  isProductionDeployment: isProductionDeployment,
  devOpsFeatureEnabled: devOpsFeatureEnabled,
  requireDevOpsFeature: requireDevOpsFeature,
  safeFetch: safeOutboundFetch,
  assertSafeUrl: assertSafeOutboundUrl,
  audit: audit
};

Meteor.MethodAccess = MethodAccess;

export default MethodAccess;
