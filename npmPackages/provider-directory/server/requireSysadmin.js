// npmPackages/provider-directory/server/requireSysadmin.js
//
// Role gate for the directory's setup actions (download, install, index
// build, terminology load, sync, NLM fetch).
//
// Two role stores exist in this app. Account creation writes the `roles`
// array on the user document, and the client reads that array.
// alanning:roles@4 keeps its own assignment collection, which
// Roles.userIsInRoleAsync reads. An account can hold a role in either, so the
// gate accepts either.

import { Meteor } from 'meteor/meteor';
import { Roles } from 'meteor/alanning:roles';
import { get } from 'lodash';

import { hasRole } from '../lib/roleCheck.mjs';

const log = (Meteor.Logger ? Meteor.Logger.for('provider-directory') : console);

export const SETUP_ROLE = 'sysadmin';

export async function userIsSysadmin(userId) {
  if (!userId) {
    return false;
  }
  const user = await Meteor.users.findOneAsync({ _id: userId }, { fields: { roles: 1 } });
  if (hasRole(get(user, 'roles'), SETUP_ROLE)) {
    return true;
  }
  try {
    return Boolean(await Roles.userIsInRoleAsync(userId, [SETUP_ROLE]));
  } catch (error) {
    log.warn('role lookup through alanning:roles failed; treating as not sysadmin', { error: error.message });
    return false;
  }
}

export async function requireSysadmin(context) {
  const userId = get(context, 'userId');
  if (await userIsSysadmin(userId)) {
    return;
  }
  log.warn('setup action refused: caller is not a sysadmin', { userId: userId });
  throw new Meteor.Error('not-authorized', 'This action requires the sysadmin role.');
}
