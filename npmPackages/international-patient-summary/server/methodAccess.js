// npmPackages/international-patient-summary/server/methodAccess.js
//
// The host's method-access helper (server/rpc/methodAccess.js, registered as
// Meteor.MethodAccess). Read at call time, never at module load: workflow
// packages load before the host registers it. A server without it refuses the
// call rather than carrying on unchecked.

import { Meteor } from 'meteor/meteor';

export function methodAccess() {
  const access = Meteor.MethodAccess;
  if (!access) {
    throw new Meteor.Error('not-authorized', 'Access control is not available on this server.');
  }
  return access;
}

// The bare patient id from an id or a "Patient/<id>" reference.
export function barePatientId(value) {
  return typeof value === 'string' ? value.replace(/^urn:uuid:/, '').replace(/^Patient\//, '') : value;
}
