// server/rpc/caslAuthorizer.js
// Default authorizer for ServerMethods `allow` declarations.
//
// FhirAuth's CASL AccessControl instance is Consent-derived resource×action
// grants (Patient/access etc.) — it does not carry method-level role labels.
// A method's `allow` is therefore decided against the account's own roles
// array (roles live on the user document) plus the role an HTTP credential
// resolved to. The decision itself is server/lib/methodAccessRules.js:
//
//   allow: 'public' | 'authenticated' | 'clinician' | 'admin' | { roles: [...] }
//
// A method that declares nothing gets settings.private.rpc.undeclaredAccess
// ('authenticated' unless set to 'clinician', 'admin' or 'deny').
// CaslAccessControl itself is NOT modified.

import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';
import ServerMethods from '/imports/lib/ServerMethods.js';
import methodAccessRules from '/server/lib/methodAccessRules.js';
import complianceMode from '/server/lib/complianceMode.js';

async function roleAuthorizer(context, allow, methodName) {
  const wanted = methodAccessRules.normalizeAllow(allow);
  let roles = [];
  // Roles are only read when the decision depends on them.
  if (context.userId && (wanted.kind === 'clinician' || wanted.kind === 'admin' || wanted.kind === 'roles' || wanted.kind === 'undeclared')) {
    const user = await Meteor.users.findOneAsync({ _id: context.userId }, { fields: { roles: 1 } });
    roles = get(user, 'roles', []);
  }
  return methodAccessRules.decide({
    allow: allow,
    userId: context.userId,
    roles: roles,
    contextRole: context.role,
    undeclaredSetting: complianceMode.effectiveUndeclaredAccess(Meteor.settings),
    methodName: methodName
  });
}

ServerMethods.setAuthorizer(roleAuthorizer);

export { roleAuthorizer };
