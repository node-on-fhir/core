// npmPackages/provider-directory/tests/roleCheck.test.mjs
// Run from the repo root: node --test npmPackages/provider-directory/tests/roleCheck.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { hasRole } from '../lib/roleCheck.mjs';

test('hasRole finds a role in a plain string array', function() {
  assert.equal(hasRole(['clinician', 'sysadmin'], 'sysadmin'), true);
  assert.equal(hasRole(['clinician'], 'sysadmin'), false);
});

test('hasRole reads the object form older role data used', function() {
  assert.equal(hasRole([{ _id: 'sysadmin', scope: null, assigned: true }], 'sysadmin'), true);
  assert.equal(hasRole([{ _id: 'clinician' }], 'sysadmin'), false);
});

test('hasRole is false for anything that is not an array', function() {
  assert.equal(hasRole(undefined, 'sysadmin'), false);
  assert.equal(hasRole(null, 'sysadmin'), false);
  assert.equal(hasRole('sysadmin', 'sysadmin'), false);
  assert.equal(hasRole({ sysadmin: true }, 'sysadmin'), false);
});

test('hasRole does not match partial names', function() {
  assert.equal(hasRole(['sysadmin-readonly'], 'sysadmin'), false);
});
