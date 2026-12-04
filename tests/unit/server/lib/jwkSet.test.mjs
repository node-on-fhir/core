// tests/unit/server/lib/jwkSet.test.mjs
//
// The published JWK Set: the existing keys, plus the server's public ML-DSA
// keys, and never a private member.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { generateKeyPairSync } from 'node:crypto';

const require = createRequire(import.meta.url);
const { PRIVATE_JWK_MEMBERS, buildJwkSet } = require('../../../../server/lib/jwkSet.js');
const { exportPublicJwk } = require('../../../../server/lib/TokenSigner.js');

const RSA = { kty: 'RSA', use: 'sig', kid: 'honeycomb-signing-key-001', alg: 'RS256', n: 'sXch', e: 'AQAB' };
const mlDsaKeys = generateKeyPairSync('ml-dsa-87');
const AKP = exportPublicJwk(mlDsaKeys.privateKey);
const AKP_2 = exportPublicJwk(generateKeyPairSync('ml-dsa-65').privateKey);

test('the ML-DSA keys are published beside the RSA key', function() {
  const set = buildJwkSet({ classicKeys: [RSA], mlDsaPublicJwks: [AKP, AKP_2] });
  assert.deepEqual(set.keys.map(function(key) { return key.kty + ' ' + key.alg; }), ['RSA RS256', 'AKP ML-DSA-87', 'AKP ML-DSA-65']);
  assert.deepEqual(set.keys[0], RSA);
  assert.deepEqual(set.keys[1], AKP);
  // what contract check 18 looks for
  const akp = set.keys.filter(function(key) { return key.kty === 'AKP'; });
  assert.ok(akp.length > 0 && akp.every(function(key) { return /^ML-DSA-/.test(key.alg) && key.pub && !('priv' in key); }));
  assert.ok(set.keys.some(function(key) { return key.kty === 'RSA'; }));
});

test('with no ML-DSA keys the set is the classic keys, unchanged', function() {
  assert.deepEqual(buildJwkSet({ classicKeys: [RSA], mlDsaPublicJwks: [] }), { keys: [RSA] });
  assert.deepEqual(buildJwkSet({ classicKeys: [RSA] }), { keys: [RSA] });
});

test('with only ML-DSA keys, or nothing, the set is still well formed', function() {
  assert.deepEqual(buildJwkSet({ classicKeys: [], mlDsaPublicJwks: [AKP] }), { keys: [AKP] });
  assert.deepEqual(buildJwkSet({}), { keys: [] });
  assert.deepEqual(buildJwkSet(undefined), { keys: [] });
});

test('a private member never leaves, whatever was passed in', function() {
  const privateAkp = mlDsaKeys.privateKey.export({ format: 'jwk' });
  const privateRsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'jwk' });
  const privateEc = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' });
  const symmetric = { kty: 'oct', k: 'c2VjcmV0', kid: 'hmac' };
  const set = buildJwkSet({ classicKeys: [Object.assign({ kid: 'r' }, privateRsa), Object.assign({ kid: 'e' }, privateEc), symmetric], mlDsaPublicJwks: [Object.assign({ kid: AKP.kid }, privateAkp)] });

  for (const key of set.keys) {
    for (const member of PRIVATE_JWK_MEMBERS) {
      assert.equal(member in key, false, key.kty + ' still has ' + member);
    }
  }
  const text = JSON.stringify(set);
  assert.equal(text.includes(privateAkp.priv), false);
  assert.equal(text.includes(privateRsa.d), false);
  assert.equal(text.includes(privateEc.d), false);
  // a symmetric key has no public part: it is dropped, not published
  assert.equal(set.keys.some(function(key) { return key.kty === 'oct'; }), false);
  // the public members survive
  assert.equal(set.keys.find(function(key) { return key.kty === 'RSA'; }).n, privateRsa.n);
  assert.equal(set.keys.find(function(key) { return key.kty === 'AKP'; }).pub, privateAkp.pub);
});

test('the same kid is published once; entries that are not keys are skipped', function() {
  const set = buildJwkSet({ classicKeys: [RSA, RSA, null, 'x', { kid: 'no-kty' }], mlDsaPublicJwks: [AKP, AKP, undefined] });
  assert.deepEqual(set.keys.map(function(key) { return key.kid; }), [RSA.kid, AKP.kid]);
});

test('the inputs are not modified', function() {
  const privateAkp = Object.assign({ kid: 'k' }, mlDsaKeys.privateKey.export({ format: 'jwk' }));
  const before = JSON.stringify(privateAkp);
  buildJwkSet({ classicKeys: [], mlDsaPublicJwks: [privateAkp] });
  assert.equal(JSON.stringify(privateAkp), before);
});
