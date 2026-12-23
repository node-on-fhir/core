// tests/unit/server/lib/defaultAccessPolicy.test.mjs
//
//   node --test tests/unit/server/lib/defaultAccessPolicy.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const table = require('../../../../server/lib/accessPolicyTable.js');
const { consentToGrant } = require('../../../../server/lib/consentGrants.js');
const checkedIn = JSON.parse(readFileSync(new URL('../../../../server/lib/defaultAccessPolicyConsents.json', import.meta.url), 'utf8'));
const baseline = JSON.parse(readFileSync(new URL('./fixtures/accessPolicyBaseline.json', import.meta.url), 'utf8'));

const grants = checkedIn.map(function(consent) {
  const result = consentToGrant(consent);
  assert.equal(result.ok, true, consent.id + ': ' + result.problem);
  return result.grant;
});
function grantFor(role, resource) {
  return grants.find(function(grant) { return grant.role === role && grant.resource === resource; });
}

test('the checked-in file is exactly what the table generates', function() {
  assert.deepEqual(checkedIn, table.buildDefaultConsents(), 'run: node scripts/generate-default-access-policy.cjs');
});

test('every consent converts, and ids are unique', function() {
  const ids = checkedIn.map(function(consent) { return consent.id; });
  assert.equal(new Set(ids).size, ids.length);
});

test('one grant per role and resource type', function() {
  const pairs = grants.map(function(grant) { return grant.role + '|' + grant.resource; });
  assert.equal(new Set(pairs).size, pairs.length);
});

test('breadth: every role and resource type in force today is in the pack', function() {
  const missing = [];
  Object.keys(baseline.roles).forEach(function(role) {
    Object.keys(baseline.roles[role]).forEach(function(resource) {
      if (!grantFor(role, resource)) { missing.push(role + ' -> ' + resource); }
    });
  });
  assert.deepEqual(missing, []);
});

test('breadth: the pack adds only the pairs agreed in the spec', function() {
  const added = grants.filter(function(grant) {
    return !(baseline.roles[grant.role] && baseline.roles[grant.role][grant.resource]);
  }).map(function(grant) { return grant.role + ' -> ' + grant.resource; }).sort();
  assert.deepEqual(added, ['citizen -> Patient', 'system -> Patient']);
});

test('depth: ceilings follow the role clearance, with the consents\' tighter values', function() {
  assert.equal(grantFor('citizen', 'Location').maxConfidentiality, 'U');
  assert.equal(grantFor('citizen', 'Organization').maxConfidentiality, 'U');
  assert.equal(grantFor('citizen', 'Patient').maxConfidentiality, 'U');
  assert.equal(grantFor('patient', 'Observation').maxConfidentiality, 'N');
  assert.equal(grantFor('healthcare practitioner', 'Location').maxConfidentiality, 'R');
  assert.equal(grantFor('healthcare provider', 'Organization').maxConfidentiality, 'R');
  assert.equal(grantFor('healthcare provider', 'Patient').maxConfidentiality, 'N', 'ConsentClinicianPatient');
  assert.equal(grantFor('SYSTEM', 'Patient').maxConfidentiality, 'V');
  assert.equal(grantFor('system', 'Patient').maxConfidentiality, 'N', 'ConsentSystemPatient');
});

test('no ceiling in the pack is above the role\'s clearance today', function() {
  const rank = { U: 0, L: 1, M: 2, N: 3, R: 4, V: 5 };
  const clearance = { citizen: 0, patient: 3, 'healthcare practitioner': 4, 'healthcare provider': 4, SYSTEM: 5, system: 5 };
  grants.forEach(function(grant) {
    assert.ok(rank[grant.maxConfidentiality] <= clearance[grant.role], grant.id);
  });
});

test('depth: correct is granted only where a hand-written consent granted it', function() {
  const withCorrect = grants.filter(function(grant) { return grant.action.includes('correct'); })
    .map(function(grant) { return grant.role + ' -> ' + grant.resource; }).sort();
  assert.deepEqual(withCorrect, ['healthcare provider -> Organization', 'healthcare provider -> Patient', 'system -> Patient']);
});

test('the seven readable hand-written consents keep their ids', function() {
  for (const id of ['ConsentAnonOrg', 'ConsentAnonPatient', 'ConsentAnonPractitioner', 'ConsentClinicianOrg',
    'ConsentClinicianPatient', 'ConsentPatientOwner', 'ConsentSystemPatient']) {
    assert.ok(checkedIn.some(function(consent) { return consent.id === id; }), id);
  }
});

test('the runtime-conditional roles are not in the checked-in pack', function() {
  assert.equal(grants.some(function(grant) { return grant.role === 'noauth' || grant.role === 'user'; }), false);
});

test('conditional consents appear only when their condition holds', function() {
  assert.deepEqual(table.conditionalConsents({ noAuth: false, devAutoLogin: false }), []);
  const noAuth = table.conditionalConsents({ noAuth: true, devAutoLogin: false }).map(function(consent) { return consentToGrant(consent).grant; });
  assert.equal(noAuth.length, 30);
  assert.ok(noAuth.every(function(grant) { return grant.role === 'noauth' && grant.maxConfidentiality === 'V'; }));
  const dev = table.conditionalConsents({ noAuth: false, devAutoLogin: true }).map(function(consent) { return consentToGrant(consent).grant; });
  assert.equal(dev.length, 12);
  assert.ok(dev.every(function(grant) { return grant.role === 'user' && grant.maxConfidentiality === 'N'; }));
});
