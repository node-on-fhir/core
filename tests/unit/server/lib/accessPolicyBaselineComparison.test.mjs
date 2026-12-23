// tests/unit/server/lib/accessPolicyBaselineComparison.test.mjs
//
// What the default access-policy pack changes, relative to the access list
// in force before it (fixtures/accessPolicyBaseline.json, captured from an
// unchanged server). Every role x resource type x label x action is asked of
// both; any difference not listed in EXPECTED fails. To change access on
// purpose, change server/lib/accessPolicyTable.js, regenerate, and edit
// EXPECTED in the same commit so the change is reviewed.
//
//   node --experimental-detect-module --test tests/unit/server/lib/accessPolicyBaselineComparison.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { AccessControl, AccessControlError } from '../../../../server/lib/CaslAccessControl.js';

const require = createRequire(import.meta.url);
const { resolvePacks } = require('../../../../server/lib/accessPolicyPacks.js');
const baseline = JSON.parse(readFileSync(new URL('./fixtures/accessPolicyBaseline.json', import.meta.url), 'utf8'));
const defaultConsents = JSON.parse(readFileSync(new URL('../../../../server/lib/defaultAccessPolicyConsents.json', import.meta.url), 'utf8'));

const LABELS = ['unrestricted', 'low', 'moderate', 'normal', 'restricted', 'very restricted', undefined];
const ACTIONS = ['access', 'correct'];

const before = new AccessControl(Object.keys(baseline.roles).flatMap(function(role) {
  return Object.keys(baseline.roles[role]).map(function(resource) {
    return { role: role, resource: resource, action: baseline.roles[role][resource], attributes: ['*'] };
  });
}));
const resolved = resolvePacks({ core: { name: 'default', consents: defaultConsents }, packagePacks: [], settingsPacks: [] });
const after = new AccessControl(resolved.grants);

function ask(acl, role, action, resource, label) {
  try {
    return acl.can(role).execute(action).with({ securityLabel: label }).sync().on(resource).granted === true;
  } catch (error) {
    // Only the evaluator's unknown-role error is a "no"; anything else is a bug.
    if (error instanceof AccessControlError && /Role not found/.test(error.message)) {
      return false;
    }
    throw error;
  }
}

const roles = Array.from(new Set(Object.keys(baseline.roles).concat(resolved.summary.roles))).sort();
const resources = Array.from(new Set(roles.flatMap(function(role) { return Object.keys(baseline.roles[role] || {}); })
  .concat(resolved.grants.map(function(grant) { return grant.resource; })))).sort();

const differences = [];
roles.forEach(function(role) {
  resources.forEach(function(resource) {
    ACTIONS.forEach(function(action) {
      LABELS.forEach(function(label) {
        const was = ask(before, role, action, resource, label);
        const is = ask(after, role, action, resource, label);
        if (was !== is) {
          differences.push([role, action, resource, label === undefined ? '(unlabelled)' : label, was ? 'was allowed, now refused' : 'was refused, now allowed'].join(' | '));
        }
      });
    });
  });
});

// The agreed changes (spec, "Behaviour change, stated plainly").
const EXPECTED = [
  // ConsentAnonPatient: anonymous readers see Patient records labelled unrestricted.
  'citizen | access | Patient | unrestricted | was refused, now allowed',
  // ConsentClinicianPatient: a provider reads Patient records up to normal, not restricted.
  'healthcare provider | access | Patient | restricted | was allowed, now refused',
  // The hand-written consents grant "correct" in three places; nothing granted it before.
  'healthcare provider | correct | Organization | unrestricted | was refused, now allowed',
  'healthcare provider | correct | Organization | low | was refused, now allowed',
  'healthcare provider | correct | Organization | moderate | was refused, now allowed',
  'healthcare provider | correct | Organization | normal | was refused, now allowed',
  'healthcare provider | correct | Organization | restricted | was refused, now allowed',
  'healthcare provider | correct | Organization | (unlabelled) | was refused, now allowed',
  'healthcare provider | correct | Patient | unrestricted | was refused, now allowed',
  'healthcare provider | correct | Patient | low | was refused, now allowed',
  'healthcare provider | correct | Patient | moderate | was refused, now allowed',
  'healthcare provider | correct | Patient | normal | was refused, now allowed',
  'healthcare provider | correct | Patient | (unlabelled) | was refused, now allowed',
  // ConsentSystemPatient: the lowercase "system" role (backend-services tokens) held no grant.
  'system | access | Patient | unrestricted | was refused, now allowed',
  'system | access | Patient | low | was refused, now allowed',
  'system | access | Patient | moderate | was refused, now allowed',
  'system | access | Patient | normal | was refused, now allowed',
  'system | access | Patient | (unlabelled) | was refused, now allowed',
  'system | correct | Patient | unrestricted | was refused, now allowed',
  'system | correct | Patient | low | was refused, now allowed',
  'system | correct | Patient | moderate | was refused, now allowed',
  'system | correct | Patient | normal | was refused, now allowed',
  'system | correct | Patient | (unlabelled) | was refused, now allowed'
];

test('the default pack changes access only in the agreed ways', function() {
  assert.deepEqual(differences.slice().sort(), EXPECTED.slice().sort());
});

test('no directory resource becomes reachable at a higher label to any role, for any action', function() {
  const directory = ['Location', 'Organization', 'HealthcareService', 'Practitioner', 'PractitionerRole', 'Endpoint'];
  // The one agreed exception (already in EXPECTED): ConsentClinicianOrg grants a
  // provider correct on Organization.
  const permitted = function(parts) {
    return parts[0] === 'healthcare provider' && parts[1] === 'correct' && parts[2] === 'Organization';
  };
  const widened = differences.filter(function(line) {
    const parts = line.split(' | ');
    return directory.includes(parts[2]) && parts[4] === 'was refused, now allowed' && !permitted(parts);
  });
  assert.deepEqual(widened, []);
});
