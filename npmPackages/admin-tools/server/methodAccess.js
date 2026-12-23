// npmPackages/admin-tools/server/methodAccess.js
//
// Reaches the host's method-access helper (server/rpc/methodAccess.js,
// registered as Meteor.MethodAccess) without importing a host path.
// When the helper is missing the call is refused, never carried on unchecked.

import { Meteor } from 'meteor/meteor';

export function methodAccess() {
  const access = Meteor.MethodAccess;
  if (!access) {
    throw new Meteor.Error('not-authorized', 'Access control is not available on this server.');
  }
  return access;
}

export default methodAccess;
