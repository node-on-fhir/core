// tests/rpc/methods/clientAssertionMlDsaExchange.test.mjs
//
// One node authenticating to another with ML-DSA-87, over HTTP. The assertion
// is built by the code a sending node runs (server/lib/clientAssertionSigning.js)
// and presented to this server's token endpoint, which is what a receiving
// node runs. (What the token may then read depends on the receiving node's
// consent and access-control records, which this test does not set up.)
// Needs Node 24.7+ for ML-DSA in node:crypto; skipped on an older Node.

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { BASE_URL } from '../lib/rpcClient.mjs';
import { administratorRegistrationHeaders } from '../lib/oauthClients.mjs';

const require = createRequire(import.meta.url);
const tokenSigner = require('../../../server/lib/TokenSigner.js');
const { buildClientAssertion } = require('../../../server/lib/clientAssertionSigning.js');
const ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';

function hasMlDsa() {
  try { crypto.generateKeyPairSync('ml-dsa-87'); return true; } catch (error) { return false; }
}

// What a sending node holds: its `clientAssertion` ML-DSA key.
function sendingNodeKey(algorithm) {
  const keys = crypto.generateKeyPairSync(algorithm.toLowerCase());
  const publicJwk = tokenSigner.exportPublicJwk(keys.privateKey);
  return { purpose: 'clientAssertion', algorithm: algorithm, kid: publicJwk.kid, privateKey: keys.privateKey, publicJwk: publicJwk };
}

test('a node authenticates to this server with an ML-DSA-87 client assertion', { skip: hasMlDsa() ? false : 'this Node has no ML-DSA (needs 24.7+)' }, async function(t) {
  const smart = await (await fetch(BASE_URL + '/.well-known/smart-configuration')).json();
  const tokenEndpoint = smart.token_endpoint;
  const key = sendingNodeKey('ML-DSA-87');

  // The receiving node's operator registers the sending node's public key.
  // Registered as an administrator: only a verified client may use the
  // client_credentials grant (clientVerification.test.mjs covers the refusal).
  const registration = await fetch(BASE_URL + '/oauth/registration', {
    method: 'POST',
    headers: await administratorRegistrationHeaders(),
    body: JSON.stringify({
      client_name: 'rpc-test-ml-dsa-87-peer-node',
      grant_types: ['client_credentials'],
      token_endpoint_auth_method: 'private_key_jwt',
      scope: 'system/Patient.rs',
      jwks: { keys: [key.publicJwk] }
    })
  });
  assert.equal(registration.status, 201);
  const client = await registration.json();

  async function requestToken(assertion) {
    const response = await fetch(tokenEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_assertion_type: ASSERTION_TYPE, client_assertion: assertion })
    });
    const json = await response.json().catch(function() { return {}; });
    return { status: response.status, json: json };
  }
  function assertion(signingKey, overrides) {
    return buildClientAssertion(Object.assign({
      clientId: client.client_id,
      audience: tokenEndpoint,
      expiresIn: 120,
      jti: crypto.randomUUID(),
      algorithm: 'ML-DSA-87',
      mlDsaKey: signingKey
    }, overrides || {}));
  }

  await t.test('the assertion is ML-DSA-87 and the token endpoint issues a token', async function() {
    const built = assertion(key);
    assert.equal(tokenSigner.decodeJwt(built.jwt, { complete: true }).header.alg, 'ML-DSA-87');
    // an ML-DSA-87 signature is 4627 bytes; the compact JWS is correspondingly large
    assert.ok(built.jwt.length > 6000, 'assertion length ' + built.jwt.length);

    const result = await requestToken(built.jwt);
    assert.equal(result.status, 200, JSON.stringify(result.json));
    assert.equal(typeof result.json.access_token, 'string');
    assert.equal(result.json.scope, 'system/Patient.rs');

  });

  await t.test('the same assertion cannot be presented twice', async function() {
    const built = assertion(key);
    assert.equal((await requestToken(built.jwt)).status, 200);
    const replay = await requestToken(built.jwt);
    assert.notEqual(replay.status, 200);
    assert.equal(replay.json.access_token, undefined);
  });

  await t.test('an assertion from another node\'s ML-DSA-87 key is refused', async function() {
    const stranger = sendingNodeKey('ML-DSA-87');
    // names the registered kid, signed with a different key
    const forged = assertion(Object.assign({}, stranger, { kid: key.kid }));
    const result = await requestToken(forged.jwt);
    assert.equal(result.status, 401);
    assert.equal(result.json.access_token, undefined);
  });

  await t.test('an assertion addressed to another audience is refused', async function() {
    const result = await requestToken(assertion(key, { audience: 'https://elsewhere.example.org/oauth/token' }).jwt);
    assert.notEqual(result.status, 200);
    assert.equal(result.json.access_token, undefined);
  });
});
