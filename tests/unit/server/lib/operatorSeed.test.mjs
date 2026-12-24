// tests/unit/server/lib/operatorSeed.test.mjs
//
// node --test tests/unit/server/lib/operatorSeed.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { readOperatorSeed } = require('../../../../server/lib/operatorSeed.js');

function settingsWith(operator) {
  return { private: { accounts: { operator: operator } } };
}

const GOOD_PASSWORD = 'a-long-enough-test-value';

test('nothing declared is not configured', function() {
  assert.deepEqual(readOperatorSeed({}), { configured: false });
  assert.deepEqual(readOperatorSeed(undefined), { configured: false });
  assert.deepEqual(readOperatorSeed({ private: { accounts: {} } }), { configured: false });
});

test('a valid declaration defaults to sysadmin', function() {
  const seed = readOperatorSeed(settingsWith({ username: 'ops-user', password: GOOD_PASSWORD, email: 'ops@example.org' }));
  assert.equal(seed.valid, true);
  assert.equal(seed.username, 'ops-user');
  assert.equal(seed.email, 'ops@example.org');
  assert.deepEqual(seed.roles, ['sysadmin']);
});

test('roles are limited to admin and sysadmin, and de-duplicated', function() {
  assert.deepEqual(
    readOperatorSeed(settingsWith({ username: 'ops-user', password: GOOD_PASSWORD, email: 'ops@example.org', roles: ['admin', 'admin'] })).roles,
    ['admin']
  );
  assert.equal(readOperatorSeed(settingsWith({ username: 'ops-user', password: GOOD_PASSWORD, email: 'ops@example.org', roles: ['user'] })).valid, false);
  assert.equal(readOperatorSeed(settingsWith({ username: 'ops-user', password: GOOD_PASSWORD, email: 'ops@example.org', roles: [] })).valid, false);
});

test('short or missing passwords are refused', function() {
  assert.equal(readOperatorSeed(settingsWith({ username: 'ops-user', password: 'short' })).valid, false);
  assert.equal(readOperatorSeed(settingsWith({ username: 'ops-user' })).valid, false);
  assert.equal(readOperatorSeed(settingsWith({ username: 'ops-user', password: 12345678901234567890 })).valid, false);
});

test('a password containing the username is refused', function() {
  assert.equal(readOperatorSeed(settingsWith({ username: 'ops-user', password: 'OPS-USER-0123456789' })).valid, false);
});

test('short usernames and malformed declarations are refused', function() {
  assert.equal(readOperatorSeed(settingsWith({ username: 'ab', password: GOOD_PASSWORD, email: 'ops@example.org' })).valid, false);
  assert.equal(readOperatorSeed(settingsWith('operator')).valid, false);
  assert.equal(readOperatorSeed(settingsWith([])).valid, false);
});

test('email is required, well formed, and lower-cased', function() {
  assert.equal(readOperatorSeed(settingsWith({ username: 'ops-user', password: 'a-long-enough-test-value' })).valid, false);
  assert.equal(readOperatorSeed(settingsWith({ username: 'ops-user', password: GOOD_PASSWORD, email: 'Ops@Example.org' })).email, 'ops@example.org');
  assert.equal(readOperatorSeed(settingsWith({ username: 'ops-user', password: GOOD_PASSWORD, email: 'not-an-address' })).valid, false);
});

test('a refusal never echoes the password', function() {
  const refused = readOperatorSeed(settingsWith({ username: 'ops-user', password: 'ops-user-secret-value-123' }));
  assert.equal(refused.valid, false);
  assert.equal(JSON.stringify(refused).includes('secret-value'), false);
});

// ---------------------------------------------------------------------------
// Clinician declaration (private.accounts.clinician)

const { readClinicianSeed } = require('../../../../server/lib/operatorSeed.js');

function clinicianSettings(clinician, operator) {
  const accounts = { clinician: clinician };
  if (operator !== undefined) {
    accounts.operator = operator;
  }
  return { private: { accounts: accounts } };
}

const GOOD_CLINICIAN = { username: 'demo-clinician', password: GOOD_PASSWORD, email: 'Clinician@Example.org' };

test('clinician: nothing declared is not configured', function() {
  assert.deepEqual(readClinicianSeed({}), { configured: false });
  assert.deepEqual(readClinicianSeed(settingsWith({ username: 'ops-user', password: GOOD_PASSWORD, email: 'ops@example.org' })), { configured: false });
});

test('clinician: a valid declaration defaults to healthcare practitioner', function() {
  const seed = readClinicianSeed(clinicianSettings(GOOD_CLINICIAN));
  assert.equal(seed.valid, true);
  assert.equal(seed.username, 'demo-clinician');
  assert.equal(seed.email, 'clinician@example.org');
  assert.deepEqual(seed.roles, ['healthcare practitioner']);
});

test('clinician: roles are limited to clinician roles', function() {
  assert.deepEqual(
    readClinicianSeed(clinicianSettings(Object.assign({}, GOOD_CLINICIAN, { roles: ['healthcare provider', 'healthcare provider'] }))).roles,
    ['healthcare provider']
  );
  ['sysadmin', 'admin', 'patient', 'user'].forEach(function(role) {
    const seed = readClinicianSeed(clinicianSettings(Object.assign({}, GOOD_CLINICIAN, { roles: ['healthcare practitioner', role] })));
    assert.equal(seed.valid, false, role + ' must be refused');
    assert.match(seed.reason, /private\.accounts\.clinician\.roles/);
  });
  assert.equal(readClinicianSeed(clinicianSettings(Object.assign({}, GOOD_CLINICIAN, { roles: [] }))).valid, false);
});

test('clinician: the operator password and email rules apply', function() {
  assert.equal(readClinicianSeed(clinicianSettings(Object.assign({}, GOOD_CLINICIAN, { password: 'short' }))).valid, false);
  assert.equal(readClinicianSeed(clinicianSettings(Object.assign({}, GOOD_CLINICIAN, { password: 'demo-clinician-0123456789' }))).valid, false);
  assert.equal(readClinicianSeed(clinicianSettings({ username: 'demo-clinician', password: GOOD_PASSWORD })).valid, false);
  assert.equal(readClinicianSeed(clinicianSettings('clinician')).valid, false);
});

test('clinician: may not share a username or email with the operator', function() {
  const operator = { username: 'ops-user', password: GOOD_PASSWORD, email: 'ops@example.org' };
  assert.equal(readClinicianSeed(clinicianSettings(GOOD_CLINICIAN, operator)).valid, true);
  assert.equal(readClinicianSeed(clinicianSettings(Object.assign({}, GOOD_CLINICIAN, { username: 'ops-user' }), operator)).valid, false);
  assert.equal(readClinicianSeed(clinicianSettings(Object.assign({}, GOOD_CLINICIAN, { email: 'OPS@example.org' }), operator)).valid, false);
});

test('clinician: the operator reader is unaffected by a clinician declaration', function() {
  assert.deepEqual(readOperatorSeed(clinicianSettings(GOOD_CLINICIAN)), { configured: false });
});

test('clinician: the role list matches the authorizer\'s clinician roles', function() {
  const { CLINICIAN_ROLES } = require('../../../../server/lib/operatorSeed.js');
  const patientLinkRules = require('../../../../server/lib/patientLinkRules.js');
  CLINICIAN_ROLES.forEach(function(role) {
    assert.equal(patientLinkRules.isClinician([role]), true, role);
    assert.equal(patientLinkRules.isAdministrator([role]), false, role);
  });
});
