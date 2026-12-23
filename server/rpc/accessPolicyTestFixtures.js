// server/rpc/accessPolicyTestFixtures.js
//
// Dev/test-only fixture for the access-policy tests. Registered ONLY outside
// production, like server/rpc/rpcTestFixtures.js. It reports what the live
// access list grants (roles, resource types, actions) and evaluates one
// question against it. It changes nothing.

import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';
import ServerMethods from '/imports/lib/ServerMethods.js';
import { acl } from '/server/lib/FhirAuth.js';
import { clearanceForRole } from '/server/lib/PermissionModel.js';

if (Meteor.isDevelopment || process.env.TEST_RUN) {
  ServerMethods.define('rpcTest.accessPolicy', {
    description: 'Report or query the live FHIR access list (dev/test fixture).',
    requireAuth: true,
    schemaObject: {
      type: 'object',
      properties: {
        action: { type: 'string' },
        role: { type: 'string' },
        resource: { type: 'string' },
        label: { type: 'string' },
        actionName: { type: 'string' }
      },
      required: ['action']
    }
  }, async function(params) {
    const action = get(params, 'action', '');

    if (action === 'snapshot') {
      const roles = {};
      acl.getGrants().forEach(function(rule) {
        (rule.data || []).forEach(function(data) {
          (rule.activity || []).forEach(function(activity) {
            (activity.actor || []).forEach(function(actor) {
              roles[actor.role] = roles[actor.role] || {};
              const existing = roles[actor.role][data.resourceType] || [];
              (activity.action || []).forEach(function(name) {
                if (!existing.includes(name)) { existing.push(name); }
              });
              roles[actor.role][data.resourceType] = existing.sort();
            });
          });
        });
      });
      const clearance = {};
      Object.keys(roles).forEach(function(role) { clearance[role] = clearanceForRole(role); });
      return { roles: roles, clearance: clearance };
    }

    if (action === 'check') {
      try {
        const result = acl.can(get(params, 'role', '')).execute(get(params, 'actionName', 'access'))
          .with({ securityLabel: get(params, 'label') }).sync().on(get(params, 'resource', ''));
        return { granted: get(result, 'granted') === true };
      } catch (error) {
        return { granted: false, error: get(error, 'message', String(error)) };
      }
    }

    throw new Meteor.Error('validation-failed', 'unknown action: ' + action);
  });
}
