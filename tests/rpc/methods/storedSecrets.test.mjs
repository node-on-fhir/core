// tests/rpc/methods/storedSecrets.test.mjs
//
// OAuth client secrets, access tokens and refresh tokens are stored as hashes
// (security sweep 2026-12-22, H-1), and records written before that change
// keep working and are converted (server/lib/storedSecrets.js), against a
// booted dev/TEST_RUN server. Uses rpcTest.storedSecrets to see which shape a
// record is in (field names only, never values). Self-cleaning.
//
//   node --test tests/rpc/methods/storedSecrets.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { rpcCall, rpcEnvelope } from '../lib/rpcClient.mjs';
import { administratorRegistrationHeaders } from '../lib/oauthClients.mjs';

const BASE_URL = process.env.RPC_BASE_URL || 'http://localhost:3000';

function basic(clientId, clientSecret) {
  return 'Basic ' + Buffer.from(clientId + ':' + clientSecret).toString('base64');
}
async function introspect(token, authorization) {
  const response = await fetch(BASE_URL + '/authorizations/introspect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: authorization },
    body: new URLSearchParams({ token: token })
  });
  return { status: response.status, body: await response.json().catch(function() { return null; }) };
}

test('stored OAuth secrets', async function(t) {
  const helper = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-secrets-helper', roles: ['user'] });
  const options = { token: helper.token };
  const clientIds = [];
  function fixture(action, extra) {
    return rpcCall('rpcTest.storedSecrets', Object.assign({ action: action }, extra || {}), options);
  }

  t.after(async function() {
    for (const clientId of clientIds) {
      await rpcEnvelope('rpcTest.storedSecrets', { action: 'remove', clientId: clientId }, options);
    }
  });

  await t.test('a newly registered client\'s secret is stored only as a hash', async function() {
    const response = await fetch(BASE_URL + '/oauth/registration', {
      method: 'POST',
      headers: await administratorRegistrationHeaders(),
      body: JSON.stringify({
        client_name: 'access-test-secrets registered', redirect_uris: ['https://example.org/callback'],
        grant_types: ['authorization_code'], token_endpoint_auth_method: 'client_secret_basic', scope: 'patient/Patient.read'
      })
    });
    const client = await response.json();
    assert.equal(typeof client.client_secret, 'string', 'the secret comes back once, at registration: ' + JSON.stringify(client).slice(0, 200));
    clientIds.push(client.client_id);

    const shape = await fixture('shape', { clientId: client.client_id });
    assert.deepEqual(shape.plain, [], 'nothing is stored as issued');
    assert.deepEqual(shape.hashed, ['client_secret']);
    assert.equal((await fixture('contains', { clientId: client.client_id, needle: client.client_secret })).contains, false, 'the secret is not in the record');

    // and it still authenticates the client
    const good = await introspect('access-test-no-such-token', basic(client.client_id, client.client_secret));
    assert.equal(good.status, 200);
    const bad = await introspect('access-test-no-such-token', basic(client.client_id, client.client_secret + 'x'));
    assert.equal(bad.status, 401);
  });

  await t.test('a record from before the change keeps working, and is converted when its token is used', async function() {
    const old = await fixture('seedOldShape');
    clientIds.push(old.clientId);
    assert.deepEqual((await fixture('shape', { clientId: old.clientId })).plain.sort(), ['access_token', 'client_secret', 'refresh_token']);

    // The old-shape secret authenticates, and the old-shape access token is found.
    const result = await introspect(old.access_token, basic(old.clientId, old.client_secret));
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.active, true, JSON.stringify(result.body));

    const shape = await fixture('shape', { clientId: old.clientId });
    assert.deepEqual(shape.plain, [], 'looking the token up converted the record');
    assert.deepEqual(shape.hashed.sort(), ['access_token', 'client_secret', 'refresh_token']);
    for (const value of [old.access_token, old.refresh_token, old.client_secret]) {
      assert.equal((await fixture('contains', { clientId: old.clientId, needle: value })).contains, false);
    }

    // The same credentials still work against the converted record.
    const again = await introspect(old.access_token, basic(old.clientId, old.client_secret));
    assert.equal(again.body.active, true);
    const asBearer = await introspect(old.access_token, 'Bearer ' + old.access_token);
    assert.equal(asBearer.body.active, true);
  });

  await t.test('refreshing issues new tokens that are stored only as hashes', async function() {
    const old = await fixture('seedOldShape');
    clientIds.push(old.clientId);
    const response = await fetch(BASE_URL + '/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: basic(old.clientId, old.client_secret) },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: old.refresh_token })
    });
    const tokens = await response.json();
    assert.equal(response.status, 200, JSON.stringify(tokens));
    assert.equal(typeof tokens.access_token, 'string');
    assert.notEqual(tokens.access_token, old.access_token);

    const shape = await fixture('shape', { clientId: old.clientId });
    assert.deepEqual(shape.plain, []);
    for (const value of [tokens.access_token, tokens.refresh_token, old.refresh_token]) {
      assert.equal((await fixture('contains', { clientId: old.clientId, needle: value })).contains, false);
    }
    assert.equal((await introspect(tokens.access_token, 'Bearer ' + tokens.access_token)).body.active, true, 'the new token works');
    assert.notEqual((await introspect(old.access_token, basic(old.clientId, old.client_secret))).body.active, true, 'the replaced token does not');

    // the old refresh token was replaced
    const replay = await fetch(BASE_URL + '/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: basic(old.clientId, old.client_secret) },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: old.refresh_token })
    });
    assert.equal(replay.status, 400);
  });

  await t.test('the startup conversion converts records nobody has touched', async function() {
    const old = await fixture('seedOldShape');
    clientIds.push(old.clientId);
    const outcome = await fixture('convert');
    assert.ok(outcome.converted >= 1, JSON.stringify(outcome));
    assert.equal(outcome.remaining, 0, 'nothing is left in the old shape');
    const shape = await fixture('shape', { clientId: old.clientId });
    assert.deepEqual(shape.plain, []);
    assert.deepEqual(shape.hashed.sort(), ['access_token', 'client_secret', 'refresh_token']);
    assert.equal((await introspect(old.access_token, basic(old.clientId, old.client_secret))).body.active, true, 'the same credentials still work');
    assert.deepEqual(await fixture('convert'), { converted: 0, remaining: 0 }, 'running it again changes nothing');
  });

  await t.test('revoking removes the token in both shapes', async function() {
    const old = await fixture('seedOldShape');
    clientIds.push(old.clientId);
    const response = await fetch(BASE_URL + '/authorizations/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: basic(old.clientId, old.client_secret) },
      body: new URLSearchParams({ token: old.access_token })
    });
    assert.equal(response.status, 200);
    const shape = await fixture('shape', { clientId: old.clientId });
    assert.deepEqual(shape.plain, []);
    assert.deepEqual(shape.hashed, ['client_secret'], 'only the client secret is left');
    assert.notEqual((await introspect(old.access_token, basic(old.clientId, old.client_secret))).body.active, true);
  });
});
