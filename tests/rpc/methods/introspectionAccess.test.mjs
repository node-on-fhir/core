// tests/rpc/methods/introspectionAccess.test.mjs
//
// POST /authorizations/introspect: the caller must authenticate, and learns
// only about tokens that are theirs (an admin about any).

import test from 'node:test';
import assert from 'node:assert/strict';
import { rpcCall, BASE_URL } from '../lib/rpcClient.mjs';
import { approveAtPicker } from '../lib/oauthCode.mjs';

const REDIRECT_URI = 'https://rpc-test.example/cb';

function basic(id, secret) {
  return 'Basic ' + Buffer.from(id + ':' + secret).toString('base64');
}

async function registerConfidentialClient() {
  const response = await fetch(BASE_URL + '/oauth/registration', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'rpc-test-introspection-client',
      redirect_uris: [REDIRECT_URI],
      grant_types: ['authorization_code'],
      response_types: ['code'],
      token_endpoint_auth_method: 'client_secret_basic'
    })
  });
  assert.equal(response.status, 201);
  return response.json();
}

async function accessTokenFor(client) {
  const code = await approveAtPicker(client.client_id, REDIRECT_URI, 'launch/patient patient/Observation.rs');
  const response = await fetch(BASE_URL + '/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: basic(client.client_id, client.client_secret) },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: code, redirect_uri: REDIRECT_URI })
  });
  assert.equal(response.status, 200);
  return (await response.json()).access_token;
}

async function introspect(token, authorization) {
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
  if (authorization) { headers.Authorization = authorization; }
  const response = await fetch(BASE_URL + '/authorizations/introspect', { method: 'POST', headers: headers, body: new URLSearchParams({ token: token }) });
  const json = await response.json().catch(function() { return {}; });
  return { status: response.status, json: json };
}

test('token introspection requires an authenticated caller', async function(t) {
  const clientA = await registerConfidentialClient();
  const clientB = await registerConfidentialClient();
  const tokenA = await accessTokenFor(clientA);
  const tokenB = await accessTokenFor(clientB);
  const admin = await rpcCall('rpcTest.mintLoginToken', { username: 'rpc-smoke-signing-admin', roles: ['admin'] });
  const user = await rpcCall('rpcTest.mintLoginToken', { username: 'rpc-smoke-signing-user', roles: ['user'] });

  function assertUnauthenticated(result) {
    assert.equal(result.status, 401);
    assert.equal(result.json.active, undefined);
    assert.equal(result.json.scope, undefined);
    assert.equal(result.json.patient, undefined);
  }
  function assertInactive(result) {
    assert.equal(result.status, 200);
    assert.deepEqual(result.json, { active: false });
  }

  await t.test('no credentials: 401', async function() {
    assertUnauthenticated(await introspect(tokenA));
  });

  await t.test('wrong client secret: 401', async function() {
    assertUnauthenticated(await introspect(tokenA, basic(clientA.client_id, 'not-the-secret')));
  });

  await t.test('a bearer value that is not a token: 401', async function() {
    assertUnauthenticated(await introspect(tokenA, 'Bearer rpc-test-not-a-token'));
  });

  await t.test('a signed-in user without an administrative role: 401', async function() {
    assertUnauthenticated(await introspect(tokenA, 'Bearer ' + user.token));
  });

  await t.test('the client itself, by its secret: active, with its claims', async function() {
    const result = await introspect(tokenA, basic(clientA.client_id, clientA.client_secret));
    assert.equal(result.status, 200);
    assert.equal(result.json.active, true);
    assert.equal(result.json.client_id, clientA.client_id);
    assert.equal(result.json.patient, 'rpc-test-patient');
  });

  await t.test('the token holder, presenting the token: active', async function() {
    const result = await introspect(tokenA, 'Bearer ' + tokenA);
    assert.equal(result.status, 200);
    assert.equal(result.json.active, true);
  });

  await t.test('another client asking about a token that is not its own: inactive, nothing else', async function() {
    assertInactive(await introspect(tokenA, basic(clientB.client_id, clientB.client_secret)));
    assertInactive(await introspect(tokenA, 'Bearer ' + tokenB));
  });

  await t.test('an admin may ask about any token', async function() {
    const result = await introspect(tokenA, 'Bearer ' + admin.token);
    assert.equal(result.status, 200);
    assert.equal(result.json.active, true);
  });

  await t.test('an unknown token is inactive for an authenticated caller', async function() {
    assertInactive(await introspect('rpc-test-no-such-token', 'Bearer ' + admin.token));
  });
});
