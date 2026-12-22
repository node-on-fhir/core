// tests/unit/server/lib/communicationAccessRules.test.mjs
//
// Who may read and write a Communication (security sweep 2026-12-22, C-1).

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rules = require('../../../../server/lib/communicationAccessRules.js');

const patientCaller = { roles: ['user', 'patient'], userId: 'user-1', memberPatientIds: ['pat-1', 'pat-1b'] };
const otherPatientsMessage = {
  subject: { reference: 'Patient/pat-9' },
  sender: { reference: 'Practitioner/doc-1' },
  recipient: [{ reference: 'Practitioner/doc-2' }]
};

test('administrators always have full access; clinicians while practitionerFullAccess is on', function() {
  for (const role of ['admin', 'sysadmin']) {
    assert.equal(rules.hasFullAccess({ roles: [role], practitionerFullAccess: false }), true, role);
  }
  for (const role of ['healthcare practitioner', 'healthcare-practitioner', 'practitioner', 'healthcare provider', 'healthcare-provider']) {
    assert.equal(rules.hasFullAccess({ roles: [role] }), true, role);
    assert.equal(rules.hasFullAccess({ roles: [role], practitionerFullAccess: true }), true, role);
    assert.equal(rules.hasFullAccess({ roles: [role], practitionerFullAccess: false }), false, role);
  }
  assert.equal(rules.hasFullAccess({ roles: [{ _id: 'sysadmin' }] }), true);
  for (const roles of [['user'], ['patient'], [], undefined, 'admin', ['Admin']]) {
    assert.equal(rules.hasFullAccess({ roles: roles }), false, JSON.stringify(roles));
  }
  assert.equal(rules.hasFullAccess(null), false);
});

test('full access reads and writes anything', function() {
  const admin = { roles: ['admin'], userId: 'a' };
  assert.equal(rules.mayReadCommunication(otherPatientsMessage, admin), true);
  assert.equal(rules.mayWriteCommunication(otherPatientsMessage, admin), true);
  assert.equal(rules.buildCommunicationScopeQuery(admin), null);
});

test('a patient account reads messages about its own patient records, in either reference form', function() {
  assert.equal(rules.mayReadCommunication({ subject: { reference: 'Patient/pat-1' } }, patientCaller), true);
  assert.equal(rules.mayReadCommunication({ subject: { reference: 'Patient/pat-1b' } }, patientCaller), true);
  assert.equal(rules.mayReadCommunication({ subject: { reference: 'urn:uuid:pat-1' } }, patientCaller), true);
  assert.equal(rules.mayReadCommunication(otherPatientsMessage, patientCaller), false);
});

test('a patient account reads messages it sent or received', function() {
  const sent = { subject: { reference: 'Patient/pat-9' }, sender: { reference: 'Practitioner/user-1' } };
  const received = { recipient: [{ reference: 'Practitioner/doc-2' }, { reference: 'Patient/pat-1' }] };
  assert.equal(rules.mayReadCommunication(sent, patientCaller), true);
  assert.equal(rules.mayReadCommunication(received, patientCaller), true);
  const viaPractitioner = { recipient: [{ reference: 'Practitioner/prac-7' }] };
  assert.equal(rules.mayReadCommunication(viaPractitioner, Object.assign({ practitionerId: 'prac-7' }, patientCaller)), true);
  assert.equal(rules.mayReadCommunication(viaPractitioner, patientCaller), false);
});

test('a prefix or partial match is not a match', function() {
  assert.equal(rules.mayReadCommunication({ subject: { reference: 'Patient/pat-10' } }, patientCaller), false);
  assert.equal(rules.mayReadCommunication({ subject: { reference: 'https://elsewhere/Patient/pat-1' } }, patientCaller), false);
  assert.equal(rules.mayReadCommunication({ subject: { reference: { $ne: null } } }, patientCaller), false);
  assert.equal(rules.mayReadCommunication({ subject: 'Patient/pat-1' }, patientCaller), false);
});

test('naming yourself as sender does not let you write on another patient\'s chart', function() {
  const planted = { subject: { reference: 'Patient/pat-9' }, sender: { reference: 'Practitioner/user-1' } };
  assert.equal(rules.mayReadCommunication(planted, patientCaller), true, 'the sender can still read what exists');
  assert.equal(rules.mayWriteCommunication(planted, patientCaller), false);
});

test('a patient account writes messages about its own patient, or subjectless ones it takes part in', function() {
  assert.equal(rules.mayWriteCommunication({ subject: { reference: 'Patient/pat-1' } }, patientCaller), true);
  assert.equal(rules.mayWriteCommunication({ sender: { reference: 'Practitioner/user-1' } }, patientCaller), true);
  assert.equal(rules.mayWriteCommunication({ payload: [{ contentString: 'x' }] }, patientCaller), false, 'no subject, not a participant');
  assert.equal(rules.mayWriteCommunication(otherPatientsMessage, patientCaller), false);
  // a subject that is present but not a plain reference to the caller's patient
  assert.equal(rules.mayWriteCommunication({ subject: {}, sender: { reference: 'Practitioner/user-1' } }, patientCaller), false);
  assert.equal(rules.mayWriteCommunication({ subject: { display: 'Someone' }, sender: { reference: 'Practitioner/user-1' } }, patientCaller), false);
});

test('an account with no patient record and no identity reads and writes nothing', function() {
  const nobody = { roles: ['user'] };
  assert.equal(rules.mayReadCommunication({ subject: { reference: 'Patient/' } }, nobody), false);
  assert.equal(rules.mayReadCommunication({ subject: { reference: 'Patient/undefined' } }, nobody), false);
  assert.equal(rules.mayWriteCommunication({ subject: { reference: 'Patient/pat-1' } }, nobody), false);
  assert.deepEqual(rules.buildCommunicationScopeQuery(nobody), { _id: { $in: [] } });
  assert.deepEqual(rules.buildCommunicationScopeQuery(null), { _id: { $in: [] } });
  assert.equal(rules.mayReadCommunication(null, patientCaller), false);
  assert.equal(rules.mayReadCommunication({ subject: { reference: 'Patient/pat-1' } }, null), false);
  // empty-string ids must not turn into a "Patient/" wildcard
  assert.deepEqual(rules.buildCommunicationScopeQuery({ roles: [], userId: '', memberPatientIds: ['', null] }), { _id: { $in: [] } });
});

test('the Mongo scope is the same rule as the read predicate', function() {
  const scope = rules.buildCommunicationScopeQuery(patientCaller);
  assert.deepEqual(scope.$or[0], { 'subject.reference': { $in: ['Patient/pat-1', 'urn:uuid:pat-1', 'Patient/pat-1b', 'urn:uuid:pat-1b'] } });
  const mine = scope.$or[1]['sender.reference'].$in;
  assert.ok(mine.includes('Practitioner/user-1'));
  assert.ok(mine.includes('Patient/pat-1'));
  assert.deepEqual(scope.$or[2], { 'recipient.reference': { $in: mine } });
  assert.equal(scope.$or.length, 3);
});

test('scopeQuery ANDs the scope onto a filter without overwriting it', function() {
  const admin = { roles: ['admin'] };
  assert.deepEqual(rules.scopeQuery({ status: 'completed' }, admin), { status: 'completed' });
  assert.deepEqual(rules.scopeQuery(undefined, admin), {});
  const scope = rules.buildCommunicationScopeQuery(patientCaller);
  assert.deepEqual(rules.scopeQuery({}, patientCaller), scope);
  const filter = { $or: [{ priority: 'urgent' }, { priority: 'stat' }] };
  assert.deepEqual(rules.scopeQuery(filter, patientCaller), { $and: [filter, scope] });
});

test('pickWritableFields keeps Communication elements and drops everything else', function() {
  const picked = rules.pickWritableFields({
    _id: 'chosen', id: 'chosen', resourceType: 'Patient', meta: { security: [{ display: 'unrestricted' }] },
    status: 'completed', subject: { reference: 'Patient/pat-1' }, payload: [{ contentString: 'x' }],
    test: true, $set: { a: 1 }, notAFhirField: 1, sent: undefined
  });
  assert.deepEqual(picked, { status: 'completed', subject: { reference: 'Patient/pat-1' }, payload: [{ contentString: 'x' }] });
  assert.deepEqual(rules.pickWritableFields(null), {});
  assert.deepEqual(rules.pickWritableFields([{ status: 'completed' }]), {});
  assert.deepEqual(rules.pickWritableFields('status'), {});
});

test('buildSearchFilter takes named strings only', function() {
  assert.deepEqual(rules.buildSearchFilter({ status: 'completed', subject: 'Patient/pat-1', sender: 'Practitioner/a', recipient: 'Practitioner/b', category: 'alert' }), {
    status: 'completed', 'subject.reference': 'Patient/pat-1', 'sender.reference': 'Practitioner/a',
    'recipient.reference': 'Practitioner/b', 'category.coding.code': 'alert'
  });
  assert.deepEqual(rules.buildSearchFilter({ status: { $ne: null }, subject: '', query: { $where: 'true' }, $where: 'true' }), {});
  assert.deepEqual(rules.buildSearchFilter(undefined), {});
});

test('clampLimit and isValidStatus', function() {
  assert.equal(rules.clampLimit(25, 100, 100), 25);
  assert.equal(rules.clampLimit(5000, 100, 100), 100);
  for (const value of [0, -1, 1.5, '0', null, undefined, {}, 'all']) {
    assert.equal(rules.clampLimit(value, 100, 100), 100, String(value));
  }
  assert.equal(rules.isValidStatus('completed'), true);
  assert.equal(rules.isValidStatus('done'), false);
  assert.equal(rules.isValidStatus({ $ne: null }), false);
});
