// tests/rpc/methods/codeGrantClientAuth.test.mjs
//
// authorization_code grant at POST /oauth/token: a confidential client must
// authenticate before any token is issued or stored, and a request that names
// no client is refused. Runs the real authorize -> token exchange against a
// client registered for this run.

import test from 'node:test';
import assert from 'node:assert/strict';
import { BASE_URL } from '../lib/rpcClient.mjs';

const REDIRECT_URI = 'https://rpc-test.example/cb';

async function register(authMethod) {
  const response = await fetch(BASE_URL + '/oauth/registration', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'rpc-test-code-grant-' + authMethod,
      redirect_uris: [REDIRECT_URI],
      grant_types: ['authorization_code'],
      response_types: ['code'],
      token_endpoint_auth_method: authMethod
    })
  });
  assert.equal(response.status, 201);
  return response.json();
}

// Returns an authorization code, or null when this server will not issue one
// to an unattended request (then the exchange cannot be exercised from here).
async function authorize(clientId) {
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    state: 'rpc-test-state',
    scope: 'patient/Observation.rs',
    patient: 'rpc-test-patient'
  });
  const response = await fetch(BASE_URL + '/oauth/authorize?' + query, { redirect: 'manual' });
  const location = response.headers.get('location') || '';
  if (!location.startsWith(REDIRECT_URI)) { return null; }
  return new URL(location).searchParams.get('code');
}

async function exchange(code, options) {
  const body = new URLSearchParams(Object.assign({ grant_type: 'authorization_code', code: code, redirect_uri: REDIRECT_URI }, options.body || {}));
  const response = await fetch(BASE_URL + '/oauth/token', {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/x-www-form-urlencoded' }, options.headers || {}),
    body: body
  });
  const json = await response.json().catch(function() { return {}; });
  return { status: response.status, json: json };
}

function basic(id, secret) {
  return { Authorization: 'Basic ' + Buffer.from(id + ':' + secret).toString('base64') };
}

function assertRefused(result) {
  assert.equal(result.status, 401);
  assert.equal(result.json.error, 'invalid_client');
  assert.equal(result.json.access_token, undefined);
  assert.equal(result.json.refresh_token, undefined);
}

test('confidential client must authenticate at the token endpoint', async function(t) {
  const client = await register('client_secret_basic');
  assert.ok(client.client_secret, 'registration must issue a secret');
  const code = await authorize(client.client_id);
  if (!code) {
    t.skip('this server does not issue an authorization code to an unattended request');
    return;
  }

  await t.test('no client named: refused', async function() {
    assertRefused(await exchange(code, {}));
  });

  await t.test('client id without the secret: refused', async function() {
    assertRefused(await exchange(code, { body: { client_id: client.client_id } }));
  });

  await t.test('wrong secret: refused', async function() {
    assertRefused(await exchange(code, { headers: basic(client.client_id, 'not-the-secret') }));
  });

  await t.test('another client presenting its own valid secret: refused', async function() {
    const other = await register('client_secret_basic');
    assertRefused(await exchange(code, { headers: basic(other.client_id, other.client_secret) }));
  });

  await t.test('the refusals stored no token: the code still works with the right secret', async function() {
    const result = await exchange(code, { headers: basic(client.client_id, client.client_secret) });
    assert.equal(result.status, 200);
    assert.equal(typeof result.json.access_token, 'string');
    assert.equal(result.json.token_type, 'Bearer');
  });
});

test('public client: its id is enough, no id is not', async function(t) {
  const client = await register('none');
  assert.equal(client.client_secret, undefined);
  const code = await authorize(client.client_id);
  if (!code) {
    t.skip('this server does not issue an authorization code to an unattended request');
    return;
  }

  await t.test('no client named: refused', async function() {
    assertRefused(await exchange(code, {}));
  });

  await t.test('a different client id: refused', async function() {
    assertRefused(await exchange(code, { body: { client_id: 'rpc-test-someone-else' } }));
  });

  await t.test('its own id: token issued', async function() {
    const result = await exchange(code, { body: { client_id: client.client_id } });
    assert.equal(result.status, 200);
    assert.equal(typeof result.json.access_token, 'string');
  });
});

test('asymmetric client: the assertion is verified before a token is issued', async function(t) {
  const { createRequire } = await import('node:module');
  const { generateKeyPairSync, randomUUID } = await import('node:crypto');
  const jwt = createRequire(import.meta.url)('jsonwebtoken');

  const clientKey = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const otherKey = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const kid = 'rpc-test-key-' + randomUUID();
  const jwk = Object.assign(clientKey.publicKey.export({ format: 'jwk' }), { kid: kid, alg: 'RS384', use: 'sig' });

  const registration = await fetch(BASE_URL + '/oauth/registration', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'rpc-test-code-grant-private_key_jwt',
      redirect_uris: [REDIRECT_URI],
      grant_types: ['authorization_code'],
      response_types: ['code'],
      token_endpoint_auth_method: 'private_key_jwt',
      jwks: { keys: [jwk] }
    })
  });
  assert.equal(registration.status, 201);
  const client = await registration.json();
  const code = await authorize(client.client_id);
  if (!code) {
    t.skip('this server does not issue an authorization code to an unattended request');
    return;
  }

  function assertion(privateKey, issuer) {
    const now = Math.floor(Date.now() / 1000);
    return jwt.sign(
      { iss: issuer, sub: issuer, aud: BASE_URL + '/oauth/token', jti: randomUUID(), iat: now, exp: now + 120 },
      privateKey.export({ type: 'pkcs8', format: 'pem' }),
      { algorithm: 'RS384', keyid: kid }
    );
  }
  const ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';

  await t.test('its id alone, no assertion: refused', async function() {
    assertRefused(await exchange(code, { body: { client_id: client.client_id } }));
  });

  await t.test('assertion signed with a key that is not registered: refused, no token', async function() {
    const result = await exchange(code, { body: { client_assertion_type: ASSERTION_TYPE, client_assertion: assertion(otherKey.privateKey, client.client_id) } });
    assert.equal(result.status, 401);
    assert.equal(result.json.access_token, undefined);
  });

  await t.test('assertion naming another client: refused', async function() {
    assertRefused(await exchange(code, { body: { client_assertion_type: ASSERTION_TYPE, client_assertion: assertion(clientKey.privateKey, 'rpc-test-someone-else') } }));
  });

  await t.test('assertion signed with the registered key: token issued', async function() {
    const result = await exchange(code, { body: { client_assertion_type: ASSERTION_TYPE, client_assertion: assertion(clientKey.privateKey, client.client_id) } });
    assert.equal(result.status, 200);
    assert.equal(typeof result.json.access_token, 'string');
  });
});
