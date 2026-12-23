// npmPackages/data-importer/lib/importWriteRules.test.mjs
// Run: node --test npmPackages/data-importer/lib/importWriteRules.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import rules from './importWriteRules.js';

const { findUnsafeKey, isMetadataAddress, checkRelayTarget, isFhirResourceType, isServerOwnedResourceType, isServerCollectionType } = rules;

test('findUnsafeKey: an ordinary FHIR resource is fine', function() {
  assert.equal(findUnsafeKey({
    resourceType: 'Observation',
    _id: 'abc',
    subject: { reference: 'Patient/1' },
    valueQuantity: { value: 1.5, unit: 'mg' },
    effectiveDateTime: new Date(),
    extension: [{ url: 'http://example.org/a.b', valueString: 'x' }]
  }), null);
});

test('findUnsafeKey: operator keys at any depth are reported', function() {
  assert.equal(findUnsafeKey({ $set: { a: 1 } }), '$set');
  assert.equal(findUnsafeKey({ meta: { tag: [{ $where: '1' }] } }), '$where');
  assert.equal(findUnsafeKey({ _id: { $oid: 'abc' } }), '$oid');
});

test('findUnsafeKey: a dotted top-level key is reported, a nested one is not', function() {
  assert.equal(findUnsafeKey({ 'subject.reference': 'Patient/2' }), 'subject.reference');
  assert.equal(findUnsafeKey({ extension: [{ 'a.b': 1 }] }), null);
});

test('isMetadataAddress: the metadata endpoints', function() {
  ['169.254.169.254', '169.254.170.2', 'metadata.google.internal', 'METADATA.GOOGLE.INTERNAL.',
    'fd00:ec2::254', '[fd00:ec2::254]', '::ffff:169.254.169.254', '::ffff:a9fe:a9fe', 'fe80::1',
    '100.100.100.200', 'instance-data'].forEach(function(host) {
    assert.equal(isMetadataAddress(host), true, host);
  });
});

test('isMetadataAddress: loopback, private and public hosts are not metadata', function() {
  ['localhost', '127.0.0.1', '10.0.0.5', '192.168.1.20', '172.16.0.1', '::1', 'fd00::1',
    'hapi.fhir.org', '8.8.8.8', ''].forEach(function(host) {
    assert.equal(isMetadataAddress(host), false, host);
  });
});

test('checkRelayTarget: a local FHIR server is allowed', function() {
  const check = checkRelayTarget('http://localhost:3100/baseR4');
  assert.equal(check.ok, true);
  assert.equal(check.origin, 'http://localhost:3100');
});

test('checkRelayTarget: metadata addresses are refused in every spelling', function() {
  ['http://169.254.169.254/latest/meta-data/', 'http://2852039166/', 'http://0xa9fea9fe/',
    'http://[fd00:ec2::254]/', 'http://[::ffff:169.254.169.254]/', 'http://metadata.google.internal/computeMetadata/v1/'
  ].forEach(function(url) {
    assert.equal(checkRelayTarget(url).ok, false, url);
  });
});

test('checkRelayTarget: non-http schemes, credentials and junk are refused', function() {
  assert.equal(checkRelayTarget('file:///etc/passwd').ok, false);
  assert.equal(checkRelayTarget('gopher://example.org/').ok, false);
  assert.equal(checkRelayTarget('http://user:pass@example.org/').ok, false);
  assert.equal(checkRelayTarget('not a url').ok, false);
  assert.equal(checkRelayTarget(undefined).ok, false);
});

test('isFhirResourceType: FHIR types pass, server collections do not', function() {
  ['Patient', 'Observation', 'ImagingStudy', 'NutritionProduct', 'Consent'].forEach(function(name) {
    assert.equal(isFhirResourceType(name), true, name);
  });
  ['OAuthClient', 'ImportRun', 'User', 'ServerConfiguration', '__proto__', 'constructor', '', undefined, {}].forEach(function(name) {
    assert.equal(isFhirResourceType(name), false, String(name));
  });
});

test('isServerOwnedResourceType: the audit trail', function() {
  assert.equal(isServerOwnedResourceType('AuditEvent'), true);
  assert.equal(isServerOwnedResourceType('Observation'), false);
});

test('isServerCollectionType: the server\'s own collections', function() {
  ['OAuthClient', 'ImportRun', 'ConnectedSource'].forEach(function(name) {
    assert.equal(isServerCollectionType(name), true, name);
  });
  ['Patient', 'Bed', 'Observation'].forEach(function(name) {
    assert.equal(isServerCollectionType(name), false, name);
  });
});
