// tests/unit/server/lib/auditEventSignature.test.mjs
//
// AuditEvent tamper-evidence signatures: RSA-SHA256 as before, or ML-DSA when
// the flow is switched; signatures made either way keep verifying, including
// RSA signatures made before the switch.

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { signCanonical, verifyCanonical, signatureFormat } = require('../../../../server/lib/auditEventSignature.js');
const { exportPublicJwk, decodeJwt } = require('../../../../server/lib/TokenSigner.js');

const CANONICAL = JSON.stringify({ typeCode: 'rest', action: 'R', recorded: '2026-12-03T12:00:00.000Z', agentWhoReference: 'User/u1', patientReference: 'Patient/p1', entityWhatReference: 'Observation/o1' });
const TAMPERED = CANONICAL.replace('Patient/p1', 'Patient/p2');

const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
const RSA_KEY_ID = crypto.createHash('sha256').update(crypto.createPublicKey(rsa.publicKey).export({ type: 'spki', format: 'der' })).digest('hex');
const pq = crypto.generateKeyPairSync('ml-dsa-87');
const pqJwk = exportPublicJwk(pq.privateKey);
const mlDsaKey = { purpose: 'auditEvent', algorithm: 'ML-DSA-87', kid: pqJwk.kid, privateKey: pq.privateKey, publicJwk: pqJwk };

function resolveRsaPublicKey(keyId) {
  if (keyId !== RSA_KEY_ID) { throw new Error('unknown key id'); }
  return crypto.createPublicKey(rsa.publicKey);
}
// exactly what the signer produced before this change
function legacyRsaSignature(canonical) {
  return crypto.sign('sha256', Buffer.from(canonical, 'utf8'), crypto.createPrivateKey(rsa.privateKey)).toString('base64');
}
const verifyWith = function(extra) {
  return Object.assign({ canonical: CANONICAL, resolveRsaPublicKey: resolveRsaPublicKey, mlDsaPublicJwks: [pqJwk] }, extra);
};

test('RS256 (the default): the signature is the same kind as before', function() {
  const signed = signCanonical({ canonical: CANONICAL, algorithm: 'RS256', rsaPrivateKeyPem: rsa.privateKey, rsaKeyId: RSA_KEY_ID });
  assert.equal(signed.keyId, RSA_KEY_ID);
  assert.equal(signed.algorithm, 'RS256');
  assert.equal(signatureFormat(signed.signature), 'rsa-sha256');
  assert.equal(Buffer.from(signed.signature, 'base64').length, 256);
  // verifiable by the old method, byte for byte
  assert.equal(crypto.verify('sha256', Buffer.from(CANONICAL, 'utf8'), crypto.createPublicKey(rsa.publicKey), Buffer.from(signed.signature, 'base64')), true);
  assert.equal(verifyCanonical(verifyWith({ signature: signed.signature, keyId: signed.keyId })), true);
});

test('an RSA signature made before this change still verifies', function() {
  assert.equal(verifyCanonical(verifyWith({ signature: legacyRsaSignature(CANONICAL), keyId: RSA_KEY_ID })), true);
  // ... also when the server has no ML-DSA key at all
  assert.equal(verifyCanonical({ canonical: CANONICAL, signature: legacyRsaSignature(CANONICAL), keyId: RSA_KEY_ID, resolveRsaPublicKey: resolveRsaPublicKey }), true);
});

test('ML-DSA: the signature is a compact JWS from the token module, keyed by the AKP thumbprint', function() {
  const signed = signCanonical({ canonical: CANONICAL, algorithm: 'ML-DSA-87', mlDsaKey: mlDsaKey });
  assert.equal(signed.keyId, pqJwk.kid);
  assert.equal(signed.algorithm, 'ML-DSA-87');
  assert.equal(signatureFormat(signed.signature), 'ml-dsa-jws');
  const decoded = decodeJwt(signed.signature, { complete: true });
  assert.deepEqual(decoded.header, { alg: 'ML-DSA-87', kid: pqJwk.kid });
  assert.equal(Buffer.from(signed.signature.split('.')[2], 'base64url').length, 4627);
  assert.equal(verifyCanonical(verifyWith({ signature: signed.signature, keyId: signed.keyId })), true);
});

test('switch and switch back: events signed under each algorithm verify side by side', function() {
  const first = signCanonical({ canonical: CANONICAL, algorithm: 'RS256', rsaPrivateKeyPem: rsa.privateKey, rsaKeyId: RSA_KEY_ID });
  const second = signCanonical({ canonical: CANONICAL, algorithm: 'ML-DSA-87', mlDsaKey: mlDsaKey });
  const third = signCanonical({ canonical: CANONICAL, algorithm: 'RS256', rsaPrivateKeyPem: rsa.privateKey, rsaKeyId: RSA_KEY_ID });
  for (const signed of [first, second, third]) {
    assert.equal(verifyCanonical(verifyWith({ signature: signed.signature, keyId: signed.keyId })), true);
  }
  assert.equal(signatureFormat(third.signature), 'rsa-sha256');
});

test('a changed event fails verification, under either algorithm', function() {
  const rsaSigned = signCanonical({ canonical: CANONICAL, algorithm: 'RS256', rsaPrivateKeyPem: rsa.privateKey, rsaKeyId: RSA_KEY_ID });
  const pqSigned = signCanonical({ canonical: CANONICAL, algorithm: 'ML-DSA-87', mlDsaKey: mlDsaKey });
  assert.equal(verifyCanonical(verifyWith({ canonical: TAMPERED, signature: rsaSigned.signature, keyId: rsaSigned.keyId })), false);
  assert.equal(verifyCanonical(verifyWith({ canonical: TAMPERED, signature: pqSigned.signature, keyId: pqSigned.keyId })), false);
});

test('ML-DSA signatures: forgeries and mix-ups are refused', async function(t) {
  const signed = signCanonical({ canonical: CANONICAL, algorithm: 'ML-DSA-87', mlDsaKey: mlDsaKey });

  await t.test('a valid signature over a different event, moved onto this one', function() {
    const other = signCanonical({ canonical: TAMPERED, algorithm: 'ML-DSA-87', mlDsaKey: mlDsaKey });
    assert.equal(verifyCanonical(verifyWith({ signature: other.signature, keyId: other.keyId })), false);
  });

  await t.test('signed by an ML-DSA key the server does not know', function() {
    const stranger = crypto.generateKeyPairSync('ml-dsa-87');
    const strangerJwk = exportPublicJwk(stranger.privateKey);
    const forged = signCanonical({ canonical: CANONICAL, algorithm: 'ML-DSA-87', mlDsaKey: { algorithm: 'ML-DSA-87', kid: strangerJwk.kid, privateKey: stranger.privateKey, publicJwk: strangerJwk } });
    assert.equal(verifyCanonical(verifyWith({ signature: forged.signature, keyId: forged.keyId })), false);
    // ... also when it claims the known key's id
    assert.equal(verifyCanonical(verifyWith({ signature: forged.signature, keyId: pqJwk.kid })), false);
  });

  await t.test('the key id beside the signature must be the key that signed', function() {
    assert.equal(verifyCanonical(verifyWith({ signature: signed.signature, keyId: RSA_KEY_ID })), false);
    assert.equal(verifyCanonical(verifyWith({ signature: signed.signature, keyId: 'something-else' })), false);
  });

  await t.test('a retired ML-DSA public key still verifies its old signatures', function() {
    const current = crypto.generateKeyPairSync('ml-dsa-87');
    const currentJwk = exportPublicJwk(current.privateKey);
    assert.equal(verifyCanonical({ canonical: CANONICAL, signature: signed.signature, keyId: signed.keyId, resolveRsaPublicKey: resolveRsaPublicKey, mlDsaPublicJwks: [currentJwk, pqJwk] }), true);
    assert.equal(verifyCanonical({ canonical: CANONICAL, signature: signed.signature, keyId: signed.keyId, resolveRsaPublicKey: resolveRsaPublicKey, mlDsaPublicJwks: [currentJwk] }), false);
  });

  await t.test('with no ML-DSA keys known, an ML-DSA signature does not verify', function() {
    assert.equal(verifyCanonical({ canonical: CANONICAL, signature: signed.signature, keyId: signed.keyId, resolveRsaPublicKey: resolveRsaPublicKey }), false);
  });
});

test('signing refuses an impossible request instead of producing something', function() {
  assert.throws(function() { signCanonical({ canonical: CANONICAL, algorithm: 'ML-DSA-87' }); }, /ML-DSA key/);
  assert.throws(function() { signCanonical({ canonical: CANONICAL, algorithm: 'ML-DSA-65', mlDsaKey: mlDsaKey }); }, /ML-DSA-87/);
  assert.throws(function() { signCanonical({ canonical: CANONICAL, algorithm: 'RS256' }); }, /RSA/);
  assert.throws(function() { signCanonical({ canonical: CANONICAL, algorithm: 'HS256', rsaPrivateKeyPem: rsa.privateKey, rsaKeyId: RSA_KEY_ID }); }, /algorithm/);
  assert.throws(function() { signCanonical({ canonical: 42, algorithm: 'RS256', rsaPrivateKeyPem: rsa.privateKey, rsaKeyId: RSA_KEY_ID }); });
});

test('verification never throws', function() {
  assert.equal(verifyCanonical(undefined), false);
  assert.equal(verifyCanonical({ canonical: CANONICAL }), false);
  assert.equal(verifyCanonical(verifyWith({ signature: 'not base64 !!', keyId: RSA_KEY_ID })), false);
  assert.equal(verifyCanonical(verifyWith({ signature: 'a.b.c', keyId: pqJwk.kid })), false);
  assert.equal(verifyCanonical(verifyWith({ signature: legacyRsaSignature(CANONICAL), keyId: 'unknown-rsa-key' })), false);
  assert.equal(verifyCanonical({ canonical: CANONICAL, signature: legacyRsaSignature(CANONICAL), keyId: RSA_KEY_ID }), false);
});
