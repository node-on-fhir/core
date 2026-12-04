// server/lib/verifyClientAssertion.test.mjs
//
// CR-1 reproduction + regression test (security audit 2026-07-01).
//
// The hole: the /oauth/token client_credentials + jwt-bearer path decoded the
// client_assertion and issued a system access_token WITHOUT verifying the JWT
// signature (OAuthEndpoints.js had a literal "TODO: Verify JWT signature"). Any
// party could forge an assertion for a registered backend-services client and
// receive a system/*.* bearer token.
//
// These tests drive server/lib/verifyClientAssertion.js — the extracted,
// pure verification helper that BOTH /oauth/token call sites now use before
// issuing a token: the client_credentials + jwt-bearer path (the original CR-1
// hole) and the SMART-asymmetric path (unified onto the same helper 2026-07-24,
// which also gained the alg-whitelist hardening these tests assert).
// Run: node --test tests/unit/server/lib/verifyClientAssertion.test.mjs
//
// Placement: tests/unit/ mirrors the source tree (tests/unit/server/lib/ ↔
// server/lib/). See .claude/rules/testing/test-organization.md.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createPublicKey, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';

// Default-import + destructure (not named import): the helper is a .js under a
// type:commonjs package, so node loads it as CommonJS on CI (node 20). A named
// ESM import throws there; the default export object works on every node.
import verifyClientAssertionModule from '../../../../server/lib/verifyClientAssertion.js';
const { verifyClientAssertionSignature } = verifyClientAssertionModule;

// --- helpers ---------------------------------------------------------------

// Make an RSA keypair and its public JWK (with a kid), as a registered client
// would publish in its JWKS.
function makeKeypair(kid) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' });
  jwk.kid = kid;
  jwk.alg = 'RS256';
  jwk.use = 'sig';
  return { privateKey, publicJwk: jwk };
}

function signAssertion(privateKey, kid, claims = {}) {
  const iss = claims.iss || 'backend-client-123';
  return jwt.sign(
    { iss, sub: iss, aud: 'https://example.org/oauth/token', jti: randomUUID(), ...claims },
    privateKey,
    { algorithm: 'RS256', keyid: kid, expiresIn: '5m' }
  );
}

// --- the vulnerability: wrong-key signatures must be rejected ---------------

test('rejects an assertion signed by a key that is NOT the client\'s registered key', async () => {
  const attacker = makeKeypair('kid-attacker');
  const registered = makeKeypair('kid-registered');

  // Attacker forges an assertion for a client whose JWKS holds a DIFFERENT key.
  const forged = signAssertion(attacker.privateKey, 'kid-attacker');
  const client = { _id: 'backend-client-123', jwks: { keys: [registered.publicJwk] } };

  const result = await verifyClientAssertionSignature({ client, clientAssertion: forged });
  assert.equal(result.verified, false, 'forged assertion must NOT verify');
});

test('rejects when the kid in the assertion is not present in the client JWKS', async () => {
  const registered = makeKeypair('kid-registered');
  const other = makeKeypair('kid-missing');
  const assertion = signAssertion(other.privateKey, 'kid-missing');
  const client = { _id: 'c1', jwks: { keys: [registered.publicJwk] } };

  const result = await verifyClientAssertionSignature({ client, clientAssertion: assertion });
  assert.equal(result.verified, false);
});

test('rejects a client that has no key material (no jwks, no jwks_uri)', async () => {
  const kp = makeKeypair('kid-1');
  const assertion = signAssertion(kp.privateKey, 'kid-1');
  const client = { _id: 'c1' };

  const result = await verifyClientAssertionSignature({ client, clientAssertion: assertion });
  assert.equal(result.verified, false);
  assert.match(result.reason, /no.*key|jwks/i);
});

test('rejects the alg=none downgrade even for a registered client', async () => {
  const registered = makeKeypair('kid-registered');
  // Unsigned token with alg:none.
  const noneToken = jwt.sign({ iss: 'c1', sub: 'c1' }, '', { algorithm: 'none' });
  const client = { _id: 'c1', jwks: { keys: [registered.publicJwk] } };

  const result = await verifyClientAssertionSignature({ client, clientAssertion: noneToken });
  assert.equal(result.verified, false, 'alg=none must never verify');
});

// --- the legitimate path still works ---------------------------------------

test('accepts an assertion correctly signed by the client\'s registered inline JWKS key', async () => {
  const kp = makeKeypair('kid-good');
  const assertion = signAssertion(kp.privateKey, 'kid-good');
  const client = { _id: 'backend-client-123', jwks: { keys: [kp.publicJwk] } };

  const result = await verifyClientAssertionSignature({ client, clientAssertion: assertion });
  assert.equal(result.verified, true, result.reason);
  assert.equal(result.payload.iss, 'backend-client-123');
});

test('resolves JWKS from jwks_uri via the injected fetch and verifies', async () => {
  const kp = makeKeypair('kid-remote');
  const assertion = signAssertion(kp.privateKey, 'kid-remote');
  const client = { _id: 'c1', jwks_uri: 'https://client.example/jwks.json' };

  // Injected fetch stub — keeps the unit test offline.
  const fetchImpl = async function(url) {
    assert.equal(url, 'https://client.example/jwks.json');
    return { ok: true, json: async () => ({ keys: [kp.publicJwk] }) };
  };

  // The verifier now also checks what the jwks_uri host resolves to; the
  // resolver is injected so the test stays offline.
  const lookup = async function() { return [{ address: '93.184.216.34', family: 4 }]; };
  const result = await verifyClientAssertionSignature({ client, clientAssertion: assertion, fetchImpl, urlGuardOptions: { lookup } });
  assert.equal(result.verified, true, result.reason);
});

test('rejects an expired assertion even with a valid signature', async () => {
  const kp = makeKeypair('kid-exp');
  // Signed correctly but already expired.
  const expired = jwt.sign(
    { iss: 'c1', sub: 'c1', exp: Math.floor(Date.now() / 1000) - 60 },
    kp.privateKey,
    { algorithm: 'RS256', keyid: 'kid-exp' }
  );
  const client = { _id: 'c1', jwks: { keys: [kp.publicJwk] } };

  const result = await verifyClientAssertionSignature({ client, clientAssertion: expired });
  assert.equal(result.verified, false);
  assert.match(result.reason, /expired|exp/i);
});

// --- H1.16: jwks_uri is registration-supplied; it goes through the outbound URL guard

test('does not fetch a jwks_uri that points at an internal address', async () => {
  const kp = makeKeypair('kid-internal');
  const assertion = signAssertion(kp.privateKey, 'kid-internal');
  for (const jwksUri of ['http://169.254.169.254/latest/meta-data/', 'http://localhost:3000/.well-known/jwks.json', 'http://10.0.0.8/jwks.json', 'file:///etc/passwd', 'https://user:pw@client.example/jwks.json']) {
    let fetched = false;
    const fetchImpl = async function() {
      fetched = true;
      return { ok: true, json: async () => ({ keys: [kp.publicJwk] }) };
    };
    const result = await verifyClientAssertionSignature({ client: { _id: 'c1', jwks_uri: jwksUri }, clientAssertion: assertion, fetchImpl });
    assert.equal(fetched, false, 'fetched ' + jwksUri);
    assert.equal(result.verified, false);
  }
});

test('the development opt-in allows a local jwks_uri; an allowlist limits the hosts', async () => {
  const kp = makeKeypair('kid-local');
  const assertion = signAssertion(kp.privateKey, 'kid-local');
  const fetchImpl = async function() { return { ok: true, json: async () => ({ keys: [kp.publicJwk] }) }; };

  const local = { _id: 'c1', jwks_uri: 'http://localhost:4567/jwks.json' };
  assert.equal((await verifyClientAssertionSignature({ client: local, clientAssertion: assertion, fetchImpl, urlGuardOptions: { allowPrivate: true } })).verified, true);
  assert.equal((await verifyClientAssertionSignature({ client: local, clientAssertion: assertion, fetchImpl, urlGuardOptions: { allowPrivate: false } })).verified, false);

  const remote = { _id: 'c1', jwks_uri: 'https://client.example/jwks.json' };
  const lookup = async function() { return [{ address: '93.184.216.34', family: 4 }]; };
  assert.equal((await verifyClientAssertionSignature({ client: remote, clientAssertion: assertion, fetchImpl, urlGuardOptions: { allowlist: ['client.example'], lookup } })).verified, true);
  assert.equal((await verifyClientAssertionSignature({ client: remote, clientAssertion: assertion, fetchImpl, urlGuardOptions: { allowlist: ['other.example'], lookup } })).verified, false);
});

// --- H1.17: a jwks_uri that redirects to an internal address is not followed

test('does not follow a jwks_uri redirect to an internal address', async () => {
  const kp = makeKeypair('kid-redirect');
  const assertion = signAssertion(kp.privateKey, 'kid-redirect');
  const fetched = [];
  const fetchImpl = async function(url) {
    fetched.push(url);
    if (url === 'https://client.example/jwks.json') {
      return { status: 302, ok: false, headers: { get: function() { return 'http://169.254.169.254/latest/meta-data/'; } } };
    }
    return { status: 200, ok: true, json: async () => ({ keys: [kp.publicJwk] }) };
  };
  const lookup = async function() { return [{ address: '93.184.216.34', family: 4 }]; };
  const result = await verifyClientAssertionSignature({ client: { _id: 'c1', jwks_uri: 'https://client.example/jwks.json' }, clientAssertion: assertion, fetchImpl, urlGuardOptions: { lookup } });
  assert.equal(result.verified, false);
  assert.deepEqual(fetched, ['https://client.example/jwks.json']);
});

test('does not fetch a jwks_uri whose hostname resolves to a private address', async () => {
  const kp = makeKeypair('kid-rebind');
  const assertion = signAssertion(kp.privateKey, 'kid-rebind');
  let fetched = false;
  const fetchImpl = async function() { fetched = true; return { status: 200, ok: true, json: async () => ({ keys: [kp.publicJwk] }) }; };
  const lookup = async function() { return [{ address: '127.0.0.1', family: 4 }]; };
  const result = await verifyClientAssertionSignature({ client: { _id: 'c1', jwks_uri: 'https://looks-public.example/jwks.json' }, clientAssertion: assertion, fetchImpl, urlGuardOptions: { lookup } });
  assert.equal(result.verified, false);
  assert.equal(fetched, false);
});

// --- 3.8: ML-DSA client assertions, and a key answers to one algorithm only

import { generateKeyPairSync as generatePqKeys } from 'node:crypto';
import { createRequire as createPqRequire } from 'node:module';
const pqRequire = createPqRequire(import.meta.url);
const pqSigner = pqRequire('../../../../server/lib/TokenSigner.js');

function pqClient(algorithm) {
  const keys = generatePqKeys(algorithm.toLowerCase());
  const jwk = pqSigner.exportPublicJwk(keys.privateKey);
  return { keys, jwk };
}
function pqAssertion(privateKey, algorithm, kid, extra) {
  const now = Math.floor(Date.now() / 1000);
  return pqSigner.signJwt(Object.assign({ iss: 'pq-client', sub: 'pq-client', aud: 'https://ehr.example/oauth/token', jti: 'j-' + now + '-' + Math.random(), iat: now, exp: now + 120 }, extra || {}), privateKey, { algorithm, keyid: kid });
}

for (const algorithm of ['ML-DSA-44', 'ML-DSA-65', 'ML-DSA-87']) {
  test('accepts a client assertion signed with ' + algorithm + ' against the client\'s AKP key', async () => {
    const { keys, jwk } = pqClient(algorithm);
    const result = await verifyClientAssertionSignature({ client: { _id: 'pq-client', jwks: { keys: [jwk] } }, clientAssertion: pqAssertion(keys.privateKey, algorithm, jwk.kid) });
    assert.equal(result.verified, true, result.reason);
    assert.equal(result.payload.iss, 'pq-client');
  });
}

test('an ML-DSA assertion is rejected when signed by another key, or altered', async () => {
  const { keys, jwk } = pqClient('ML-DSA-65');
  const other = generatePqKeys('ml-dsa-65');
  const forged = await verifyClientAssertionSignature({ client: { _id: 'pq-client', jwks: { keys: [jwk] } }, clientAssertion: pqAssertion(other.privateKey, 'ML-DSA-65', jwk.kid) });
  assert.equal(forged.verified, false);
  const good = pqAssertion(keys.privateKey, 'ML-DSA-65', jwk.kid);
  const parts = good.split('.');
  parts[1] = Buffer.from(JSON.stringify({ iss: 'someone-else', sub: 'someone-else' })).toString('base64url');
  const altered = await verifyClientAssertionSignature({ client: { _id: 'pq-client', jwks: { keys: [jwk] } }, clientAssertion: parts.join('.') });
  assert.equal(altered.verified, false);
});

test('a kid is bound to one algorithm: cross-family and cross-parameter-set headers are rejected', async () => {
  const rsaKeys = makeKeypair('kid-rsa');
  const pq65 = pqClient('ML-DSA-65');
  const pq87 = pqClient('ML-DSA-87');
  const client = { _id: 'pq-client', jwks: { keys: [rsaKeys.publicJwk, pq65.jwk, pq87.jwk] } };

  // ML-DSA header naming the RSA key
  let result = await verifyClientAssertionSignature({ client, clientAssertion: pqAssertion(pq65.keys.privateKey, 'ML-DSA-65', 'kid-rsa') });
  assert.equal(result.verified, false);
  assert.match(result.reason, /not bound to/);

  // RSA header naming the ML-DSA key
  result = await verifyClientAssertionSignature({ client, clientAssertion: signAssertion(rsaKeys.privateKey, pq65.jwk.kid) });
  assert.equal(result.verified, false);
  assert.match(result.reason, /not bound to/);

  // ML-DSA-65 token under the ML-DSA-87 key's kid
  result = await verifyClientAssertionSignature({ client, clientAssertion: pqAssertion(pq65.keys.privateKey, 'ML-DSA-65', pq87.jwk.kid) });
  assert.equal(result.verified, false);
  assert.match(result.reason, /not bound to/);

  // and each key still verifies its own tokens
  assert.equal((await verifyClientAssertionSignature({ client, clientAssertion: signAssertion(rsaKeys.privateKey, 'kid-rsa') })).verified, true);
  assert.equal((await verifyClientAssertionSignature({ client, clientAssertion: pqAssertion(pq87.keys.privateKey, 'ML-DSA-87', pq87.jwk.kid) })).verified, true);
});

test('an expired ML-DSA assertion is rejected', async () => {
  const { keys, jwk } = pqClient('ML-DSA-44');
  const now = Math.floor(Date.now() / 1000);
  const result = await verifyClientAssertionSignature({ client: { _id: 'pq-client', jwks: { keys: [jwk] } }, clientAssertion: pqAssertion(keys.privateKey, 'ML-DSA-44', jwk.kid, { iat: now - 600, exp: now - 60 }) });
  assert.equal(result.verified, false);
  assert.match(result.reason, /expired/);
});
