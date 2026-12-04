// tests/unit/server/lib/patientAuthorizationRules.test.mjs
//
// Who may authorize a SMART app for a patient.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { mayActForAnyPatient, mayAuthorizePatient } = require('../../../../server/lib/patientAuthorizationRules.js');

test('clinicians and administrators may act for any patient', function() {
  for (const role of ['healthcare practitioner', 'healthcare provider', 'admin', 'sysadmin']) {
    assert.equal(mayActForAnyPatient([role]), true, role);
    assert.deepEqual(mayAuthorizePatient({ user: { roles: ['user', role] }, boundPatientId: 'pat-9' }), { allowed: true, via: 'role' });
  }
  assert.equal(mayActForAnyPatient([{ _id: 'sysadmin' }]), true);
  assert.equal(mayAuthorizePatient({ user: { roles: ['user'] }, boundPatientId: 'pat-9', hasAdministrativeRole: true }).allowed, true);
});

test('other roles may not act for any patient', function() {
  for (const roles of [['user'], ['patient'], [], undefined, 'admin', ['Admin'], ['practitioner']]) {
    assert.equal(mayActForAnyPatient(roles), false, JSON.stringify(roles));
    assert.equal(mayAuthorizePatient({ user: { roles: roles }, boundPatientId: 'pat-9' }).allowed, false);
  }
});

test('a patient account may authorize its own record only', function() {
  const user = { roles: ['patient'], patientId: 'pat-1' };
  assert.deepEqual(mayAuthorizePatient({ user: user, boundPatientId: 'pat-1' }), { allowed: true, via: 'own-record' });
  assert.equal(mayAuthorizePatient({ user: user, boundPatientId: 'pat-2' }).allowed, false);
  assert.equal(mayAuthorizePatient({ user: user, boundPatientId: 'pat-11' }).allowed, false);
});

test('a guardian may authorize a ward', function() {
  const user = { roles: ['user'], patientId: 'pat-1', guardianshipIds: ['pat-5', 'pat-6'] };
  assert.deepEqual(mayAuthorizePatient({ user: user, boundPatientId: 'pat-6' }), { allowed: true, via: 'guardian' });
  assert.equal(mayAuthorizePatient({ user: user, boundPatientId: 'pat-7' }).allowed, false);
  assert.equal(mayAuthorizePatient({ user: { roles: [], guardianshipIds: 'pat-6' }, boundPatientId: 'pat-6' }).allowed, false);
});

test('an account with no link to a patient is refused', function() {
  assert.equal(mayAuthorizePatient({ user: { roles: ['user'] }, boundPatientId: 'pat-1' }).allowed, false);
  assert.equal(mayAuthorizePatient({ user: { roles: ['user'], patientId: '' }, boundPatientId: '' }).allowed, false);
  assert.equal(mayAuthorizePatient({ user: { roles: ['user'], patientId: undefined }, boundPatientId: undefined }).allowed, false);
});

test('missing or wrongly typed input is refused', function() {
  assert.equal(mayAuthorizePatient({ user: null, boundPatientId: 'pat-1' }).allowed, false);
  assert.equal(mayAuthorizePatient({ user: { roles: ['admin'] }, boundPatientId: { $ne: null } }).allowed, false);
  assert.equal(mayAuthorizePatient({ user: { roles: ['patient'], patientId: { $ne: null } }, boundPatientId: 'pat-1' }).allowed, false);
  assert.equal(mayAuthorizePatient(undefined).allowed, false);
});
