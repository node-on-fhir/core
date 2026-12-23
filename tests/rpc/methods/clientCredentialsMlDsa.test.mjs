// tests/rpc/methods/clientCredentialsMlDsa.test.mjs
//
// A backend-services client that registered an ML-DSA public key (an AKP
// JWK, RFC 9964) authenticates at the token endpoint with an ML-DSA-signed
// client assertion, beside clients that still use RSA. Needs Node 24.7+ for
// ML-DSA in node:crypto; skipped on an older Node.

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { BASE_URL } from '../lib/rpcClient.mjs';
import { administratorRegistrationHeaders } from '../lib/oauthClients.mjs';

const require = createRequire(import.meta.url);
const tokenSigner = require('../../../server/lib/TokenSigner.js');
const ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';

function hasMlDsa() {
  try { crypto.generateKeyPairSync('ml-dsa-44'); return true; } catch (error) { return false; }
}

test('client_credentials with an ML-DSA client key', { skip: hasMlDsa() ? false : 'this Node has no ML-DSA (needs 24.7+)' }, async function(t) {
  const smart = await (await fetch(BASE_URL + '/.well-known/smart-configuration')).json();
  const tokenEndpoint = smart.token_endpoint;

  const pq = crypto.generateKeyPairSync('ml-dsa-65');
  const pqJwk = tokenSigner.exportPublicJwk(pq.privateKey);
  const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const rsaJwk = Object.assign(rsa.publicKey.export({ format: 'jwk' }), { kid: 'rpc-test-rsa-' + crypto.randomUUID(), alg: 'RS384', use: 'sig' });

  // Registered as an administrator: only a verified client may use the
  // client_credentials grant (clientVerification.test.mjs covers the refusal).
  const registration = await fetch(BASE_URL + '/oauth/registration', {
    method: 'POST',
    headers: await administratorRegistrationHeaders(),
    body: JSON.stringify({
      client_name: 'rpc-test-ml-dsa-backend-client',
      grant_types: ['client_credentials'],
      token_endpoint_auth_method: 'private_key_jwt',
      scope: 'system/Patient.rs',
      jwks: { keys: [rsaJwk, pqJwk] }
    })
  });
  assert.equal(registration.status, 201);
  const client = await registration.json();

  function claims() {
    const now = Math.floor(Date.now() / 1000);
    return { iss: client.client_id, sub: client.client_id, aud: tokenEndpoint, jti: crypto.randomUUID(), iat: now, exp: now + 300 };
  }
  async function request(assertion) {
    const response = await fetch(tokenEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_assertion_type: ASSERTION_TYPE, client_assertion: assertion })
    });
    const json = await response.json().catch(function() { return {}; });
    return { status: response.status, json: json };
  }

  await t.test('an ML-DSA-65 assertion is accepted', async function() {
    const result = await request(tokenSigner.signJwt(claims(), pq.privateKey, { algorithm: 'ML-DSA-65', keyid: pqJwk.kid }));
    assert.equal(result.status, 200, JSON.stringify(result.json));
    assert.equal(typeof result.json.access_token, 'string');
    assert.equal(result.json.scope, 'system/Patient.rs');
  });

  await t.test('the same client\'s RSA key still works', async function() {
    const result = await request(tokenSigner.signJwt(claims(), rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }), { algorithm: 'RS384', keyid: rsaJwk.kid }));
    assert.equal(result.status, 200, JSON.stringify(result.json));
  });

  await t.test('an ML-DSA assertion from a key the client did not register is refused', async function() {
    const stranger = crypto.generateKeyPairSync('ml-dsa-65');
    const result = await request(tokenSigner.signJwt(claims(), stranger.privateKey, { algorithm: 'ML-DSA-65', keyid: pqJwk.kid }));
    assert.equal(result.status, 401);
    assert.equal(result.json.access_token, undefined);
  });

  await t.test('an ML-DSA header naming the RSA key\'s kid is refused', async function() {
    const result = await request(tokenSigner.signJwt(claims(), pq.privateKey, { algorithm: 'ML-DSA-65', keyid: rsaJwk.kid }));
    assert.equal(result.status, 401);
    assert.equal(result.json.access_token, undefined);
  });

  await t.test('an RS384 header naming the ML-DSA key\'s kid is refused', async function() {
    const result = await request(tokenSigner.signJwt(claims(), rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }), { algorithm: 'RS384', keyid: pqJwk.kid }));
    assert.equal(result.status, 401);
    assert.equal(result.json.access_token, undefined);
  });
});
