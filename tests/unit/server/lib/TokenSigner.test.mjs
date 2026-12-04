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

// --- 3.3: ML-DSA (FIPS 204) signatures, JOSE algorithm names from RFC 9964

const { ML_DSA_ALGORITHMS } = require('../../../../server/lib/TokenSigner.js');
const { generateKeyPairSync: generateKeys, createHmac } = require('node:crypto');
const jose = await import('jose');

const mlDsa = {};
for (const alg of ['ML-DSA-44', 'ML-DSA-65', 'ML-DSA-87']) {
  mlDsa[alg] = generateKeys(alg.toLowerCase());
}
const SIGNATURE_BYTES = { 'ML-DSA-44': 2420, 'ML-DSA-65': 3309, 'ML-DSA-87': 4627 };

test('ML-DSA algorithm names', function() {
  assert.deepEqual(ML_DSA_ALGORITHMS, ['ML-DSA-44', 'ML-DSA-65', 'ML-DSA-87']);
});

for (const alg of ['ML-DSA-44', 'ML-DSA-65', 'ML-DSA-87']) {
  test(alg + ' round trip: sign, then verify', async function(t) {
    const keys = mlDsa[alg];
    const token = signJwt({ sub: 'user-1', scope: 'system/*.read' }, keys.privateKey, { algorithm: alg, keyid: 'key-' + alg });

    await t.test('compact JWS with the right header and signature size', function() {
      const parts = token.split('.');
      assert.equal(parts.length, 3);
      const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString());
      assert.deepEqual(header, { alg: alg, typ: 'JWT', kid: 'key-' + alg });
      assert.equal(Buffer.from(parts[2], 'base64url').length, SIGNATURE_BYTES[alg]);
      assert.equal(/[+/=]/.test(token), false, 'base64url without padding');
    });

    await t.test('verifies with the public key', function() {
      const payload = verifyJwt(token, keys.publicKey, { algorithms: [alg] });
      assert.equal(payload.sub, 'user-1');
      assert.equal(payload.scope, 'system/*.read');
      assert.equal(typeof payload.iat, 'number');
    });

    await t.test('keys given as PEM and as JWK work too', function() {
      const privatePem = keys.privateKey.export({ type: 'pkcs8', format: 'pem' });
      const publicPem = keys.publicKey.export({ type: 'spki', format: 'pem' });
      const publicJwk = keys.publicKey.export({ format: 'jwk' });
      const fromPem = signJwt({ sub: 'pem' }, privatePem, { algorithm: alg });
      assert.equal(verifyJwt(fromPem, publicPem, { algorithms: [alg] }).sub, 'pem');
      assert.equal(verifyJwt(fromPem, publicJwk, { algorithms: [alg] }).sub, 'pem');
      const fromJwk = signJwt({ sub: 'jwk' }, keys.privateKey.export({ format: 'jwk' }), { algorithm: alg });
      assert.equal(verifyJwt(fromJwk, keys.publicKey, { algorithms: [alg] }).sub, 'jwk');
    });

    await t.test('interoperates with jose in both directions', async function() {
      const josePublic = await jose.importJWK(keys.publicKey.export({ format: 'jwk' }), alg);
      const verified = await jose.jwtVerify(token, josePublic, { algorithms: [alg] });
      assert.equal(verified.payload.sub, 'user-1');
      assert.equal(verified.protectedHeader.alg, alg);

      const josePrivate = await jose.importJWK(keys.privateKey.export({ format: 'jwk' }), alg);
      const fromJose = await new jose.SignJWT({ sub: 'made-by-jose' }).setProtectedHeader({ alg: alg, typ: 'JWT' }).setIssuedAt().sign(josePrivate);
      assert.equal(verifyJwt(fromJose, keys.publicKey, { algorithms: [alg] }).sub, 'made-by-jose');
    });
  });
}

test('ML-DSA: a tampered token is rejected', async function(t) {
  const keys = mlDsa['ML-DSA-65'];
  const token = signJwt({ sub: 'user-1', role: 'user' }, keys.privateKey, { algorithm: 'ML-DSA-65' });
  const [header, payload, signature] = token.split('.');

  await t.test('tampered signature', function() {
    const bytes = Buffer.from(signature, 'base64url');
    bytes[100] = bytes[100] ^ 0x01;
    assert.throws(function() { verifyJwt(header + '.' + payload + '.' + bytes.toString('base64url'), keys.publicKey, { algorithms: ['ML-DSA-65'] }); }, /invalid signature/);
  });

  await t.test('tampered payload', function() {
    const forged = Buffer.from(JSON.stringify({ sub: 'user-1', role: 'admin' })).toString('base64url');
    assert.throws(function() { verifyJwt(header + '.' + forged + '.' + signature, keys.publicKey, { algorithms: ['ML-DSA-65'] }); }, /invalid signature/);
  });

  await t.test('tampered header', function() {
    const forged = Buffer.from(JSON.stringify({ alg: 'ML-DSA-65', typ: 'JWT', kid: 'other' })).toString('base64url');
    assert.throws(function() { verifyJwt(forged + '.' + payload + '.' + signature, keys.publicKey, { algorithms: ['ML-DSA-65'] }); }, /invalid signature/);
  });

  await t.test('truncated or empty signature, and a malformed token', function() {
    assert.throws(function() { verifyJwt(header + '.' + payload + '.' + signature.slice(0, 100), keys.publicKey, { algorithms: ['ML-DSA-65'] }); });
    assert.throws(function() { verifyJwt(header + '.' + payload + '.', keys.publicKey, { algorithms: ['ML-DSA-65'] }); });
    assert.throws(function() { verifyJwt(header + '.' + payload, keys.publicKey, { algorithms: ['ML-DSA-65'] }); });
  });
});

test('ML-DSA: the wrong key is rejected', async function(t) {
  const token = signJwt({ sub: 'user-1' }, mlDsa['ML-DSA-65'].privateKey, { algorithm: 'ML-DSA-65' });

  await t.test('another ML-DSA-65 key', function() {
    const other = generateKeys('ml-dsa-65');
    assert.throws(function() { verifyJwt(token, other.publicKey, { algorithms: ['ML-DSA-65'] }); }, /invalid signature/);
  });

  await t.test('a key of another parameter set', function() {
    assert.throws(function() { verifyJwt(token, mlDsa['ML-DSA-87'].publicKey, { algorithms: ['ML-DSA-65', 'ML-DSA-87'] }); }, /key/);
  });

  await t.test('an RSA key or a shared secret', function() {
    assert.throws(function() { verifyJwt(token, rsa.publicKey, { algorithms: ['ML-DSA-65', 'RS256'] }); }, /key/);
    assert.throws(function() { verifyJwt(token, SECRET, { algorithms: ['ML-DSA-65', 'HS256'] }); });
  });
});

test('ML-DSA: algorithm rules', async function(t) {
  const keys = mlDsa['ML-DSA-65'];
  const token = signJwt({ sub: 'user-1' }, keys.privateKey, { algorithm: 'ML-DSA-65' });

  await t.test('refused when the verifier does not list ML-DSA-65', function() {
    assert.throws(function() { verifyJwt(token, keys.publicKey, { algorithms: ['RS256'] }); }, /invalid algorithm/);
    assert.throws(function() { verifyJwt(token, keys.publicKey, { algorithms: ['ML-DSA-87'] }); }, /invalid algorithm/);
  });

  await t.test('a verifier may accept both families: an RS256 token still verifies', function() {
    const classic = signJwt({ sub: 'rsa-user' }, rsa.privateKey, { algorithm: 'RS256' });
    assert.equal(verifyJwt(classic, rsa.publicKey, { algorithms: ['RS256', 'ML-DSA-65'] }).sub, 'rsa-user');
    assert.equal(verifyJwt(token, keys.publicKey, { algorithms: ['RS256', 'ML-DSA-65'] }).sub, 'user-1');
  });

  await t.test('a header naming ML-DSA over a classic signature does not verify', function() {
    const classic = signJwt({ sub: 'rsa-user' }, rsa.privateKey, { algorithm: 'RS256' });
    const parts = classic.split('.');
    parts[0] = Buffer.from(JSON.stringify({ alg: 'ML-DSA-65', typ: 'JWT' })).toString('base64url');
    assert.throws(function() { verifyJwt(parts.join('.'), keys.publicKey, { algorithms: ['RS256', 'ML-DSA-65'] }); });
    assert.throws(function() { verifyJwt(parts.join('.'), rsa.publicKey, { algorithms: ['RS256', 'ML-DSA-65'] }); });
  });

  await t.test('an HS256 token keyed with the ML-DSA public key is refused', function() {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const body = Buffer.from(JSON.stringify({ sub: 'admin' })).toString('base64url');
    const publicPem = keys.publicKey.export({ type: 'spki', format: 'pem' });
    const mac = createHmac('sha256', publicPem).update(header + '.' + body).digest('base64url');
    assert.throws(function() { verifyJwt(header + '.' + body + '.' + mac, publicPem, { algorithms: ['ML-DSA-65'] }); });
  });

  await t.test('signing with a key of the wrong type or parameter set throws', function() {
    assert.throws(function() { signJwt({ sub: 'x' }, rsa.privateKey, { algorithm: 'ML-DSA-65' }); }, /key/);
    assert.throws(function() { signJwt({ sub: 'x' }, mlDsa['ML-DSA-44'].privateKey, { algorithm: 'ML-DSA-65' }); }, /key/);
    assert.throws(function() { signJwt({ sub: 'x' }, keys.publicKey, { algorithm: 'ML-DSA-65' }); });
  });

  await t.test('the caller cannot change alg through the header option', function() {
    const signed = signJwt({ sub: 'x' }, keys.privateKey, { algorithm: 'ML-DSA-65', header: { alg: 'none', typ: 'JWT', x5c: ['MIIB'] } });
    const header = JSON.parse(Buffer.from(signed.split('.')[0], 'base64url').toString());
    assert.equal(header.alg, 'ML-DSA-65');
    assert.deepEqual(header.x5c, ['MIIB']);
  });
});

test('ML-DSA: claims are checked like the classic path', async function(t) {
  const keys = mlDsa['ML-DSA-44'];
  const now = Math.floor(Date.now() / 1000);

  await t.test('expiresIn sets exp; an expired token is refused', function() {
    const fresh = signJwt({ sub: 'u' }, keys.privateKey, { algorithm: 'ML-DSA-44', expiresIn: 300 });
    const payload = verifyJwt(fresh, keys.publicKey, { algorithms: ['ML-DSA-44'] });
    assert.equal(payload.exp - payload.iat, 300);
    assert.equal(verifyJwt(signJwt({ sub: 'u' }, keys.privateKey, { algorithm: 'ML-DSA-44', expiresIn: '1h' }), keys.publicKey, { algorithms: ['ML-DSA-44'] }).exp - now >= 3599, true);

    const expired = signJwt({ sub: 'u', iat: now - 600, exp: now - 60 }, keys.privateKey, { algorithm: 'ML-DSA-44' });
    assert.throws(function() { verifyJwt(expired, keys.publicKey, { algorithms: ['ML-DSA-44'] }); }, /jwt expired/);
    assert.equal(verifyJwt(expired, keys.publicKey, { algorithms: ['ML-DSA-44'], ignoreExpiration: true }).sub, 'u');
  });

  await t.test('a token not yet valid is refused', function() {
    const early = signJwt({ sub: 'u', nbf: now + 600 }, keys.privateKey, { algorithm: 'ML-DSA-44' });
    assert.throws(function() { verifyJwt(early, keys.publicKey, { algorithms: ['ML-DSA-44'] }); }, /jwt not active/);
  });

  await t.test('an unsupported signing option is an error, not silently ignored', function() {
    assert.throws(function() { signJwt({ sub: 'u' }, keys.privateKey, { algorithm: 'ML-DSA-44', expiresIn: 'soon' }); });
    assert.throws(function() { signJwt({ sub: 'u' }, keys.privateKey, { algorithm: 'ML-DSA-44', mutatePayload: true }); }, /not supported/);
  });

  await t.test('a string payload is signed as given', function() {
    const text = JSON.stringify({ resourceType: 'Organization', id: 'o1' });
    const signed = signJwt(text, keys.privateKey, { algorithm: 'ML-DSA-44' });
    assert.equal(Buffer.from(signed.split('.')[1], 'base64url').toString(), text);
    assert.deepEqual(verifyJwt(signed, keys.publicKey, { algorithms: ['ML-DSA-44'] }), { resourceType: 'Organization', id: 'o1' });
  });

  await t.test('the callback form works for ML-DSA', function(_, done) {
    const signed = signJwt({ sub: 'cb' }, keys.privateKey, { algorithm: 'ML-DSA-44' });
    verifyJwt(signed, keys.publicKey, { algorithms: ['ML-DSA-44'] }, function(error, payload) {
      assert.equal(error, null);
      assert.equal(payload.sub, 'cb');
      verifyJwt(signed, mlDsa['ML-DSA-65'].publicKey, { algorithms: ['ML-DSA-44'] }, function(secondError, secondPayload) {
        assert.ok(secondError);
        assert.equal(secondPayload, undefined);
        done();
      });
    });
  });
});

// --- 3.4: RFC 9964 test vectors (Appendix A.1, JOSE)

const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const nodeCrypto = require('node:crypto');
const rfc9964 = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/rfc9964-vectors.json'), 'utf8'));
// Every key in the RFC's examples is generated from a seed of 32 zero bytes.
const RFC_SEED = Buffer.alloc(32).toString('base64url');
const RFC_PAYLOAD = 'It’s a dangerous business, Frodo, going out your door.';

test('RFC 9964: the fixture holds the three JOSE examples', function() {
  assert.deepEqual(rfc9964.vectors.map(function(vector) { return vector.alg; }), ['ML-DSA-44', 'ML-DSA-65', 'ML-DSA-87']);
  for (const vector of rfc9964.vectors) {
    assert.equal(vector.kty, 'AKP');
    assert.equal('priv' in vector, false, 'the fixture stores no private key material');
  }
});

for (const vector of rfc9964.vectors) {
  test('RFC 9964 ' + vector.alg + ' example', async function(t) {
    const publicJwk = { kty: vector.kty, alg: vector.alg, pub: vector.pub };

    await t.test('the published JWS verifies with the published public key', function() {
      const payload = verifyJwt(vector.jws, publicJwk, { algorithms: [vector.alg] });
      assert.equal(payload, RFC_PAYLOAD);
      const header = decodeJwt(vector.jws, { complete: true }).header;
      assert.deepEqual(header, { alg: vector.alg, kid: vector.kid });
    });

    await t.test('the published JWS does not verify once a byte of it changes', function() {
      const parts = vector.jws.split('.');
      const altered = Buffer.from(parts[1], 'base64url');
      altered[0] = altered[0] ^ 0x01;
      assert.throws(function() { verifyJwt(parts[0] + '.' + altered.toString('base64url') + '.' + parts[2], publicJwk, { algorithms: [vector.alg] }); }, /invalid signature/);
      const signature = Buffer.from(parts[2], 'base64url');
      signature[signature.length - 1] = signature[signature.length - 1] ^ 0x01;
      assert.throws(function() { verifyJwt(parts[0] + '.' + parts[1] + '.' + signature.toString('base64url'), publicJwk, { algorithms: [vector.alg] }); }, /invalid signature/);
    });

    await t.test('the published JWS is refused under another parameter set\'s name', function() {
      const others = ['ML-DSA-44', 'ML-DSA-65', 'ML-DSA-87'].filter(function(name) { return name !== vector.alg; });
      assert.throws(function() { verifyJwt(vector.jws, publicJwk, { algorithms: others }); }, /invalid algorithm/);
    });

    await t.test('the all-zero seed generates the published public key', function() {
      const privateKey = nodeCrypto.createPrivateKey({ key: { kty: 'AKP', alg: vector.alg, pub: vector.pub, priv: RFC_SEED }, format: 'jwk' });
      const derived = nodeCrypto.createPublicKey(privateKey).export({ format: 'jwk' });
      assert.equal(derived.pub, vector.pub);
      assert.equal(derived.alg, vector.alg);
    });

    await t.test('a token signed here with that key verifies against the published public key, here and with jose', async function() {
      const privateJwk = { kty: 'AKP', alg: vector.alg, pub: vector.pub, priv: RFC_SEED };
      const token = signJwt(RFC_PAYLOAD, privateJwk, { algorithm: vector.alg, keyid: vector.kid });
      // same protected header and payload segments as the RFC's example
      assert.equal(token.split('.').slice(0, 2).join('.'), vector.jws.split('.').slice(0, 2).join('.'));
      assert.equal(verifyJwt(token, publicJwk, { algorithms: [vector.alg] }), RFC_PAYLOAD);
      const josePublic = await jose.importJWK(publicJwk, vector.alg);
      const verified = await jose.compactVerify(token, josePublic, { algorithms: [vector.alg] });
      assert.equal(Buffer.from(verified.payload).toString('utf8'), RFC_PAYLOAD);
    });

    await t.test('jose agrees that the published JWS verifies', async function() {
      const josePublic = await jose.importJWK(publicJwk, vector.alg);
      const verified = await jose.compactVerify(vector.jws, josePublic, { algorithms: [vector.alg] });
      assert.equal(verified.protectedHeader.kid, vector.kid);
    });

    await t.test('the kid is the RFC 7638 thumbprint of the AKP key (members alg, kty, pub)', async function() {
      const canonical = JSON.stringify({ alg: vector.alg, kty: vector.kty, pub: vector.pub });
      const thumbprint = nodeCrypto.createHash('sha256').update(canonical).digest('base64url');
      assert.equal(thumbprint, vector.kid);
      assert.equal(await jose.calculateJwkThumbprint(publicJwk), vector.kid);
    });
  });
}

// --- 3.5: AKP JWKs (RFC 9964): import, export without the private part, kid = thumbprint

const { akpThumbprint, exportPublicJwk, importMlDsaKey, mlDsaAlgorithmOf } = require('../../../../server/lib/TokenSigner.js');

test('AKP JWK: the exported JWK has no `priv`, whatever it is exported from', async function(t) {
  for (const alg of ['ML-DSA-44', 'ML-DSA-65', 'ML-DSA-87']) {
    await t.test(alg, function() {
      const keys = mlDsa[alg];
      const privateJwk = keys.privateKey.export({ format: 'jwk' });
      const privatePem = keys.privateKey.export({ type: 'pkcs8', format: 'pem' });
      assert.equal(typeof privateJwk.priv, 'string', 'the source key does have a private part');

      for (const source of [keys.privateKey, privateJwk, privatePem, keys.publicKey, keys.publicKey.export({ format: 'jwk' }), keys.publicKey.export({ type: 'spki', format: 'pem' })]) {
        const exported = exportPublicJwk(source);
        assert.deepEqual(Object.keys(exported).sort(), ['alg', 'kid', 'kty', 'pub', 'use']);
        assert.equal('priv' in exported, false);
        assert.equal(exported.kty, 'AKP');
        assert.equal(exported.alg, alg);
        assert.equal(exported.use, 'sig');
        assert.equal(exported.pub, privateJwk.pub);
        const text = JSON.stringify(exported);
        assert.equal(text.includes(privateJwk.priv), false, 'the seed must not appear in the exported JWK');
        assert.equal(/priv|PRIVATE/.test(text), false);
      }
    });
  }
});

test('AKP JWK: kid is the RFC 9964 thumbprint', async function(t) {
  await t.test('matches the kid published with each RFC 9964 example', function() {
    for (const vector of rfc9964.vectors) {
      const jwk = { kty: 'AKP', alg: vector.alg, pub: vector.pub };
      assert.equal(akpThumbprint(jwk), vector.kid);
      assert.equal(exportPublicJwk(jwk).kid, vector.kid);
    }
  });

  await t.test('matches jose, and ignores every member except alg, kty and pub', async function() {
    const jwk = mlDsa['ML-DSA-65'].publicKey.export({ format: 'jwk' });
    const expected = await jose.calculateJwkThumbprint(jwk);
    assert.equal(akpThumbprint(jwk), expected);
    assert.equal(akpThumbprint(Object.assign({ kid: 'something-else', use: 'sig', x: 1 }, jwk)), expected);
    assert.equal(akpThumbprint(mlDsa['ML-DSA-65'].privateKey), expected);
    assert.equal(akpThumbprint(mlDsa['ML-DSA-65'].privateKey.export({ format: 'jwk' })), expected);
  });

  await t.test('differs between keys and between parameter sets', function() {
    const a = akpThumbprint(mlDsa['ML-DSA-44'].publicKey);
    const b = akpThumbprint(mlDsa['ML-DSA-65'].publicKey);
    const c = akpThumbprint(generateKeys('ml-dsa-65').publicKey);
    assert.equal(new Set([a, b, c]).size, 3);
    assert.match(a, /^[A-Za-z0-9_-]{43}$/);
  });
});

test('AKP JWK: import', async function(t) {
  await t.test('an exported public JWK imports and verifies a token signed with the private key', function() {
    const keys = mlDsa['ML-DSA-87'];
    const exported = exportPublicJwk(keys.privateKey);
    const token = signJwt({ sub: 'u' }, keys.privateKey, { algorithm: 'ML-DSA-87', keyid: exported.kid });
    assert.equal(verifyJwt(token, exported, { algorithms: ['ML-DSA-87'] }).sub, 'u');
    const imported = importMlDsaKey(exported, 'public');
    assert.equal(imported.type, 'public');
    assert.equal(mlDsaAlgorithmOf(imported), 'ML-DSA-87');
    assert.equal(verifyJwt(token, imported, { algorithms: ['ML-DSA-87'] }).sub, 'u');
  });

  await t.test('a private key imports from PEM and from JWK', function() {
    const keys = mlDsa['ML-DSA-44'];
    for (const source of [keys.privateKey.export({ type: 'pkcs8', format: 'pem' }), keys.privateKey.export({ format: 'jwk' }), keys.privateKey]) {
      const imported = importMlDsaKey(source, 'private');
      assert.equal(imported.type, 'private');
      assert.equal(mlDsaAlgorithmOf(imported), 'ML-DSA-44');
    }
  });

  await t.test('a public JWK cannot be imported as a private key', function() {
    assert.throws(function() { importMlDsaKey(mlDsa['ML-DSA-44'].publicKey.export({ format: 'jwk' }), 'private'); });
    assert.throws(function() { importMlDsaKey(mlDsa['ML-DSA-44'].publicKey, 'private'); });
  });

  await t.test('a JWK whose alg does not match its key material is refused', function() {
    const jwk65 = mlDsa['ML-DSA-65'].publicKey.export({ format: 'jwk' });
    assert.throws(function() { importMlDsaKey(Object.assign({}, jwk65, { alg: 'ML-DSA-44' }), 'public'); });
    assert.throws(function() { importMlDsaKey(Object.assign({}, jwk65, { alg: 'RS256' }), 'public'); });
    assert.throws(function() { importMlDsaKey(Object.assign({}, jwk65, { kty: 'RSA' }), 'public'); });
    assert.throws(function() { importMlDsaKey({ kty: 'AKP', alg: 'ML-DSA-65' }, 'public'); });
  });

  await t.test('keys that are not ML-DSA are refused', function() {
    assert.throws(function() { importMlDsaKey(rsa.publicKey, 'public'); }, /ML-DSA/);
    assert.throws(function() { exportPublicJwk(rsa.privateKey); }, /ML-DSA/);
    assert.throws(function() { akpThumbprint(rsa.publicKey); }, /ML-DSA/);
    assert.throws(function() { exportPublicJwk('not a key'); });
    assert.throws(function() { exportPublicJwk(undefined); });
    assert.equal(mlDsaAlgorithmOf(rsa.publicKey), null);
  });
});

// --- 3.8: a key is bound to one algorithm; verifying against a JWK Set

const { jwkAcceptsAlgorithm, verifyJwtWithJwks } = require('../../../../server/lib/TokenSigner.js');

const rsaJwk = Object.assign(nodeCrypto.createPublicKey(rsa.publicKey).export({ format: 'jwk' }), { kid: 'rsa-1' });
const rsaPinnedJwk = Object.assign({}, rsaJwk, { kid: 'rsa-384', alg: 'RS384' });
const ecJwk = Object.assign(generateKeys('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' }), { kid: 'ec-1' });
const akp65 = exportPublicJwk(mlDsa['ML-DSA-65'].privateKey);
const akp87 = exportPublicJwk(mlDsa['ML-DSA-87'].privateKey);
const keySet = { keys: [rsaJwk, rsaPinnedJwk, ecJwk, akp65, akp87] };
const BOTH_FAMILIES = ['RS256', 'RS384', 'ES256', 'ML-DSA-44', 'ML-DSA-65', 'ML-DSA-87'];

test('jwkAcceptsAlgorithm: each key answers to its own algorithm family only', function() {
  assert.equal(jwkAcceptsAlgorithm(rsaJwk, 'RS256'), true);
  assert.equal(jwkAcceptsAlgorithm(rsaJwk, 'PS384'), true);
  assert.equal(jwkAcceptsAlgorithm(rsaJwk, 'ML-DSA-65'), false);
  assert.equal(jwkAcceptsAlgorithm(rsaJwk, 'ES256'), false);
  assert.equal(jwkAcceptsAlgorithm(rsaJwk, 'HS256'), false);
  assert.equal(jwkAcceptsAlgorithm(rsaJwk, 'none'), false);
  // a JWK that names its algorithm accepts exactly that one
  assert.equal(jwkAcceptsAlgorithm(rsaPinnedJwk, 'RS384'), true);
  assert.equal(jwkAcceptsAlgorithm(rsaPinnedJwk, 'RS256'), false);
  assert.equal(jwkAcceptsAlgorithm(ecJwk, 'ES256'), true);
  assert.equal(jwkAcceptsAlgorithm(ecJwk, 'ES384'), false);
  assert.equal(jwkAcceptsAlgorithm(ecJwk, 'RS256'), false);
  // AKP: exactly the parameter set in the JWK; an AKP JWK without alg accepts nothing
  assert.equal(jwkAcceptsAlgorithm(akp65, 'ML-DSA-65'), true);
  assert.equal(jwkAcceptsAlgorithm(akp65, 'ML-DSA-87'), false);
  assert.equal(jwkAcceptsAlgorithm(akp65, 'RS256'), false);
  assert.equal(jwkAcceptsAlgorithm({ kty: 'AKP', pub: akp65.pub }, 'ML-DSA-65'), false);
  assert.equal(jwkAcceptsAlgorithm({ kty: 'oct', k: 'c2VjcmV0' }, 'HS256'), false);
  assert.equal(jwkAcceptsAlgorithm(null, 'RS256'), false);
  assert.equal(jwkAcceptsAlgorithm(rsaJwk, undefined), false);
});

test('verifyJwtWithJwks: tokens of both families verify against one key set', function() {
  const classic = signJwt({ sub: 'rsa' }, rsa.privateKey, { algorithm: 'RS256', keyid: 'rsa-1' });
  const postQuantum = signJwt({ sub: 'pq' }, mlDsa['ML-DSA-65'].privateKey, { algorithm: 'ML-DSA-65', keyid: akp65.kid });
  assert.equal(verifyJwtWithJwks(classic, keySet, { algorithms: BOTH_FAMILIES }).sub, 'rsa');
  assert.equal(verifyJwtWithJwks(postQuantum, keySet, { algorithms: BOTH_FAMILIES }).sub, 'pq');
});

test('kid/alg mismatch is rejected', async function(t) {
  await t.test('an ML-DSA header pointing at the RSA key\'s kid', function() {
    const token = signJwt({ sub: 'x' }, mlDsa['ML-DSA-65'].privateKey, { algorithm: 'ML-DSA-65', keyid: 'rsa-1' });
    assert.throws(function() { verifyJwtWithJwks(token, keySet, { algorithms: BOTH_FAMILIES }); }, /not bound to|algorithm/);
  });

  await t.test('an RS256 header pointing at an ML-DSA key\'s kid', function() {
    const token = signJwt({ sub: 'x' }, rsa.privateKey, { algorithm: 'RS256', keyid: akp65.kid });
    assert.throws(function() { verifyJwtWithJwks(token, keySet, { algorithms: BOTH_FAMILIES }); }, /not bound to|algorithm/);
  });

  await t.test('an ML-DSA-65 token presented under the ML-DSA-87 key\'s kid, and the reverse', function() {
    const as87 = signJwt({ sub: 'x' }, mlDsa['ML-DSA-65'].privateKey, { algorithm: 'ML-DSA-65', keyid: akp87.kid });
    assert.throws(function() { verifyJwtWithJwks(as87, keySet, { algorithms: BOTH_FAMILIES }); }, /not bound to|algorithm/);
    const as65 = signJwt({ sub: 'x' }, mlDsa['ML-DSA-87'].privateKey, { algorithm: 'ML-DSA-87', keyid: akp65.kid });
    assert.throws(function() { verifyJwtWithJwks(as65, keySet, { algorithms: BOTH_FAMILIES }); }, /not bound to|algorithm/);
  });

  await t.test('a key pinned to RS384 does not verify an RS256 token made with the same key', function() {
    const token = signJwt({ sub: 'x' }, rsa.privateKey, { algorithm: 'RS256', keyid: 'rsa-384' });
    assert.throws(function() { verifyJwtWithJwks(token, keySet, { algorithms: BOTH_FAMILIES }); }, /not bound to|algorithm/);
    const right = signJwt({ sub: 'x' }, rsa.privateKey, { algorithm: 'RS384', keyid: 'rsa-384' });
    assert.equal(verifyJwtWithJwks(right, keySet, { algorithms: BOTH_FAMILIES }).sub, 'x');
  });

  await t.test('a header whose alg was rewritten after signing', function() {
    const token = signJwt({ sub: 'x' }, mlDsa['ML-DSA-65'].privateKey, { algorithm: 'ML-DSA-65', keyid: akp65.kid });
    const parts = token.split('.');
    parts[0] = Buffer.from(JSON.stringify({ alg: 'ML-DSA-87', typ: 'JWT', kid: akp65.kid })).toString('base64url');
    assert.throws(function() { verifyJwtWithJwks(parts.join('.'), keySet, { algorithms: BOTH_FAMILIES }); });
  });
});

test('verifyJwtWithJwks: key selection and the caller\'s algorithm list', async function(t) {
  await t.test('unknown kid', function() {
    const token = signJwt({ sub: 'x' }, rsa.privateKey, { algorithm: 'RS256', keyid: 'nobody' });
    assert.throws(function() { verifyJwtWithJwks(token, keySet, { algorithms: BOTH_FAMILIES }); }, /no key/);
  });

  await t.test('no kid: only when the set has exactly one key', function() {
    const token = signJwt({ sub: 'x' }, mlDsa['ML-DSA-65'].privateKey, { algorithm: 'ML-DSA-65' });
    assert.equal(verifyJwtWithJwks(token, { keys: [akp65] }, { algorithms: BOTH_FAMILIES }).sub, 'x');
    assert.throws(function() { verifyJwtWithJwks(token, keySet, { algorithms: BOTH_FAMILIES }); }, /kid/);
  });

  await t.test('the caller must list the algorithm', function() {
    const token = signJwt({ sub: 'x' }, mlDsa['ML-DSA-65'].privateKey, { algorithm: 'ML-DSA-65', keyid: akp65.kid });
    assert.throws(function() { verifyJwtWithJwks(token, keySet, { algorithms: ['RS256'] }); }, /invalid algorithm/);
    assert.throws(function() { verifyJwtWithJwks(token, keySet, {}); }, /requires options.algorithms/);
  });

  await t.test('wrong key under the right kid, an empty set, and a malformed token', function() {
    const forged = signJwt({ sub: 'x' }, generateKeys('ml-dsa-65').privateKey, { algorithm: 'ML-DSA-65', keyid: akp65.kid });
    assert.throws(function() { verifyJwtWithJwks(forged, keySet, { algorithms: BOTH_FAMILIES }); }, /invalid signature/);
    const token = signJwt({ sub: 'x' }, rsa.privateKey, { algorithm: 'RS256', keyid: 'rsa-1' });
    assert.throws(function() { verifyJwtWithJwks(token, { keys: [] }, { algorithms: BOTH_FAMILIES }); });
    assert.throws(function() { verifyJwtWithJwks(token, undefined, { algorithms: BOTH_FAMILIES }); });
    assert.throws(function() { verifyJwtWithJwks('not.a.token', keySet, { algorithms: BOTH_FAMILIES }); });
  });
});

test('ML-DSA verification refuses what it does not check', async function(t) {
  const { verifyJwtWithJwks, exportPublicJwk } = require('../../../../server/lib/TokenSigner.js');
  const pair = generateKeyPairSync('ml-dsa-44');
  const token = signJwt({ sub: 'x', aud: 'a', iss: 'i' }, pair.privateKey, { algorithm: 'ML-DSA-44' });

  await t.test('options jsonwebtoken would enforce are refused, not ignored', function() {
    assert.equal(verifyJwt(token, pair.publicKey, { algorithms: ['ML-DSA-44'] }).sub, 'x');
    for (const option of [{ audience: 'a' }, { issuer: 'i' }, { subject: 'x' }, { jwtid: 'j' }, { nonce: 'n' }, { maxAge: '1h' }, { complete: true }]) {
      assert.throws(function() { verifyJwt(token, pair.publicKey, Object.assign({ algorithms: ['ML-DSA-44'] }, option)); }, /not supported/, JSON.stringify(option));
    }
  });

  await t.test('a crit header is refused', function() {
    const critical = signJwt({ sub: 'x' }, pair.privateKey, { algorithm: 'ML-DSA-44', header: { crit: ['exp'] } });
    assert.throws(function() { verifyJwt(critical, pair.publicKey, { algorithms: ['ML-DSA-44'] }); }, /crit/);
  });

  await t.test('a signature with trailing characters is refused', function() {
    for (const suffix of ['!!', '==', '=', ' ']) {
      assert.throws(function() { verifyJwt(token + suffix, pair.publicKey, { algorithms: ['ML-DSA-44'] }); }, /invalid signature|malformed/, JSON.stringify(suffix));
    }
  });

  await t.test('"none" is never an accepted algorithm for a key set', function() {
    const jwk = exportPublicJwk(pair.privateKey);
    assert.throws(function() { verifyJwtWithJwks(token, { keys: [jwk] }, { algorithms: ['ML-DSA-44', 'none'] }); }, /never "none"/);
  });
});
