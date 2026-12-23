// npmPackages/patient-matching/tests/matchInput.test.mjs
//
// Unit tests for the match-request reduction and the match-result shape
// (CareCommons security assessment 2026-12-23, NF-1). Pure ESM subject:
//   node --experimental-detect-module --test npmPackages/patient-matching/tests/matchInput.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MatchInputError,
  sanitizeMatchPatient,
  buildCandidateSelector,
  buildDemographicSelector,
  clampResultCount,
  isSensitiveIdentifier,
  minimalMatchResource,
  sanitizeWeights,
  findOperatorKey,
  MAX_TEXT_LENGTH
} from '../lib/matchInput.js';

function refused(input) {
  assert.throws(function() { sanitizeMatchPatient(input); }, MatchInputError);
}

test('the assessment exploit is refused: operator objects as identifier system/value', function() {
  refused({ identifier: [{ system: { $ne: null }, value: { $ne: null } }] });
});

test('operator keys are refused anywhere in the request, including ignored fields', function() {
  refused({ name: [{ family: { $regex: '.*' } }] });
  refused({ birthDate: { $gt: '' } });
  refused({ somethingElse: { $where: 'sleep(1000)' } });
  refused({ name: [{ family: 'Smith', $comment: 'x' }] });
});

test('non-objects and non-string values are refused', function() {
  refused(null);
  refused('Smith');
  refused([{ name: [] }]);
  refused({ name: [{ family: 42 }] });
  refused({ name: [{ family: 'Smith', given: [['a']] }] });
  refused({ identifier: ['123'] });
  refused({ gender: 'robot' });
  refused({ birthDate: 'yesterday' });
});

test('over-long values and over-long lists are refused', function() {
  refused({ name: [{ family: 'x'.repeat(MAX_TEXT_LENGTH + 1) }] });
  const many = [];
  for (let index = 0; index < 11; index++) {
    many.push({ value: 'id-' + index });
  }
  refused({ identifier: many });
});

test('a plain request keeps only the match demographics', function() {
  const clean = sanitizeMatchPatient({
    resourceType: 'Patient',
    id: 'ignored',
    name: [{ family: 'Smith', given: ['Jane', 'Q'], use: 'official' }],
    birthDate: '1980-02-03',
    gender: 'Female',
    identifier: [{ system: 'http://hospital.example/mrn', value: 'MRN1', extension: [{ url: 'x' }] }, { system: 'no-value' }],
    address: [{ city: 'Chicago', state: 'IL', postalCode: '60601' }],
    telecom: [{ system: 'phone', value: '555-1212' }],
    photo: [{ data: 'zzz' }]
  });
  assert.deepEqual(clean, {
    resourceType: 'Patient',
    name: [{ family: 'Smith', given: ['Jane', 'Q'] }],
    birthDate: '1980-02-03',
    gender: 'female',
    identifier: [{ system: 'http://hospital.example/mrn', value: 'MRN1' }],
    address: [{ city: 'Chicago', state: 'IL', postalCode: '60601' }],
    telecom: [{ system: 'phone', value: '555-1212' }]
  });
});

test('the page request shape (identifier without a system, empty name list) is accepted', function() {
  const clean = sanitizeMatchPatient({ name: [], identifier: [{ value: 'MRN1' }] });
  assert.deepEqual(buildCandidateSelector(clean), { $or: [{ identifier: { $elemMatch: { value: 'MRN1' } } }] });
});

test('candidate selector is built from strings, and names are escaped', function() {
  const clean = sanitizeMatchPatient({
    name: [{ family: 'O.*', given: ['A(b'] }],
    birthDate: '1980-02-03',
    identifier: [{ system: 'sys', value: 'v' }]
  });
  const selector = buildCandidateSelector(clean);
  assert.equal(selector.$or.length, 4);
  assert.deepEqual(selector.$or[0], { identifier: { $elemMatch: { value: 'v', system: 'sys' } } });
  const family = selector.$or[1]['name.family'];
  assert.ok(family instanceof RegExp);
  assert.equal(family.test('O.*'), true);
  assert.equal(family.test('Oxxx'), false);
  assert.equal(selector.$or[2]['name.given'].test('a(B'), true);
  assert.deepEqual(selector.$or[3], { birthDate: '1980-02-03' });
});

test('a request with nothing to search on yields no selector (never "every patient")', function() {
  assert.equal(buildCandidateSelector(sanitizeMatchPatient({})), null);
  assert.equal(buildCandidateSelector(sanitizeMatchPatient({ gender: 'male' })), null);
  assert.equal(buildDemographicSelector(sanitizeMatchPatient({ gender: 'male' })), null);
});

test('demographic selector: exact by default, escaped "contains" on request', function() {
  const clean = sanitizeMatchPatient({ name: [{ family: 'Smi.h', given: ['Jane'] }], birthDate: '1980-02-03', gender: 'female' });
  const exact = buildDemographicSelector(clean);
  assert.equal(exact['name.family'].test('Smith'), false);
  assert.equal(exact['name.family'].test('smi.h'), true);
  assert.equal(exact.birthDate, '1980-02-03');
  assert.equal(exact.gender, 'female');
  const contains = buildDemographicSelector(clean, { contains: true });
  assert.equal(contains['name.family'].test('McSmi.hson'), true);
  assert.equal(contains['name.family'].test('McSmithson'), false);
});

test('result count is clamped', function() {
  assert.equal(clampResultCount(5, 10), 5);
  assert.equal(clampResultCount(undefined, 10), 10);
  assert.equal(clampResultCount(-1, 10), 10);
  assert.equal(clampResultCount(1e9, 10), 50);
  assert.equal(clampResultCount(1e9, 10, 20), 20);
  assert.equal(clampResultCount('25', 10), 10);
  assert.equal(clampResultCount({ $gt: 0 }, 10), 10);
});

test('government identifiers are recognised', function() {
  assert.equal(isSensitiveIdentifier({ system: 'http://hl7.org/fhir/sid/us-ssn', value: '123-45-6789' }), true);
  assert.equal(isSensitiveIdentifier({ system: 'urn:oid:2.16.840.1.113883.4.1', value: '6789' }), true);
  assert.equal(isSensitiveIdentifier({ system: 'urn:oid:2.16.840.1.113883.4.3.17', value: 'D123' }), true);
  assert.equal(isSensitiveIdentifier({ system: 'local', type: { coding: [{ code: 'SS' }] }, value: '1' }), true);
  assert.equal(isSensitiveIdentifier({ system: 'http://hl7.org/fhir/sid/us-mrn', value: 'MRN1' }), false);
  assert.equal(isSensitiveIdentifier(null), false);
});

test('a match result carries demographics, never the SSN or the rest of the record', function() {
  const resource = minimalMatchResource({
    _id: 'mongo1',
    id: 'fhir1',
    resourceType: 'Patient',
    name: [{ family: 'Smith', given: ['Jane'], extension: [{ url: 'x' }] }],
    birthDate: '1980-02-03',
    gender: 'female',
    identifier: [
      { system: 'http://hl7.org/fhir/sid/us-ssn', value: '123-45-6789' },
      { system: 'http://hl7.org/fhir/sid/us-mrn', value: 'MRN1', extension: [{ url: 'x' }] }
    ],
    extension: [{ url: 'secret' }],
    contact: [{ name: { family: 'Kin' } }],
    photo: [{ data: 'zzz' }],
    meta: { tag: [] }
  });
  assert.deepEqual(resource, {
    resourceType: 'Patient',
    id: 'fhir1',
    identifier: [{ system: 'http://hl7.org/fhir/sid/us-mrn', value: 'MRN1' }],
    name: [{ family: 'Smith', given: ['Jane'] }],
    birthDate: '1980-02-03',
    gender: 'female'
  });
  assert.equal(JSON.stringify(resource).includes('123-45-6789'), false);
  assert.equal(minimalMatchResource({ _id: 'mongo1' }).id, 'mongo1');
});

test('weights: only known numeric keys in range survive', function() {
  assert.deepEqual(sanitizeWeights({ name: 0.5, identifier: 2, gender: '1', $where: 1, other: 0.1 }), { name: 0.5 });
  assert.deepEqual(sanitizeWeights(null), {});
});

test('findOperatorKey reports non-plain objects and deep nesting', function() {
  assert.equal(findOperatorKey({ a: /x/ }), '(not a plain object)');
  assert.equal(findOperatorKey({ a: { b: { $in: [] } } }), '$in');
  assert.equal(findOperatorKey({ a: 'plain', b: [1, 'two'] }), null);
});
