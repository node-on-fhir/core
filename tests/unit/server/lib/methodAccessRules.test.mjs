// tests/unit/server/lib/methodAccessRules.test.mjs
//
// Who may call a server method, and what a method may take from its caller
// (CareCommons security assessment 2026-12-23: SYS, CC-1, NF-1).

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rules = require('../../../../server/lib/methodAccessRules.js');

const patient = { userId: 'u1', roles: ['user', 'patient'] };
const clinician = { userId: 'u2', roles: ['healthcare practitioner'] };
const admin = { userId: 'u3', roles: ['admin'] };
const sysadmin = { userId: 'u4', roles: ['sysadmin'] };

function decide(allow, who, extra) {
  return rules.decide(Object.assign({ allow: allow, methodName: 'x.y' }, who, extra)).allowed;
}

test('admin gate: administrators only (the old authorizer could never pass one)', function() {
  assert.equal(decide('admin', admin), true);
  assert.equal(decide('admin', sysadmin), true);
  assert.equal(decide('admin', clinician), false);
  assert.equal(decide('admin', patient), false);
  assert.equal(decide({ roles: ['admin'] }, admin), true);
  assert.equal(decide({ roles: ['admin'] }, patient), false);
});

test('clinician gate: clinicians and administrators', function() {
  assert.equal(decide('clinician', clinician), true);
  assert.equal(decide('clinician', admin), true);
  assert.equal(decide('clinician', patient), false);
  assert.equal(decide('clinician', { userId: 'u', roles: [] }), false);
  assert.equal(decide('clinician', { userId: 'o', roles: [], contextRole: 'healthcare provider' }), true, 'an OAuth credential that resolved to a clinician role');
});

test('nobody signed in is refused everything but public', function() {
  assert.equal(decide('public', {}), true);
  assert.equal(decide('authenticated', {}), false);
  assert.equal(decide('clinician', {}), false);
  assert.equal(decide('admin', { roles: ['admin'] }), false, 'roles without a user id are not a caller');
  assert.equal(decide(undefined, {}), false);
});

test('the system credential passes any gate', function() {
  assert.equal(decide('admin', { contextRole: 'SYSTEM' }), true);
});

test('explicit role lists', function() {
  assert.equal(decide({ roles: ['healthcare practitioner'] }, clinician), true);
  assert.equal(decide({ roles: ['healthcare practitioner'] }, patient), false);
  assert.equal(decide({ roles: ['healthcare practitioner'] }, admin), true);
  assert.equal(decide({ roles: [] }, patient), true, 'an empty list still means anyone signed in');
  assert.equal(decide({ roles: [{ _id: 'pharmacist' }] }, { userId: 'u', roles: [{ _id: 'pharmacist' }] }), true);
});

test('an unrecognised declaration is refused, not ignored', function() {
  assert.equal(decide('clinicain', admin), false);
  assert.equal(decide(42, admin), false);
  assert.equal(decide({ access: 'everyone' }, admin), false);
});

test('undeclared methods follow the deployment default', function() {
  assert.equal(decide(undefined, patient), true);
  assert.equal(decide(undefined, patient, { undeclaredSetting: 'clinician' }), false);
  assert.equal(decide(undefined, clinician, { undeclaredSetting: 'clinician' }), true);
  assert.equal(decide(undefined, admin, { undeclaredSetting: 'deny' }), false);
  assert.equal(decide(undefined, patient, { undeclaredSetting: 'nonsense' }), true);
  assert.equal(decide('authenticated', patient, { undeclaredSetting: 'deny' }), true, 'a declared method is unaffected');
});

test('isPlainId refuses anything but an ordinary string', function() {
  assert.equal(rules.isPlainId('abc'), true);
  assert.equal(rules.isPlainId(''), false);
  assert.equal(rules.isPlainId({ $ne: null }), false);
  assert.equal(rules.isPlainId(['a']), false);
  assert.equal(rules.isPlainId(7), false);
  assert.equal(rules.isPlainId('x'.repeat(257)), false);
});

test('findOperatorKey finds injected operators at any depth', function() {
  assert.equal(rules.findOperatorKey({ identifier: [{ system: { $ne: null }, value: 'x' }] }), '$ne');
  assert.equal(rules.findOperatorKey({ $where: 'sleep(1000)' }), '$where');
  assert.equal(rules.findOperatorKey({ name: /a+$/ }), '(RegExp)');
  assert.equal(rules.findOperatorKey({ name: [{ family: 'Smith', given: ['A'] }], birthDate: '1970-01-01' }), null);
  assert.equal(rules.findOperatorKey({ when: new Date() }), null);
  assert.equal(rules.findOperatorKey('plain'), null);
  assert.equal(rules.findOperatorKey(null), null);
});

test('escapeRegExp makes client text literal', function() {
  assert.equal(new RegExp(rules.escapeRegExp('(a+)+$')).test('(a+)+$'), true);
  assert.equal(new RegExp('^' + rules.escapeRegExp('a.c') + '$').test('abc'), false);
  assert.equal(rules.escapeRegExp(undefined), '');
});

test('test fixtures: never in production, always for a test run', function() {
  assert.equal(rules.testFixturesEnabled({ isProduction: true, testRun: 'true', setting: true, rootUrl: 'http://localhost:3000' }), false);
  assert.equal(rules.testFixturesEnabled({ isDevelopment: true, testRun: 'true', rootUrl: 'https://staging.example.org' }), true);
});

test('test fixtures: a development boot needs a loopback address or an explicit setting', function() {
  assert.equal(rules.testFixturesEnabled({ isDevelopment: true, rootUrl: 'http://localhost:3000/' }), true);
  assert.equal(rules.testFixturesEnabled({ isDevelopment: true, rootUrl: 'http://127.0.0.1:3000' }), true);
  assert.equal(rules.testFixturesEnabled({ isDevelopment: true, rootUrl: 'http://[::1]:3000' }), true);
  assert.equal(rules.testFixturesEnabled({ isDevelopment: true, rootUrl: 'https://staging.example.org' }), false, 'meteor run on a shared host');
  assert.equal(rules.testFixturesEnabled({ isDevelopment: true, rootUrl: 'https://localhost.example.org' }), false);
  assert.equal(rules.testFixturesEnabled({ isDevelopment: true, rootUrl: 'https://staging.example.org', setting: true }), true);
  assert.equal(rules.testFixturesEnabled({ isDevelopment: true, rootUrl: 'http://localhost:3000', setting: false }), false);
  assert.equal(rules.testFixturesEnabled({ isDevelopment: true }), false);
  assert.equal(rules.testFixturesEnabled({}), false);
});

test('dev/ops features: on outside production, operator opt-in inside it', function() {
  assert.equal(rules.devOpsFeatureEnabled({ isProduction: false }), true);
  assert.equal(rules.devOpsFeatureEnabled({ isProduction: true }), false);
  assert.equal(rules.devOpsFeatureEnabled({ isProduction: true, setting: true }), true);
  assert.equal(rules.devOpsFeatureEnabled({ isProduction: false, setting: false }), false);
});

test('access audit is on unless the audit trail is switched off', function() {
  assert.equal(rules.accessAuditEnabled({}), true);
  assert.equal(rules.accessAuditEnabled({ private: { modules: { AuditEvents: true } } }), true);
  assert.equal(rules.accessAuditEnabled({ private: { modules: { AuditEvents: false } } }), false);
  assert.equal(rules.accessAuditEnabled({ private: { modules: { AuditEvents: { enabled: false } } } }), false);
});

test('buildAccessAuditEvent records who, what and whose, and nothing else', function() {
  const event = rules.buildAccessAuditEvent({
    method: 'pacio.tocBundle.generate', action: 'read', userId: 'u2', roles: ['healthcare practitioner'],
    patientId: 'pat-9', resourceType: 'Bundle', count: 65, address: '10.0.0.5',
    destination: 'https://llm.example.org', now: new Date('2026-12-23T00:00:00Z'), secret: 'never'
  });
  assert.equal(event.resourceType, 'AuditEvent');
  assert.equal(event.action, 'R');
  assert.equal(event.outcome, '0');
  assert.equal(event.recorded, '2026-12-23T00:00:00.000Z');
  assert.equal(event.agent[0].who.reference, 'User/u2');
  assert.equal(event.agent[0].role[0].text, 'healthcare practitioner');
  assert.equal(event.subtype[0].code, 'pacio.tocBundle.generate');
  assert.equal(event.entity[0].what.reference, 'Patient/pat-9');
  assert.equal(event.entity[1].detail[0].valueString, '65');
  assert.equal(event.entity[2].what.display, 'https://llm.example.org');
  assert.equal(JSON.stringify(event).includes('never'), false);
  assert.equal(rules.buildAccessAuditEvent({ action: 'read' }), null);
  assert.equal(rules.buildAccessAuditEvent({ method: 'm', success: false }).outcome, '4');
  assert.equal(rules.buildAccessAuditEvent({ method: 'm' }).agent[0].who.display, 'Anonymous');
});

test('destinationOf keeps the origin only', function() {
  assert.equal(rules.destinationOf('https://api.example.org/v1/chat?key=abc'), 'https://api.example.org');
  assert.equal(rules.destinationOf('not a url'), null);
});
