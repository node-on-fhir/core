// server/rpc/accessPolicyTestFixtures.js
//
// Dev/test-only fixture for the access-policy tests. Registered ONLY outside
// production, like server/rpc/rpcTestFixtures.js. It reports what the live
// access list grants (roles, resource types, actions) and evaluates one
// question against it. The pack actions (applySettingsPacks,
// registerTestPackagePack, restorePacks) change the live list in memory only,
// and every rebuild they cause is announced in the log like any other change
// to what is in force (a registration after startup is announced by
// server/AccessPolicy.js itself).

import { Meteor } from 'meteor/meteor';
import { testFixturesEnabled } from '/server/rpc/testFixtureGate.js';
import { get, set } from 'lodash';
import ServerMethods from '/imports/lib/ServerMethods.js';
import { acl, initializeAccessControl } from '/server/lib/FhirAuth.js';
import { forgetPackagePacks } from '/server/AccessPolicy.js';
import { clearanceForRole } from '/server/lib/PermissionModel.js';

let savedSettingsPacks;
let settingsPacksSwitched = false;

if (testFixturesEnabled()) {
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
        actionName: { type: 'string' },
        packs: { type: 'array' },
        pack: { type: 'object' }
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

    // Put packs into settings.private.accessPolicy.packs for this process and
    // rebuild the access list. In memory only.
    if (action === 'applySettingsPacks') {
      if (!settingsPacksSwitched) {
        savedSettingsPacks = get(Meteor, 'settings.private.accessPolicy.packs');
        settingsPacksSwitched = true;
      }
      set(Meteor, 'settings.private.accessPolicy.packs', get(params, 'packs', []));
      initializeAccessControl({ announce: true });
      return { applied: true };
    }

    // Register a package pack. Its name must carry the access-test- prefix so
    // restorePacks can remove it. A pack that fails validation is passed
    // through as given: it is stored and registered is false.
    if (action === 'registerTestPackagePack') {
      const pack = get(params, 'pack', {});
      if (String(get(pack, 'name', '')).indexOf('access-test-') !== 0) {
        throw new Meteor.Error('validation-failed', 'a test package pack needs an access-test- name');
      }
      const registered = Meteor.AccessPolicy.registerPack(pack);
      initializeAccessControl();
      return { registered: registered };
    }

    if (action === 'restorePacks') {
      if (settingsPacksSwitched) {
        set(Meteor, 'settings.private.accessPolicy.packs', savedSettingsPacks);
        settingsPacksSwitched = false;
      }
      forgetPackagePacks('access-test-');
      initializeAccessControl({ announce: true });
      return { restored: true };
    }

    throw new Meteor.Error('validation-failed', 'unknown action: ' + action);
  });
}
