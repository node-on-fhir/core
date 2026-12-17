// tests/unit/server/lib/selfSignedCertificate.test.mjs
//
// node --test tests/unit/server/lib/selfSignedCertificate.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { generateKeyPairSync, X509Certificate } from 'node:crypto';

const require = createRequire(import.meta.url);
const {
  buildSelfSignedCertificate,
  subjectAltNamesFor,
  normalizeSubject
} = require('../../../../server/lib/selfSignedCertificate.js');

const pair = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' }
});

function build(overrides) {
  return buildSelfSignedCertificate(Object.assign({
    privateKeyPem: pair.privateKey,
    publicKeyPem: pair.publicKey,
    rootUrl: 'https://health.example.org/',
    fhirPath: 'baseR4',
    subject: {
      commonName: 'health.example.org',
      organization: 'Example Health, Inc.',
      organizationalUnit: 'Interoperability',
      locality: 'Chicago',
      state: 'Illinois',
      country: 'us'
    }
  }, overrides || {}));
}

test('SAN carries the FHIR base URL, the root URL and the host name', function() {
  const parsed = new X509Certificate(build().certificatePem);
  assert.equal(
    parsed.subjectAltName,
    'URI:https://health.example.org/baseR4, URI:https://health.example.org, DNS:health.example.org'
  );
});

test('subject and issuer are the supplied name, and the certificate is self-signed', function() {
  const parsed = new X509Certificate(build().certificatePem);
  assert.equal(parsed.subject, parsed.issuer);
  assert.match(parsed.subject, /CN=health\.example\.org/);
  // node escapes the comma inside the value when it prints the name
  assert.match(parsed.subject, /O=Example Health\\?, Inc\./);
  assert.match(parsed.subject, /OU=Interoperability/);
  assert.match(parsed.subject, /L=Chicago/);
  assert.match(parsed.subject, /ST=Illinois/);
  assert.match(parsed.subject, /C=US/);
  assert.equal(parsed.verify(parsed.publicKey), true);
  assert.equal(parsed.ca, false);
});

test('signed with SHA-256, valid one year, with a non-fixed serial', function() {
  const now = new Date('2026-12-17T00:00:00Z');
  const first = new X509Certificate(build({ now: now }).certificatePem);
  const second = new X509Certificate(build({ now: now }).certificatePem);
  assert.equal(new Date(first.validFrom).toISOString(), '2026-12-17T00:00:00.000Z');
  assert.equal(new Date(first.validTo).toISOString(), '2027-12-17T00:00:00.000Z');
  assert.notEqual(first.serialNumber, second.serialNumber);
  assert.notEqual(first.serialNumber, '01');
});

test('blank name fields are left out and commonName falls back to the host', function() {
  const built = build({ subject: { commonName: '  ', organization: '' } });
  assert.deepEqual(built.subject, { commonName: 'health.example.org' });
  const parsed = new X509Certificate(built.certificatePem);
  assert.equal(parsed.subject, 'CN=health.example.org');
});

test('a root URL with a path prefix and a localhost port are handled', function() {
  assert.deepEqual(
    subjectAltNamesFor('https://example.org/app/', '/baseR4/').map(function(entry) { return entry.value; }),
    ['https://example.org/app/baseR4', 'https://example.org/app', 'example.org']
  );
  assert.deepEqual(
    subjectAltNamesFor('http://localhost:3000/', 'baseR4').map(function(entry) { return entry.value; }),
    ['http://localhost:3000/baseR4', 'http://localhost:3000', 'localhost']
  );
  assert.deepEqual(subjectAltNamesFor('http://127.0.0.1:3000/', 'baseR4')[2], { type: 7, ip: '127.0.0.1' });
});

test('invalid name fields are refused', function() {
  assert.throws(function() { normalizeSubject({ country: 'USA' }, 'h'); }, /at most 2/);
  assert.throws(function() { normalizeSubject({ country: 'U1' }, 'h'); }, /two-letter/);
  assert.throws(function() { normalizeSubject({ organization: 'x'.repeat(65) }, 'h'); }, /at most 64/);
  assert.throws(function() { normalizeSubject({ locality: 'a\nb' }, 'h'); }, /control characters/);
  assert.throws(function() { normalizeSubject({ commonName: 42 }, 'h'); }, /must be text/);
});

test('a missing key pair or a bad root URL is refused', function() {
  assert.throws(function() { build({ privateKeyPem: '' }); }, /key pair is required/);
  assert.throws(function() { build({ rootUrl: 'not a url' }); }, /not a valid URL/);
  assert.throws(function() { build({ rootUrl: 'ftp://example.org/' }); }, /http or https/);
});
