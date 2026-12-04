// tests/unit/server/lib/clientAssertionSigning.test.mjs
//
// Outbound client assertions: which algorithm a configured target asks for,
// and that an assertion is signed with exactly that algorithm or not at all.
// The ML-DSA cases finish by handing the assertion to the server's own
// verifier, which is what the receiving node runs.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { generateKeyPairSync } from 'node:crypto';

const require = createRequire(import.meta.url);
const {
  CLIENT_ASSERTION_ALGORITHM_SETTING,
  assertionAlgorithmFor,
  buildClientAssertion
} = require('../../../../server/lib/clientAssertionSigning.js');
const tokenSigner = require('../../../../server/lib/TokenSigner.js');
const { verifyClientAssertionSignature } = require('../../../../server/lib/verifyClientAssertion.js');

const AUDIENCE = 'https://peer.example/oauth/token';

function mlDsaSigningKey(algorithm) {
  const keys = generateKeyPairSync(algorithm.toLowerCase());
  const publicJwk = tokenSigner.exportPublicJwk(keys.privateKey);
  return { purpose: 'clientAssertion', algorithm: algorithm, kid: publicJwk.kid, privateKey: keys.privateKey, publicJwk: publicJwk };
}

function rsaPem() {
  return generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
}

test('the setting name is client_assertion_signing_alg', function() {
  assert.equal(CLIENT_ASSERTION_ALGORITHM_SETTING, 'client_assertion_signing_alg');
});

test('assertionAlgorithmFor: RS256 unless the entry names an algorithm', function() {
  assert.deepEqual(assertionAlgorithmFor({ client_id: 'a' }), { algorithm: 'RS256' });
  assert.deepEqual(assertionAlgorithmFor({ client_id: 'a', client_assertion_signing_alg: 'RS256' }), { algorithm: 'RS256' });
  for (const algorithm of ['ML-DSA-44', 'ML-DSA-65', 'ML-DSA-87']) {
    assert.deepEqual(assertionAlgorithmFor({ client_id: 'a', client_assertion_signing_alg: algorithm }), { algorithm: algorithm });
  }
});

test('assertionAlgorithmFor: anything else is a problem, never a default', function() {
  for (const value of ['none', 'HS256', 'ml-dsa-87', 'ML-DSA-99', '', 87, null, ['ML-DSA-87']]) {
    const result = assertionAlgorithmFor({ client_id: 'a', client_assertion_signing_alg: value });
    assert.equal(result.algorithm, undefined, JSON.stringify(value));
    assert.equal(typeof result.problem, 'string', JSON.stringify(value));
  }
  assert.equal(typeof assertionAlgorithmFor(null).problem, 'string');
});

test('RS256: claims, header and lifetime are as before', function() {
  const built = buildClientAssertion({ clientId: 'client-1', audience: AUDIENCE, expiresIn: 120, jti: 'jti-1', algorithm: 'RS256', rsaPrivateKeyPem: rsaPem(), rsaKeyId: 'rsa-kid' });
  assert.deepEqual(built.header, { typ: 'JWT', alg: 'RS256', kid: 'rsa-kid' });
  assert.equal(built.payload.iss, 'client-1');
  assert.equal(built.payload.sub, 'client-1');
  assert.equal(built.payload.aud, AUDIENCE);
  assert.equal(built.payload.jti, 'jti-1');
  assert.equal(built.payload.exp - built.payload.iat, 120);
  const decoded = tokenSigner.decodeJwt(built.jwt, { complete: true });
  assert.equal(decoded.header.alg, 'RS256');
  assert.equal(decoded.header.kid, 'rsa-kid');
});

test('RS256 with no RSA key is refused', function() {
  assert.throws(function() {
    buildClientAssertion({ clientId: 'client-1', audience: AUDIENCE, expiresIn: 120, jti: 'j', algorithm: 'RS256' });
  }, /no RSA key/);
});

for (const algorithm of ['ML-DSA-44', 'ML-DSA-65', 'ML-DSA-87']) {
  test(algorithm + ': the assertion names the key and the receiving verifier accepts it', async function() {
    const key = mlDsaSigningKey(algorithm);
    const built = buildClientAssertion({ clientId: 'chronicle', audience: AUDIENCE, expiresIn: 120, jti: 'jti-' + algorithm, algorithm: algorithm, mlDsaKey: key });
    assert.deepEqual(built.header, { typ: 'JWT', alg: algorithm, kid: key.kid });
    const decoded = tokenSigner.decodeJwt(built.jwt, { complete: true });
    assert.equal(decoded.header.alg, algorithm);
    assert.equal(decoded.header.kid, key.kid);
    assert.equal(decoded.payload.aud, AUDIENCE);

    const result = await verifyClientAssertionSignature({ client: { _id: 'chronicle', jwks: { keys: [key.publicJwk] } }, clientAssertion: built.jwt });
    assert.equal(result.verified, true, result.reason);
    assert.equal(result.payload.iss, 'chronicle');
    assert.equal(result.payload.jti, 'jti-' + algorithm);
  });
}

test('ML-DSA: no key, or a key of another parameter set, is refused and nothing is signed with RSA instead', function() {
  const pem = rsaPem();
  assert.throws(function() {
    buildClientAssertion({ clientId: 'c', audience: AUDIENCE, expiresIn: 60, jti: 'j', algorithm: 'ML-DSA-87', rsaPrivateKeyPem: pem, rsaKeyId: 'rsa-kid' });
  }, /no ML-DSA key/);
  assert.throws(function() {
    buildClientAssertion({ clientId: 'c', audience: AUDIENCE, expiresIn: 60, jti: 'j', algorithm: 'ML-DSA-87', rsaPrivateKeyPem: pem, mlDsaKey: mlDsaSigningKey('ML-DSA-65') });
  }, /ML-DSA-65, not ML-DSA-87/);
});

test('an ML-DSA target does not accept a caller-supplied key', function() {
  assert.throws(function() {
    buildClientAssertion({ clientId: 'c', audience: AUDIENCE, expiresIn: 60, jti: 'j', algorithm: 'ML-DSA-87', mlDsaKey: mlDsaSigningKey('ML-DSA-87'), callerSuppliedKey: true });
  }, /caller-supplied key/);
});

test('an unsupported algorithm is refused', function() {
  for (const algorithm of ['none', 'HS256', undefined]) {
    assert.throws(function() {
      buildClientAssertion({ clientId: 'c', audience: AUDIENCE, expiresIn: 60, jti: 'j', algorithm: algorithm, rsaPrivateKeyPem: rsaPem() });
    }, /unsupported client assertion algorithm/);
  }
});

test('an ML-DSA-87 assertion signed by one key does not verify against another client key', async function() {
  const signer = mlDsaSigningKey('ML-DSA-87');
  const registered = mlDsaSigningKey('ML-DSA-87');
  const built = buildClientAssertion({ clientId: 'chronicle', audience: AUDIENCE, expiresIn: 120, jti: 'j', algorithm: 'ML-DSA-87', mlDsaKey: signer });
  const result = await verifyClientAssertionSignature({ client: { _id: 'chronicle', jwks: { keys: [registered.publicJwk] } }, clientAssertion: built.jwt });
  assert.equal(result.verified, false);
});
