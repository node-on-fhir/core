// tests/unit/imports/lib/SmartHealthLinks.test.mjs
// Unit tests for SMART Health Cards (shc:/), SMART Health Links (shlink:/),
// AES-256-GCM JWE envelope, and Post-Quantum QR capacity guard.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const SHL = require('../../../../imports/lib/SmartHealthLinks.js');

test('AES-256-GCM JWE encrypt/decrypt round-trip and tamper detection', () => {
  const key = SHL.generateShlKey();
  assert.equal(Buffer.from(key, 'base64url').length, 32);

  const plaintext = JSON.stringify({ verifiableCredential: ['eyJhbGciOiJNTCO0NCJ9.abc.sig'] });
  const jwe = SHL.encryptShlPayload(plaintext, key, 'application/smart-health-card');
  assert.equal(jwe.split('.').length, 5);
  assert.equal(jwe.split('.')[1], ''); // alg=dir has empty encrypted key

  const decrypted = SHL.decryptShlPayload(jwe, key);
  assert.equal(decrypted.plaintext, plaintext);
  assert.equal(decrypted.header.alg, 'dir');
  assert.equal(decrypted.header.enc, 'A256GCM');
  assert.equal(decrypted.header.cty, 'application/smart-health-card');

  // Wrong key must fail GCM authentication
  const wrongKey = SHL.generateShlKey();
  assert.throws(() => SHL.decryptShlPayload(jwe, wrongKey));

  // Tampered ciphertext must fail GCM authentication
  const parts = jwe.split('.');
  const flipped = Buffer.from(parts[3], 'base64url');
  flipped[0] ^= 0xff;
  parts[3] = flipped.toString('base64url');
  assert.throws(() => SHL.decryptShlPayload(parts.join('.'), key));
});

test('shlink:/ URI encode/decode round-trip stays compact for easy QR scanning', () => {
  const key = SHL.generateShlKey();
  const payload = {
    url: 'https://care-commons.app/api/shl/abc123def456',
    key,
    exp: 1800000000,
    label: 'Camila Maria Lopez — Health Summary',
    v: 1
  };
  const uri = SHL.encodeShlinkUri(payload);
  assert.ok(uri.startsWith('shlink:/'));
  assert.ok(uri.length < 300, 'shlink:/ URI should remain compact (<300 bytes) for low-density QR');

  const decoded = SHL.decodeShlinkUri(uri);
  assert.deepEqual(decoded, payload);

  // Also works when embedded in a viewer URL fragment
  const viewerUri = SHL.encodeShlinkUri(payload, 'https://lab.smarthealth.cards/viewer');
  assert.ok(viewerUri.startsWith('https://lab.smarthealth.cards/viewer#shlink:/'));
  assert.deepEqual(SHL.decodeShlinkUri(viewerUri), payload);
});

test('shc:/ numeric encoding/decoding handles single-chunk and multi-chunk JWS', () => {
  const shortJws = 'eyJ6aXAiOiJERUYiLCJhbGciOiJFUzI1NiJ9.eJwDAAAAAAE.abcdef123456-_';
  const single = SHL.encodeShcToNumeric(shortJws);
  assert.equal(single.length, 1);
  assert.match(single[0], /^shc:\/\d+$/);
  assert.equal(SHL.decodeShcFromNumeric(single), shortJws);

  // Large PQC-sized JWS (~4,800 chars, e.g. ML-DSA-65) splits into multi-chunk shc:/i/N/...
  const largeJws = 'eyJ6aXAiOiJERUYiLCJhbGciOiJNTC1EU0EtNjUifQ.' + 'A'.repeat(400) + '.' + 'B'.repeat(4412);
  const chunks = SHL.encodeShcToNumeric(largeJws);
  assert.ok(chunks.length > 1);
  assert.match(chunks[0], /^shc:\/1\/\d+\/\d+$/);
  // Decodes even if chunks are scanned out of order
  assert.equal(SHL.decodeShcFromNumeric(chunks.slice().reverse()), largeJws);
});

test('assessQrCapacity: ES256 compact card fits single QR; ML-DSA-65/87 recommends shlink:/', () => {
  const classicJws = 'eyJhbGciOiJFUzI1NiJ9.' + 'a'.repeat(500) + '.' + 'b'.repeat(86);
  const classicCheck = SHL.assessQrCapacity(classicJws, 'ES256');
  assert.equal(classicCheck.fitsSingleQr, true);
  assert.equal(classicCheck.recommendedTransport, 'shc');

  // ML-DSA-65 signature is 3,309 bytes (~4,412 base64url chars) -> exceeds hard QR ceiling (2,879 B)
  const mlDsa65Jws = 'eyJhbGciOiJNTC1EU0EtNjUifQ.' + 'a'.repeat(400) + '.' + 'b'.repeat(4412);
  const pqcCheck = SHL.assessQrCapacity(mlDsa65Jws, 'ML-DSA-65');
  assert.equal(pqcCheck.fitsSingleQr, false);
  assert.equal(pqcCheck.exceedsHardQrLimit, true);
  assert.equal(pqcCheck.recommendedTransport, 'shlink');
  assert.match(pqcCheck.reason, /ML-DSA-65/);
  assert.match(pqcCheck.reason, /3309/);
});

test('deflatePayload / inflatePayload round-trip matches VC FHIR Bundle structure', () => {
  const vc = SHL.buildVerifiableCredentialPayload({
    issuer: 'https://care-commons.app',
    nbf: 1700000000,
    fhirBundle: { resourceType: 'Bundle', type: 'collection', entry: [] }
  });
  const compressed = SHL.deflatePayload(vc);
  const restored = SHL.inflatePayload(compressed);
  assert.deepEqual(restored, vc);
});
