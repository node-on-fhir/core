// tests/unit/server/lib/grantConfidentialityCeiling.test.mjs
//
//   node --experimental-detect-module --test tests/unit/server/lib/grantConfidentialityCeiling.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { AccessControl } from '../../../../server/lib/CaslAccessControl.js';

function can(acl, role, resource, label, action) {
  return acl.can(role).execute(action || 'access').with({ securityLabel: label }).sync().on(resource).granted;
}

test('a grant with a ceiling admits records up to it and no higher', function() {
  const acl = new AccessControl([
    { role: 'healthcare provider', resource: 'Patient', action: ['access'], attributes: ['*'], maxConfidentiality: 'N' }
  ]);
  assert.equal(can(acl, 'healthcare provider', 'Patient', 'unrestricted'), true);
  assert.equal(can(acl, 'healthcare provider', 'Patient', 'normal'), true);
  assert.equal(can(acl, 'healthcare provider', 'Patient', 'restricted'), false, 'within the role clearance (R) but above the grant ceiling (N)');
  assert.equal(can(acl, 'healthcare provider', 'Patient', undefined), true, 'an unlabelled record ranks as normal');
});

test('the role clearance still applies when the grant ceiling is higher', function() {
  const acl = new AccessControl([
    { role: 'citizen', resource: 'Location', action: ['access'], attributes: ['*'], maxConfidentiality: 'V' }
  ]);
  assert.equal(can(acl, 'citizen', 'Location', 'unrestricted'), true);
  assert.equal(can(acl, 'citizen', 'Location', 'normal'), false, 'citizen clearance is unrestricted only');
  assert.equal(can(acl, 'citizen', 'Location', 'restricted'), false);
  assert.equal(can(acl, 'citizen', 'Location', undefined), false, 'an unlabelled Location is hidden from a citizen');
});

test('a grant with no ceiling behaves as before', function() {
  const acl = new AccessControl([
    { role: 'healthcare provider', resource: 'Organization', action: ['access'], attributes: ['*'] }
  ]);
  assert.equal(can(acl, 'healthcare provider', 'Organization', 'restricted'), true);
  assert.equal(can(acl, 'healthcare provider', 'Organization', 'very restricted'), false, 'role clearance is restricted');
});

test('the ceiling belongs to the resource and action it was granted for', function() {
  const acl = new AccessControl([
    { role: 'healthcare provider', resource: 'Patient', action: ['access'], attributes: ['*'], maxConfidentiality: 'N' },
    { role: 'healthcare provider', resource: 'Location', action: ['access'], attributes: ['*'], maxConfidentiality: 'R' }
  ]);
  assert.equal(can(acl, 'healthcare provider', 'Location', 'restricted'), true);
  assert.equal(can(acl, 'healthcare provider', 'Patient', 'restricted'), false);
});

test('two grants for the same role, resource and action: the higher ceiling governs; one without a ceiling lifts it', function() {
  const both = new AccessControl([
    { role: 'patient', resource: 'Location', action: ['access'], attributes: ['*'], maxConfidentiality: 'U' },
    { role: 'patient', resource: 'Location', action: ['access'], attributes: ['*'], maxConfidentiality: 'N' }
  ]);
  assert.equal(can(both, 'patient', 'Location', 'normal'), true);
  const lifted = new AccessControl([
    { role: 'healthcare provider', resource: 'Patient', action: ['access'], attributes: ['*'], maxConfidentiality: 'U' },
    { role: 'healthcare provider', resource: 'Patient', action: ['access'], attributes: ['*'] }
  ]);
  assert.equal(can(lifted, 'healthcare provider', 'Patient', 'restricted'), true);
});

test('a ceiling on one action does not limit another', function() {
  const acl = new AccessControl([
    { role: 'healthcare provider', resource: 'Patient', action: ['access'], attributes: ['*'], maxConfidentiality: 'R' },
    { role: 'healthcare provider', resource: 'Patient', action: ['correct'], attributes: ['*'], maxConfidentiality: 'N' }
  ]);
  assert.equal(can(acl, 'healthcare provider', 'Patient', 'restricted', 'access'), true);
  assert.equal(can(acl, 'healthcare provider', 'Patient', 'restricted', 'correct'), false);
});

test('an unrecognised ceiling admits nothing', function() {
  const acl = new AccessControl([
    { role: 'patient', resource: 'Patient', action: ['access'], attributes: ['*'], maxConfidentiality: 'TOPSECRET' }
  ]);
  assert.equal(can(acl, 'patient', 'Patient', 'unrestricted'), false);
});
