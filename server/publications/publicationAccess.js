// server/publications/publicationAccess.js
//
// Meteor wiring for server/lib/publicationRules.js: work out who is
// subscribing (roles and patient set, read on the server) and build the
// selector and options a PHI publication may use (security sweep 2026-12-22,
// finding C-2).
//
// A publication uses it like this:
//
//   Meteor.publish('conditions.byPatient', async function(patientId) {
//     const caller = await resolvePublicationCaller(this.userId);
//     if (!caller) { return this.ready(); }
//     return Conditions.find(patientScopedSelector(caller, patientId), findOptions());
//   });
//
// Also registered as Meteor.PublicationAccess so workflow packages can use it
// without importing a host path; a package that finds it missing must publish
// nothing.

import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';
import { resolvePatientSet } from '/imports/lib/resolvePatientSet.js';
import publicationRules from '/server/lib/publicationRules.js';
import communicationAccessRules from '/server/lib/communicationAccessRules.js';

const log = (Meteor.Logger ? Meteor.Logger.for('publicationAccess') : console);

// Who is subscribing, or null when nobody is signed in (publish nothing).
export async function resolvePublicationCaller(userId) {
  if (!userId) {
    return null;
  }
  const user = await Meteor.users.findOneAsync({ _id: userId }, { fields: { roles: 1, practitionerId: 1 } });
  if (!user) {
    log.debug('resolvePublicationCaller: no such account');
    return null;
  }
  const patientSet = await resolvePatientSet(userId);
  return publicationRules.describeCaller({
    userId: userId,
    roles: get(user, 'roles', []),
    practitionerId: get(user, 'practitionerId'),
    memberPatientIds: get(patientSet, 'memberPatientIds', []),
    practitionerFullAccess: get(Meteor, 'settings.private.accessControl.practitionerFullAccess', true)
  });
}

// The selector for "records about the patients this caller may see", ANDed
// onto an optional filter. requestedPatientId narrows it to one patient and
// is honoured only when the caller may see that patient.
export function patientScopedSelector(caller, requestedPatientId, filter, options) {
  const scope = publicationRules.patientScope(caller, requestedPatientId);
  return publicationRules.andSelectors(filter || {}, publicationRules.patientScopeSelector(scope, options));
}

// The same for a Communication, which a caller may also see as its sender or
// recipient (server/lib/communicationAccessRules.js).
export function communicationScopedSelector(caller, filter) {
  return communicationAccessRules.scopeQuery(filter || {}, caller);
}

function subscriptionLimit() {
  const configured = Number(get(Meteor, 'settings.public.defaults.subscriptionLimit', 1000));
  return (Number.isInteger(configured) && configured > 0) ? configured : 1000;
}

// Find options: a limit between 1 and the configured subscription limit, an
// optional fixed sort, and nothing the client chose beyond the limit.
export function findOptions(requestedLimit, defaultLimit, sort) {
  const maximum = subscriptionLimit();
  const options = { limit: publicationRules.clampLimit(requestedLimit, defaultLimit || maximum, maximum) };
  if (sort) {
    options.sort = sort;
  }
  return options;
}

// Find options rebuilt from a client options object (limit and sort only).
export function findOptionsFromClient(clientOptions, defaultSort) {
  const maximum = subscriptionLimit();
  return publicationRules.safeFindOptions(clientOptions, { limit: maximum, maxLimit: maximum, sort: defaultSort });
}

export function isProductionDeployment() {
  return publicationRules.isProductionDeployment({
    meteorIsProduction: Meteor.isProduction,
    nodeEnv: process.env.NODE_ENV,
    settingsEnvironment: get(Meteor, 'settings.public.environment')
  });
}

const PublicationAccess = {
  rules: publicationRules,
  resolvePublicationCaller: resolvePublicationCaller,
  patientScopedSelector: patientScopedSelector,
  communicationScopedSelector: communicationScopedSelector,
  findOptions: findOptions,
  findOptionsFromClient: findOptionsFromClient,
  isProductionDeployment: isProductionDeployment
};

Meteor.PublicationAccess = PublicationAccess;

export default PublicationAccess;
