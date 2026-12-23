// tests/rpc/methods/refreshGrantRules.test.mjs
//
// refresh_token grant at POST /oauth/token (security sweep 2026-12-22, M-2),
// against a booted dev/TEST_RUN server:
//   - a confidential client must authenticate, as it does for a code;
//   - a public client is identified by the refresh token itself;
//   - a refresh token has an idle limit and an absolute limit, and rotating
//     it does not extend the absolute one.
// Before the fix the client was found by the refresh token alone and never
// authenticated, and a refresh token had no lifetime unless the approval
// passed sessionDurationMinutes.
// Uses rpcTest.storedSecrets (access-test- records only). Self-cleaning.
//
//   node --test tests/rpc/methods/refreshGrantRules.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { rpcCall, rpcEnvelope, BASE_URL } from '../lib/rpcClient.mjs';
import { approveAtPicker } from '../lib/oauthCode.mjs';

const REDIRECT_URI = 'https://rpc-test.example/cb';

function basic(clientId, clientSecret) {
  return { Authorization: 'Basic ' + Buffer.from(clientId + ':' + clientSecret).toString('base64') };
}

async function token(params, headers) {
  const response = await fetch(BASE_URL + '/oauth/token', {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/x-www-form-urlencoded' }, headers || {}),
    body: new URLSearchParams(params)
  });
  return { status: response.status, json: await response.json().catch(function() { return {}; }) };
}

function refresh(refreshToken, headers, extra) {
  return token(Object.assign({ grant_type: 'refresh_token', refresh_token: refreshToken }, extra || {}), headers);
}

function assertClientRefused(result) {
  assert.equal(result.status, 401, JSON.stringify(result.json));
  assert.equal(result.json.error, 'invalid_client');
  assert.equal(result.json.access_token, undefined);
  assert.equal(result.json.refresh_token, undefined);
}

function assertExpired(result) {
  assert.equal(result.status, 400, JSON.stringify(result.json));
  assert.equal(result.json.error, 'invalid_grant');
  assert.equal(result.json.access_token, undefined);
}

test('refresh_token grant', async function(t) {
  const helper = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-refresh-helper', roles: ['user'] });
  const clientIds = [];
  function fixture(action, extra) {
    return rpcCall('rpcTest.storedSecrets', Object.assign({ action: action }, extra || {}), { token: helper.token });
  }
  async function confidentialClient() {
    const client = await fixture('seedOldShape');
    clientIds.push(client.clientId);
    return client;
  }

  t.after(async function() {
    for (const clientId of clientIds) {
      await rpcEnvelope('rpcTest.storedSecrets', { action: 'remove', clientId: clientId }, { token: helper.token });
    }
  });

  await t.test('a confidential client must authenticate, and a refused request uses nothing up', async function() {
    const client = await confidentialClient();
    const other = await confidentialClient();

    assertClientRefused(await refresh(client.refresh_token));
    assertClientRefused(await refresh(client.refresh_token, null, { client_id: client.clientId }));
    assertClientRefused(await refresh(client.refresh_token, basic(client.clientId, client.client_secret + 'x')));
    assertClientRefused(await refresh(client.refresh_token, basic(other.clientId, other.client_secret)));

    const good = await refresh(client.refresh_token, basic(client.clientId, client.client_secret));
    assert.equal(good.status, 200, JSON.stringify(good.json));
    assert.equal(typeof good.json.access_token, 'string');
    assert.equal(typeof good.json.refresh_token, 'string');
    assert.notEqual(good.json.refresh_token, client.refresh_token);
  });

  await t.test('a refresh token is used once', async function() {
    const client = await confidentialClient();
    const headers = basic(client.clientId, client.client_secret);
    const outcomes = await Promise.all([refresh(client.refresh_token, headers), refresh(client.refresh_token, headers)]);
    assert.equal(outcomes.filter(function(outcome) { return outcome.status === 200; }).length, 1, 'two racing requests yield one new pair');
    assert.equal((await refresh(client.refresh_token, headers)).status, 400);
  });

  await t.test('a public client is identified by its refresh token; naming another client is refused', async function() {
    const registration = await fetch(BASE_URL + '/oauth/registration', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'rpc-test-refresh-public-client', redirect_uris: [REDIRECT_URI],
        grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none'
      })
    });
    assert.equal(registration.status, 201);
    const client = await registration.json();
    const code = await approveAtPicker(client.client_id, REDIRECT_URI, 'patient/Observation.rs offline_access');
    const issued = await token({ grant_type: 'authorization_code', code: code, client_id: client.client_id, redirect_uri: REDIRECT_URI });
    assert.equal(issued.status, 200, JSON.stringify(issued.json));
    assert.equal(typeof issued.json.refresh_token, 'string');

    assertClientRefused(await refresh(issued.json.refresh_token, null, { client_id: 'someone-else' }));

    const unnamed = await refresh(issued.json.refresh_token);
    assert.equal(unnamed.status, 200, JSON.stringify(unnamed.json));
    const named = await refresh(unnamed.json.refresh_token, null, { client_id: client.client_id });
    assert.equal(named.status, 200, JSON.stringify(named.json));
  });

  await t.test('a refresh token left unused past the idle limit is refused', async function() {
    const client = await confidentialClient();
    await fixture('ageRefreshToken', { clientId: client.clientId, issuedDaysAgo: 91, startedDaysAgo: 91 });
    assertExpired(await refresh(client.refresh_token, basic(client.clientId, client.client_secret)));
  });

  await t.test('rotation restarts the idle clock but not the absolute one', async function() {
    const client = await confidentialClient();
    const headers = basic(client.clientId, client.client_secret);
    await fixture('ageRefreshToken', { clientId: client.clientId, issuedDaysAgo: 30, startedDaysAgo: 100 });
    const before = await fixture('refreshTimes', { clientId: client.clientId });

    const refreshed = await refresh(client.refresh_token, headers);
    assert.equal(refreshed.status, 200, JSON.stringify(refreshed.json));
    const after = await fixture('refreshTimes', { clientId: client.clientId });
    assert.equal(after.startedAt, before.startedAt, 'the start of the authorization is kept');
    assert.ok(new Date(after.issuedAt) > new Date(before.issuedAt), 'the idle clock restarted');

    await fixture('ageRefreshToken', { clientId: client.clientId, issuedDaysAgo: 1, startedDaysAgo: 181 });
    assertExpired(await refresh(refreshed.json.refresh_token, headers));
  });

  await t.test('a record from before these clocks existed is stamped when it is refreshed', async function() {
    const client = await confidentialClient();
    assert.deepEqual(await fixture('refreshTimes', { clientId: client.clientId }), { issuedAt: null, startedAt: null });
    const refreshed = await refresh(client.refresh_token, basic(client.clientId, client.client_secret));
    assert.equal(refreshed.status, 200, JSON.stringify(refreshed.json));
    const times = await fixture('refreshTimes', { clientId: client.clientId });
    assert.ok(times.issuedAt && times.startedAt, JSON.stringify(times));
  });
});
