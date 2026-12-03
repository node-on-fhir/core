// tests/unit/server/lib/TokenSigner.test.mjs
//
// The token module. Keys are generated for the test run.
// Run with the app's own Node:  meteor node --test <this file>

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { generateKeyPairSync } from 'node:crypto';

const require = createRequire(import.meta.url);
const jwt = require('jsonwebtoken');
const { signJwt, verifyJwt, decodeJwt } = require('../../../../server/lib/TokenSigner.js');

const rsa = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
const otherRsa = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
const SECRET = 'a-shared-secret-used-only-in-this-test-0123456789';

test('classic algorithms: tokens are exactly what jsonwebtoken produces and accepts', async function(t) {
  await t.test('RS256: an existing RS256 token still verifies, and a new one verifies with jsonwebtoken', function() {
    const existing = jwt.sign({ sub: 'user-1' }, rsa.privateKey, { algorithm: 'RS256' });
    assert.equal(verifyJwt(existing, rsa.publicKey, { algorithms: ['RS256'] }).sub, 'user-1');

    const fresh = signJwt({ sub: 'user-2' }, rsa.privateKey, { algorithm: 'RS256' });
    assert.equal(jwt.verify(fresh, rsa.publicKey, { algorithms: ['RS256'] }).sub, 'user-2');
    assert.equal(decodeJwt(fresh, { complete: true }).header.alg, 'RS256');
  });

  await t.test('RS384 with a key id and header fields', function() {
    const token = signJwt({ iss: 'c', sub: 'c' }, rsa.privateKey, { algorithm: 'RS384', header: { typ: 'JWT', kid: 'key-1', x5c: ['MIIB'] } });
    const decoded = decodeJwt(token, { complete: true });
    assert.deepEqual({ alg: decoded.header.alg, kid: decoded.header.kid, x5c: decoded.header.x5c }, { alg: 'RS384', kid: 'key-1', x5c: ['MIIB'] });
    assert.equal(verifyJwt(token, rsa.publicKey, { algorithms: ['RS384'] }).iss, 'c');
  });

  await t.test('no algorithm given: HS256, as the session-token call sites expect', function() {
    const token = signJwt({ userId: 'u1' }, SECRET, { expiresIn: '1h' });
    assert.equal(decodeJwt(token, { complete: true }).header.alg, 'HS256');
    const payload = verifyJwt(token, SECRET, { algorithms: ['HS256'] });
    assert.equal(payload.userId, 'u1');
    assert.ok(payload.exp > payload.iat);
  });

  await t.test('a string payload (the Provenance signer signs JSON text)', function() {
    const token = signJwt(JSON.stringify({ resourceType: 'Organization', id: 'o1' }), rsa.privateKey, { algorithm: 'RS256' });
    assert.deepEqual(JSON.parse(JSON.stringify(verifyJwt(token, rsa.publicKey, { algorithms: ['RS256'] }))), { resourceType: 'Organization', id: 'o1' });
  });
});

test('verification failures', async function(t) {
  const token = signJwt({ sub: 'user-1' }, rsa.privateKey, { algorithm: 'RS256' });

  await t.test('wrong key', function() {
    assert.throws(function() { verifyJwt(token, otherRsa.publicKey, { algorithms: ['RS256'] }); }, /invalid signature/);
  });

  await t.test('tampered payload', function() {
    const parts = token.split('.');
    parts[1] = Buffer.from(JSON.stringify({ sub: 'admin' })).toString('base64url');
    assert.throws(function() { verifyJwt(parts.join('.'), rsa.publicKey, { algorithms: ['RS256'] }); });
  });

  await t.test('algorithm not on the caller\'s list', function() {
    assert.throws(function() { verifyJwt(token, rsa.publicKey, { algorithms: ['RS384'] }); }, /invalid algorithm/);
  });

  await t.test('expired', function() {
    const expired = signJwt({ sub: 'u', exp: Math.floor(Date.now() / 1000) - 60 }, rsa.privateKey, { algorithm: 'RS256' });
    assert.throws(function() { verifyJwt(expired, rsa.publicKey, { algorithms: ['RS256'] }); }, /jwt expired/);
  });

  await t.test('HS256 token keyed with the RSA public key is refused by an RS256 verifier', function() {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const body = Buffer.from(JSON.stringify({ sub: 'admin' })).toString('base64url');
    const mac = require('node:crypto').createHmac('sha256', rsa.publicKey).update(header + '.' + body).digest('base64url');
    assert.throws(function() { verifyJwt(header + '.' + body + '.' + mac, rsa.publicKey, { algorithms: ['RS256'] }); });
  });
});

test('a verifier must name its algorithms', async function(t) {
  const token = signJwt({ sub: 'user-1' }, rsa.privateKey, { algorithm: 'RS256' });

  await t.test('no options, no list, an empty list, or "none" all throw', function() {
    for (const options of [undefined, {}, { algorithms: [] }, { algorithms: 'RS256' }, { algorithms: ['none'] }, { algorithms: ['RS256', 'NONE'] }, { algorithms: [''] }]) {
      assert.throws(function() { verifyJwt(token, rsa.publicKey, options); }, /requires options.algorithms/, JSON.stringify(options));
    }
  });

  await t.test('with a callback the same refusal arrives through the callback', function(_, done) {
    verifyJwt(token, rsa.publicKey, {}, function(error, payload) {
      assert.match(error.message, /requires options.algorithms/);
      assert.equal(payload, undefined);
      done();
    });
  });

  await t.test('the callback form verifies', function(_, done) {
    verifyJwt(token, rsa.publicKey, { algorithms: ['RS256'] }, function(error, payload) {
      assert.equal(error, null);
      assert.equal(payload.sub, 'user-1');
      done();
    });
  });
});

test('decodeJwt reads without verifying', function() {
  const token = signJwt({ sub: 'user-1' }, rsa.privateKey, { algorithm: 'RS256', keyid: 'k1' });
  assert.equal(decodeJwt(token).sub, 'user-1');
  assert.equal(decodeJwt(token, { complete: true }).header.kid, 'k1');
  assert.equal(decodeJwt('not-a-token'), null);
});
