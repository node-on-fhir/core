// server/lib/requireSigningRole.js
//
// Role gate for server methods that sign with the server's own key or mint a
// certificate from it. The caller must be signed in and hold `admin` or
// `sysadmin`. The decision itself is in server/lib/signingRole.js (pure,
// unit-tested); this file supplies the Meteor data access.
//
// Two role stores exist in this app: the `roles` array on the user document
// (written at account creation, read by the client) and the alanning:roles
// assignment collection. An account can hold a role in either, so both are
// consulted.

import { Meteor } from 'meteor/meteor';
import { Roles } from 'meteor/alanning:roles';
import { get } from 'lodash';

import signingRole from './signingRole.js';

const log = (Meteor.Logger ? Meteor.Logger.for('SigningRole') : console);

async function findUserRoles(userId) {
  const user = await Meteor.users.findOneAsync({ _id: userId }, { fields: { roles: 1 } });
  return get(user, 'roles');
}

async function lookupAssignedRole(userId, roles) {
  return Boolean(await Roles.userIsInRoleAsync(userId, roles));
}

// True when the user holds `admin` or `sysadmin` in either role store.
export async function userIsAdminOrSysadmin(userId) {
  return await signingRole.userMaySign(userId, {
    findUserRoles: findUserRoles,
    lookupAssignedRole: lookupAssignedRole
  });
}

export async function requireSigningRole(context, methodName) {
  const userId = get(context, 'userId');
  const allowed = await userIsAdminOrSysadmin(userId);
  if (allowed) {
    return;
  }
  log.warn('signing refused: caller is not an admin or sysadmin', { method: methodName, userId: userId || null });
  throw new Meteor.Error('not-authorized', 'This action requires the admin or sysadmin role.');
}
