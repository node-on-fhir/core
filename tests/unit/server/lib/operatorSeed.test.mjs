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
