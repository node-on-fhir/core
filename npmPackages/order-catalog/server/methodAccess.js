// npmPackages/order-catalog/server/methodAccess.js
//
// The host's caller-binding and audit helper (Meteor.MethodAccess,
// server/rpc/methodAccess.js). A server without it refuses the call rather
// than carrying on unchecked.
import { Meteor } from 'meteor/meteor';

export function methodAccess() {
  const access = Meteor.MethodAccess;
  if (!access) {
    throw new Meteor.Error('not-authorized', 'Access control is not available on this server.');
  }
  return access;
}
