// tests/unit/server/lib/bulkExportScopeRules.test.mjs
//
// A Group/$export writes only the resource types its token's system/ scopes
// grant.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rules = require('../../../../server/lib/bulkExportScopeRules.js');

const TYPES = ['Patient', 'Observation', 'Condition', 'QuestionnaireResponse'];

test('only the types named by a system read scope are granted', function() {
  const scope = 'system/Patient.rs system/Observation.rs system/Condition.rs';
  assert.deepEqual(rules.typesGrantedBySystemScope(scope, TYPES), ['Patient', 'Observation', 'Condition']);
});

test('the result keeps the order of the candidate list', function() {
  assert.deepEqual(rules.typesGrantedBySystemScope('system/Condition.rs system/Patient.rs', TYPES), ['Patient', 'Condition']);
});

test('v1 read, wildcard permission and v2 strings containing r all grant read', function() {
  for (const permission of ['read', '*', 'r', 'rs', 'cruds']) {
    assert.deepEqual(rules.typesGrantedBySystemScope('system/Observation.' + permission, TYPES), ['Observation'], permission);
  }
});

test('a permission without read grants nothing', function() {
  for (const permission of ['write', 's', 'cud', 'reads', 'R']) {
    assert.deepEqual(rules.typesGrantedBySystemScope('system/Observation.' + permission, TYPES), [], permission);
  }
});

test('a system wildcard read scope grants every candidate type', function() {
  for (const scope of ['system/*.read', 'system/*.rs', 'system/*.*']) {
    assert.deepEqual(rules.typesGrantedBySystemScope(scope, TYPES), TYPES, scope);
  }
});

test('patient and user scopes grant nothing', function() {
  const scope = 'patient/Observation.rs user/Condition.rs launch openid fhirUser offline_access';
  assert.deepEqual(rules.typesGrantedBySystemScope(scope, TYPES), []);
});

test('a type is matched whole, never by prefix', function() {
  assert.deepEqual(rules.typesGrantedBySystemScope('system/Questionnaire.rs', TYPES), []);
  assert.deepEqual(rules.typesGrantedBySystemScope('system/MedicationRequest.rs', ['Medication', 'MedicationRequest']), ['MedicationRequest']);
});

test('a granular scope grants nothing, because the export cannot apply its filter', function() {
  assert.deepEqual(rules.typesGrantedBySystemScope('system/Observation.rs?category=laboratory', TYPES), []);
});

test('a missing or malformed scope grants nothing', function() {
  for (const scope of [undefined, null, '', '   ', 42, {}, ['system/*.rs']]) {
    assert.deepEqual(rules.typesGrantedBySystemScope(scope, TYPES), [], String(scope));
  }
});

test('a missing candidate list gives an empty result', function() {
  assert.deepEqual(rules.typesGrantedBySystemScope('system/*.rs', undefined), []);
  assert.deepEqual(rules.typesGrantedBySystemScope('system/*.rs', [null, 7, 'Patient']), ['Patient']);
});
