// tests/unit/server/lib/provenanceSigning.test.mjs
//
// Provenance signatures: RS256 as before, or ML-DSA when the provenance flow
// is switched; both verify, and RS256 Provenances made before keep verifying.

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const jwt = require('jsonwebtoken');
const { signProvenanceToken, verifyProvenanceSignature, trustedProvenanceKeys, payloadInsertTarget, PROVENANCE_ALGORITHMS } = require('../../../../server/lib/provenanceVerification.js');
const { exportPublicJwk, decodeJwt } = require('../../../../server/lib/TokenSigner.js');

const RECORD = { resourceType: 'Organization', id: 'org-1', name: 'Example Clinic' };
const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
const pq = crypto.generateKeyPairSync('ml-dsa-87');
const pqJwk = exportPublicJwk(pq.privateKey);
const mlDsaKey = { purpose: 'provenance', algorithm: 'ML-DSA-87', kid: pqJwk.kid, privateKey: pq.privateKey, publicJwk: pqJwk };
const settings = { x509: { publicKey: rsa.publicKey } };

function provenanceWith(token) {
  return { resourceType: 'Provenance', signature: [{ data: token }] };
}

test('RS256 stays in the verifier', function() {
  assert.ok(PROVENANCE_ALGORITHMS.includes('RS256'));
});

test('RS256 (the default): same token as before, verifies', function() {
  const token = signProvenanceToken({ record: RECORD, algorithm: 'RS256', rsaPrivateKeyPem: rsa.privateKey });
  assert.equal(decodeJwt(token, { complete: true }).header.alg, 'RS256');
  const check = verifyProvenanceSignature(provenanceWith(token), trustedProvenanceKeys(settings, pqJwk));
  assert.equal(check.verified, true);
  assert.deepEqual({ resourceType: check.payload.resourceType, id: check.payload.id, name: check.payload.name }, RECORD);
});

test('a Provenance signed the old way (jsonwebtoken, RS256) still verifies, with or without an ML-DSA key', function() {
  const legacy = jwt.sign(JSON.stringify(RECORD), rsa.privateKey, { algorithm: 'RS256' });
  assert.equal(verifyProvenanceSignature(provenanceWith(legacy), trustedProvenanceKeys(settings, pqJwk)).verified, true);
  assert.equal(verifyProvenanceSignature(provenanceWith(legacy), trustedProvenanceKeys(settings)).verified, true);
});

test('ML-DSA: signed with the provenance key, verifies, payload usable', function() {
  const token = signProvenanceToken({ record: RECORD, algorithm: 'ML-DSA-87', mlDsaKey: mlDsaKey });
  assert.deepEqual(decodeJwt(token, { complete: true }).header, { alg: 'ML-DSA-87', kid: pqJwk.kid });
  const check = verifyProvenanceSignature(provenanceWith(token), trustedProvenanceKeys(settings, pqJwk));
  assert.equal(check.verified, true);
  assert.equal(payloadInsertTarget(check.payload), 'Organization');
  // a server with only the ML-DSA key
  assert.equal(verifyProvenanceSignature(provenanceWith(token), trustedProvenanceKeys({}, pqJwk)).verified, true);
});

test('switch and switch back: all three verify', function() {
  const keys = trustedProvenanceKeys(settings, pqJwk);
  const tokens = [
    signProvenanceToken({ record: RECORD, algorithm: 'RS256', rsaPrivateKeyPem: rsa.privateKey }),
    signProvenanceToken({ record: RECORD, algorithm: 'ML-DSA-87', mlDsaKey: mlDsaKey }),
    signProvenanceToken({ record: RECORD, algorithm: 'RS256', rsaPrivateKeyPem: rsa.privateKey })
  ];
  for (const token of tokens) {
    assert.equal(verifyProvenanceSignature(provenanceWith(token), keys).verified, true);
  }
});

test('ML-DSA Provenances that must not verify', async function(t) {
  const token = signProvenanceToken({ record: RECORD, algorithm: 'ML-DSA-87', mlDsaKey: mlDsaKey });

  await t.test('no ML-DSA key is trusted', function() {
    assert.equal(verifyProvenanceSignature(provenanceWith(token), trustedProvenanceKeys(settings)).verified, false);
  });

  await t.test('signed by an untrusted ML-DSA key, even claiming the trusted kid', function() {
    const stranger = crypto.generateKeyPairSync('ml-dsa-87');
    const forged = signProvenanceToken({ record: RECORD, algorithm: 'ML-DSA-87', mlDsaKey: { algorithm: 'ML-DSA-87', kid: pqJwk.kid, privateKey: stranger.privateKey } });
    assert.equal(verifyProvenanceSignature(provenanceWith(forged), trustedProvenanceKeys(settings, pqJwk)).verified, false);
  });

  await t.test('a tampered payload', function() {
    const parts = token.split('.');
    parts[1] = Buffer.from(JSON.stringify(Object.assign({}, RECORD, { name: 'Other' }))).toString('base64url');
    assert.equal(verifyProvenanceSignature(provenanceWith(parts.join('.')), trustedProvenanceKeys(settings, pqJwk)).verified, false);
  });

  await t.test('a trusted key of another parameter set', function() {
    const other = exportPublicJwk(crypto.generateKeyPairSync('ml-dsa-65').privateKey);
    assert.equal(verifyProvenanceSignature(provenanceWith(token), trustedProvenanceKeys({}, other)).verified, false);
  });
});

test('trusted keys: partner AKP public JWKs from settings are accepted; private or malformed ones are not', function() {
  const partner = crypto.generateKeyPairSync('ml-dsa-65');
  const partnerJwk = exportPublicJwk(partner.privateKey);
  const withPartner = { fhir: { provenanceTrustedPublicKeys: [partnerJwk, Object.assign({}, partnerJwk, { priv: 'x' }), { kty: 'AKP', alg: 'ML-DSA-65' }, { kty: 'RSA' }, 7] } };
  const keys = trustedProvenanceKeys(withPartner);
  assert.equal(keys.length, 1);
  const token = signProvenanceToken({ record: RECORD, algorithm: 'ML-DSA-65', mlDsaKey: { algorithm: 'ML-DSA-65', kid: partnerJwk.kid, privateKey: partner.privateKey } });
  assert.equal(verifyProvenanceSignature(provenanceWith(token), keys).verified, true);
  // the same key listed twice is one key
  assert.equal(trustedProvenanceKeys(withPartner, partnerJwk).length, 1);
});

test('signing refuses an impossible request', function() {
  assert.throws(function() { signProvenanceToken({ record: RECORD, algorithm: 'ML-DSA-87' }); }, /ML-DSA key/);
  assert.throws(function() { signProvenanceToken({ record: RECORD, algorithm: 'ML-DSA-65', mlDsaKey: mlDsaKey }); }, /ML-DSA-87/);
  assert.throws(function() { signProvenanceToken({ record: RECORD, algorithm: 'RS256' }); }, /RSA/);
  assert.throws(function() { signProvenanceToken({ record: RECORD, algorithm: 'HS256', rsaPrivateKeyPem: rsa.privateKey }); }, /algorithm/);
});
