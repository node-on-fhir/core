// tests/rpc/methods/clientCredentialsClaims.test.mjs
//
// client_credentials grant at POST /oauth/token (SMART Backend Services): a
// correctly signed client_assertion is still refused when its audience is not
// this server's token endpoint, when it lives longer than five minutes, when
// it has no jti, or when it has been used before; and the granted scope never
// exceeds what the client registered.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { BASE_URL } from '../lib/rpcClient.mjs';
import { administratorRegistrationHeaders } from '../lib/oauthClients.mjs';

const jwt = createRequire(import.meta.url)('jsonwebtoken');
const ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';

test('client_credentials assertion claims', async function(t) {
  const smart = await (await fetch(BASE_URL + '/.well-known/smart-configuration')).json();
  const tokenEndpoint = smart.token_endpoint;
  assert.equal(typeof tokenEndpoint, 'string');

  const key = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const kid = 'rpc-test-key-' + randomUUID();
  // Registered as an administrator: only a verified client may use the
  // client_credentials grant (clientVerification.test.mjs covers the refusal).
  const registration = await fetch(BASE_URL + '/oauth/registration', {
    method: 'POST',
    headers: await administratorRegistrationHeaders(),
    body: JSON.stringify({
      client_name: 'rpc-test-backend-services-client',
      grant_types: ['client_credentials'],
      token_endpoint_auth_method: 'private_key_jwt',
      scope: 'system/Patient.rs system/Observation.rs',
      jwks: { keys: [Object.assign(key.publicKey.export({ format: 'jwk' }), { kid: kid, alg: 'RS384', use: 'sig' })] }
    })
  });
  assert.equal(registration.status, 201);
  const client = await registration.json();

  function assertion(overrides) {
    const now = Math.floor(Date.now() / 1000);
    const claims = Object.assign({ iss: client.client_id, sub: client.client_id, aud: tokenEndpoint, jti: randomUUID(), iat: now, exp: now + 300 }, overrides || {});
    Object.keys(claims).forEach(function(name) { if (claims[name] === undefined) { delete claims[name]; } });
    return jwt.sign(claims, key.privateKey.export({ type: 'pkcs8', format: 'pem' }), { algorithm: 'RS384', keyid: kid });
  }

  async function request(clientAssertion, scope) {
    const params = { grant_type: 'client_credentials', client_assertion_type: ASSERTION_TYPE, client_assertion: clientAssertion };
    if (scope) { params.scope = scope; }
    const response = await fetch(tokenEndpoint, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params) });
    const json = await response.json().catch(function() { return {}; });
    return { status: response.status, json: json };
  }

  function assertRefused(result, expectedStatus) {
    assert.equal(result.status, expectedStatus || 401);
    assert.equal(result.json.access_token, undefined);
  }

  await t.test('audience is another server: refused', async function() {
    assertRefused(await request(assertion({ aud: 'https://attacker.example/oauth/token' })));
  });

  await t.test('audience is the FHIR base, not the token endpoint: refused', async function() {
    assertRefused(await request(assertion({ aud: smart.issuer || BASE_URL + '/baseR4' })));
  });

  await t.test('one-hour lifetime: refused', async function() {
    const now = Math.floor(Date.now() / 1000);
    assertRefused(await request(assertion({ iat: now, exp: now + 3600 })));
  });

  await t.test('no jti: refused', async function() {
    assertRefused(await request(assertion({ jti: undefined })));
  });

  await t.test('scope beyond the registration: refused with invalid_scope', async function() {
    const result = await request(assertion(), 'system/*.*');
    assertRefused(result, 400);
    assert.equal(result.json.error, 'invalid_scope');
  });

  await t.test('a valid assertion: token issued, scope cut down to the registration', async function() {
    const result = await request(assertion(), 'system/Patient.rs system/Condition.rs system/Observation.cruds');
    assert.equal(result.status, 200);
    assert.equal(typeof result.json.access_token, 'string');
    assert.equal(result.json.scope, 'system/Patient.rs');
  });

  await t.test('no scope requested: the registered scope', async function() {
    const result = await request(assertion());
    assert.equal(result.status, 200);
    assert.equal(result.json.scope, 'system/Patient.rs system/Observation.rs');
  });

  await t.test('the same assertion twice: second use refused', async function() {
    const once = assertion();
    const first = await request(once);
    assert.equal(first.status, 200);
    assertRefused(await request(once));
  });
});
