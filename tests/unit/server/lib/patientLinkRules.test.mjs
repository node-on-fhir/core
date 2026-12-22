// tests/unit/server/lib/patientLinkRules.test.mjs
//
// Who may change which patient record an account is tied to (security sweep
// 2026-12-22, C-2 / H-2 / H-8).

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rules = require('../../../../server/lib/patientLinkRules.js');

const PATIENT = ['user', 'patient'];

test('roles: administrators and clinicians, in every spelling the app uses', function() {
  for (const role of ['admin', 'sysadmin']) {
    assert.equal(rules.isAdministrator([role]), true, role);
    assert.equal(rules.isClinicianOrAdministrator([role]), true, role);
  }
  for (const role of ['healthcare practitioner', 'healthcare-practitioner', 'practitioner', 'healthcare provider', 'healthcare-provider']) {
    assert.equal(rules.isClinician([role]), true, role);
    assert.equal(rules.isClinicianOrAdministrator(['user', role]), true, role);
  }
  assert.equal(rules.isClinicianOrAdministrator([{ _id: 'sysadmin' }]), true);
  for (const roles of [PATIENT, ['user'], [], undefined, null, 'admin', ['Admin'], [{ role: 'admin' }]]) {
    assert.equal(rules.isClinicianOrAdministrator(roles), false, JSON.stringify(roles));
  }
});

test('an account links itself only to a record created for it that nobody else holds', function() {
  const mine = { roles: PATIENT, createdForCaller: true, linkedToAnotherAccount: false };
  assert.deepEqual(rules.mayLinkAccountToPatient(mine), { allowed: true, via: 'own-record' });
  assert.equal(rules.mayLinkAccountToPatient(Object.assign({}, mine, { createdForCaller: false })).allowed, false);
  assert.equal(rules.mayLinkAccountToPatient(Object.assign({}, mine, { linkedToAnotherAccount: true })).allowed, false);
});

test('missing or non-boolean answers count against the caller', function() {
  assert.equal(rules.mayLinkAccountToPatient({ roles: PATIENT }).allowed, false);
  assert.equal(rules.mayLinkAccountToPatient({ roles: PATIENT, createdForCaller: 'yes', linkedToAnotherAccount: false }).allowed, false);
  assert.equal(rules.mayLinkAccountToPatient({ roles: PATIENT, createdForCaller: true }).allowed, false, 'unknown whether another account holds it');
  assert.equal(rules.mayLinkAccountToPatient({ roles: PATIENT, createdForCaller: true, linkedToAnotherAccount: null }).allowed, false);
  assert.equal(rules.mayLinkAccountToPatient(null).allowed, false);
  assert.equal(rules.mayLinkAccountToPatient(undefined).allowed, false);
});

test('administrators and clinicians may link to any record; localFamilyMode lifts the rule', function() {
  assert.deepEqual(rules.mayLinkAccountToPatient({ roles: ['admin'], createdForCaller: false, linkedToAnotherAccount: true }), { allowed: true, via: 'role' });
  assert.deepEqual(rules.mayLinkAccountToPatient({ roles: ['healthcare practitioner'] }), { allowed: true, via: 'role' });
  assert.deepEqual(rules.mayLinkAccountToPatient({ roles: PATIENT, localFamilyMode: true }), { allowed: true, via: 'localFamilyMode' });
  assert.equal(rules.mayLinkAccountToPatient({ roles: PATIENT, localFamilyMode: 'true' }).allowed, false, 'only the boolean true counts');
});

test('two records are linked only when the caller reaches both', function() {
  assert.deepEqual(rules.mayLinkPatientRecords({ roles: PATIENT, reachableA: true, reachableB: true }), { allowed: true, via: 'both-reachable' });
  assert.equal(rules.mayLinkPatientRecords({ roles: PATIENT, reachableA: true, reachableB: false }).allowed, false);
  assert.equal(rules.mayLinkPatientRecords({ roles: PATIENT, reachableA: false, reachableB: true }).allowed, false);
  assert.equal(rules.mayLinkPatientRecords({ roles: PATIENT, reachableA: true }).allowed, false);
  assert.equal(rules.mayLinkPatientRecords({ roles: PATIENT }).allowed, false);
  assert.equal(rules.mayLinkPatientRecords(null).allowed, false);
  assert.deepEqual(rules.mayLinkPatientRecords({ roles: ['healthcare provider'], reachableA: false, reachableB: false }), { allowed: true, via: 'role' });
  assert.deepEqual(rules.mayLinkPatientRecords({ roles: PATIENT, localFamilyMode: true }), { allowed: true, via: 'localFamilyMode' });
});

test('the patient roster is searchable by clinicians and administrators, or in localFamilyMode', function() {
  assert.equal(rules.maySearchPatientRoster({ roles: PATIENT }).allowed, false);
  assert.equal(rules.maySearchPatientRoster({ roles: [] }).allowed, false);
  assert.equal(rules.maySearchPatientRoster(undefined).allowed, false);
  assert.equal(rules.maySearchPatientRoster({ roles: ['sysadmin'] }).allowed, true);
  assert.equal(rules.maySearchPatientRoster({ roles: ['practitioner'] }).allowed, true);
  assert.equal(rules.maySearchPatientRoster({ roles: PATIENT, localFamilyMode: true }).allowed, true);
});

test('only a clinician or administrator account can be tied to a practitioner record', function() {
  assert.equal(rules.mayActAsPractitioner({ roles: PATIENT }).allowed, false);
  assert.equal(rules.mayActAsPractitioner({ roles: PATIENT, localFamilyMode: true }).allowed, false, 'localFamilyMode does not make a practitioner');
  assert.equal(rules.mayActAsPractitioner(null).allowed, false);
  assert.equal(rules.mayActAsPractitioner({ roles: ['healthcare practitioner'] }).allowed, true);
  assert.equal(rules.mayActAsPractitioner({ roles: ['admin'] }).allowed, true);
});
