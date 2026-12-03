// tests/rpc/methods/codeGrantCodeRules.test.mjs
//
// authorization_code grant at POST /oauth/token: a code is redeemed once, and
// the token request's redirect_uri must be the one the code was issued for.
// Runs the real authorize -> token exchange with a public client registered
// for this run (two registered redirect URIs).

import test from 'node:test';
import assert from 'node:assert/strict';
import { BASE_URL } from '../lib/rpcClient.mjs';

const REDIRECT_URI = 'https://rpc-test.example/cb';
const OTHER_REGISTERED_URI = 'https://rpc-test.example/other';

async function registerPublicClient() {
  const response = await fetch(BASE_URL + '/oauth/registration', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'rpc-test-code-rules-client',
      redirect_uris: [REDIRECT_URI, OTHER_REGISTERED_URI],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none'
    })
  });
  assert.equal(response.status, 201);
  return response.json();
}

async function authorize(clientId, scope) {
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    state: 'rpc-test-state',
    scope: scope || 'patient/Observation.rs',
    patient: 'rpc-test-patient'
  });
  const response = await fetch(BASE_URL + '/oauth/authorize?' + query, { redirect: 'manual' });
  const location = response.headers.get('location') || '';
  if (!location.startsWith(REDIRECT_URI)) { return null; }
  return new URL(location).searchParams.get('code');
}

async function token(params) {
  const response = await fetch(BASE_URL + '/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params)
  });
  const json = await response.json().catch(function() { return {}; });
  return { status: response.status, json: json };
}

function assertInvalidGrant(result) {
  assert.equal(result.status, 400);
  assert.equal(result.json.error, 'invalid_grant');
  assert.equal(result.json.access_token, undefined);
}

test('an authorization code is bound to its redirect_uri and redeemed once', async function(t) {
  const client = await registerPublicClient();
  const code = await authorize(client.client_id);
  if (!code) {
    t.skip('this server does not issue an authorization code to an unattended request');
    return;
  }
  const base = { grant_type: 'authorization_code', code: code, client_id: client.client_id };

  await t.test('a different registered redirect_uri: refused', async function() {
    assertInvalidGrant(await token(Object.assign({ redirect_uri: OTHER_REGISTERED_URI }, base)));
  });

  await t.test('an unregistered redirect_uri: refused', async function() {
    assertInvalidGrant(await token(Object.assign({ redirect_uri: 'https://attacker.example/cb' }, base)));
  });

  await t.test('no redirect_uri: refused', async function() {
    assertInvalidGrant(await token(base));
  });

  await t.test('the matching redirect_uri: token issued', async function() {
    const result = await token(Object.assign({ redirect_uri: REDIRECT_URI }, base));
    assert.equal(result.status, 200);
    assert.equal(typeof result.json.access_token, 'string');
  });

  await t.test('the same code a second time: refused', async function() {
    const result = await token(Object.assign({ redirect_uri: REDIRECT_URI }, base));
    assert.ok(result.status === 400 || result.status === 401, 'got ' + result.status);
    assert.equal(result.json.access_token, undefined);
  });
});

test('a refresh token keeps working for an active authorization', async function(t) {
  const client = await registerPublicClient();
  const code = await authorize(client.client_id, 'patient/Observation.rs offline_access');
  if (!code) {
    t.skip('this server does not issue an authorization code to an unattended request');
    return;
  }
  const issued = await token({ grant_type: 'authorization_code', code: code, client_id: client.client_id, redirect_uri: REDIRECT_URI });
  assert.equal(issued.status, 200);
  assert.equal(typeof issued.json.refresh_token, 'string', 'offline_access must yield a refresh token');

  const refreshed = await token({ grant_type: 'refresh_token', refresh_token: issued.json.refresh_token, client_id: client.client_id });
  assert.equal(refreshed.status, 200);
  assert.equal(typeof refreshed.json.access_token, 'string');
  assert.notEqual(refreshed.json.access_token, issued.json.access_token);
});

test('a token request without a usable code issues nothing', async function() {
  for (const params of [
    { grant_type: 'authorization_code', redirect_uri: REDIRECT_URI },
    { grant_type: 'authorization_code', code: '', redirect_uri: REDIRECT_URI },
    { grant_type: 'authorization_code', code: 'rpc-test-no-such-code', redirect_uri: REDIRECT_URI }
  ]) {
    const result = await token(params);
    assert.ok(result.status >= 400 && result.status < 500, 'got ' + result.status);
    assert.equal(result.json.access_token, undefined);
  }
});
