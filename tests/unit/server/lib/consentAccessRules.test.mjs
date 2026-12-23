// tests/unit/server/lib/consentAccessRules.test.mjs
//
//   node --test tests/unit/server/lib/consentAccessRules.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rules = require('../../../../server/lib/consentAccessRules.js');

const patient = { userId: 'u1', isAdministrator: false, fullAccess: false, memberPatientIds: ['p1', 'p1-fhir'] };
const clinician = { userId: 'u2', isAdministrator: false, fullAccess: true, memberPatientIds: [] };
const admin = { userId: 'u3', isAdministrator: true, fullAccess: true, memberPatientIds: [] };
const mine = { resourceType: 'Consent', patient: { reference: 'Patient/p1' } };
const theirs = { resourceType: 'Consent', patient: { reference: 'Patient/p2' } };
const seeded = { resourceType: 'Consent', id: 'ConsentPatientOwner' };

test('the patient a consent names', function() {
  assert.equal(rules.consentPatientId(mine), 'p1');
  assert.equal(rules.consentPatientId({ patient: { reference: 'urn:uuid:p1' } }), 'p1');
  assert.equal(rules.consentPatientId({ patient: { reference: 'p1' } }), 'p1');
  assert.equal(rules.consentPatientId({ patient: { reference: 'Group/p1' } }), null);
  assert.equal(rules.consentPatientId({ patient: { reference: 'https://elsewhere.example/Patient/p1' } }), null);
  assert.equal(rules.consentPatientId({ patient: { reference: { $ne: null } } }), null);
  assert.equal(rules.consentPatientId({}), null);
});

test('a patient account writes only consents about its own patients', function() {
  assert.equal(rules.mayWriteConsent(mine, patient).allowed, true);
  assert.equal(rules.mayWriteConsent({ patient: { reference: 'Patient/p1-fhir' } }, patient).allowed, true);
  assert.equal(rules.mayWriteConsent(theirs, patient).allowed, false);
  assert.equal(rules.mayWriteConsent({ resourceType: 'Consent' }, patient).allowed, false, 'no patient named');
  assert.equal(rules.mayWriteConsent(mine, Object.assign({}, patient, { memberPatientIds: [] })).allowed, false);
});

test('signed out, or no record: refused', function() {
  assert.equal(rules.mayWriteConsent(mine, null).allowed, false);
  assert.equal(rules.mayWriteConsent(mine, { userId: '' }).allowed, false);
  assert.equal(rules.mayWriteConsent(null, admin).allowed, false);
  assert.equal(rules.mayWriteConsent([mine], admin).allowed, false);
});

test('clinicians write any patient consent; only administrators the seeded defaults', function() {
  assert.equal(rules.mayWriteConsent(theirs, clinician).allowed, true);
  assert.equal(rules.mayWriteConsent(seeded, clinician).allowed, false);
  assert.equal(rules.mayWriteConsent(seeded, patient).allowed, false);
  assert.equal(rules.mayWriteConsent(Object.assign({}, mine, { id: 'ConsentAnonOrg' }), patient).allowed, false, 'own patient, but a seeded id');
  assert.equal(rules.mayWriteConsent({ _id: 'ConsentSystemPatient' }, clinician).allowed, false);
  assert.equal(rules.mayWriteConsent(seeded, admin).allowed, true);
  assert.equal(rules.mayWriteConsent(theirs, admin).allowed, true);
});

test('an update is checked before and after', function() {
  assert.equal(rules.mayUpdateConsent(mine, { status: 'inactive' }, patient).allowed, true);
  assert.equal(rules.mayUpdateConsent(theirs, { status: 'inactive' }, patient).allowed, false, 'someone else\'s consent');
  assert.equal(rules.mayUpdateConsent(theirs, { patient: { reference: 'Patient/p1' } }, patient).allowed, false, 'cannot claim it');
  assert.equal(rules.mayUpdateConsent(mine, { patient: { reference: 'Patient/p2' } }, patient).allowed, false, 'cannot move it');
  assert.equal(rules.mayUpdateConsent(mine, { id: 'ConsentPatientOwner' }, patient).allowed, false, 'cannot turn it into a default');
  assert.equal(rules.mayUpdateConsent(seeded, { status: 'inactive' }, admin).allowed, true);
  assert.equal(rules.mayUpdateConsent(mine, { 'patient.reference': 'Patient/p2' }, patient).allowed, false, 'dotted key');
  assert.equal(rules.mayUpdateConsent(mine, { $rename: { patient: 'x' } }, patient).allowed, false, 'operator key');
});

test('every default-pack consent is administrator-only, not just the original eight', function() {
  assert.equal(rules.mayWriteConsent({ resourceType: 'Consent', id: 'AccessPolicy-patient-Observation' }, clinician).allowed, false);
  assert.equal(rules.mayWriteConsent({ resourceType: 'Consent', id: 'AccessPolicy-citizen-Location', patient: { reference: 'Patient/p1' } }, patient).allowed, false);
  assert.equal(rules.mayWriteConsent({ resourceType: 'Consent', id: 'AccessPolicy-citizen-Location' }, admin).allowed, true);
  assert.equal(rules.mayWriteConsent({ resourceType: 'Consent', id: 'ConsentCitizenPublic' }, clinician).allowed, false);
});
