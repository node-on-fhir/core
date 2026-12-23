// tests/rpc/methods/securityAuditEvents.test.mjs
//
// Security audit events for the token lifecycle (security sweep 2026-12-22,
// M-3), against a booted dev/TEST_RUN server. Token refresh, refusal,
// introspection and revocation, and a bearer credential presented to the FHIR
// API, are written to the audit trail when settings.private.modules.AuditEvents
// is set, and not at all when it is not. Before the fix they went to the
// application log only.
// The test asks the server which way it is configured and asserts that case;
// the CI settings file (settings.honeycomb.tdd.json) turns the trail on and
// leaves out successful request authentications.
// Uses rpcTest.storedSecrets (access-test- records only). The test client is
// removed afterwards; its audit events stay, as audit events do.
//
//   node --test tests/rpc/methods/securityAuditEvents.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { rpcCall, rpcEnvelope, BASE_URL } from '../lib/rpcClient.mjs';

function basic(clientId, clientSecret) {
  return 'Basic ' + Buffer.from(clientId + ':' + clientSecret).toString('base64');
}

async function post(path, params, authorization) {
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
  if (authorization) { headers.Authorization = authorization; }
  const response = await fetch(BASE_URL + path, { method: 'POST', headers: headers, body: new URLSearchParams(params) });
  return { status: response.status, json: await response.json().catch(function() { return {}; }) };
}

test('security audit events for the token lifecycle', async function(t) {
  const helper = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-audit-trail-helper', roles: ['user'] });
  const options = { token: helper.token };
  const client = await rpcCall('rpcTest.storedSecrets', { action: 'seedOldShape' }, options);
  const authorization = basic(client.clientId, client.client_secret);

  t.after(async function() {
    await rpcEnvelope('rpcTest.storedSecrets', { action: 'remove', clientId: client.clientId }, options);
  });

  // refused (no client authentication), then refreshed
  const refused = await post('/oauth/token', { grant_type: 'refresh_token', refresh_token: client.refresh_token });
  assert.equal(refused.status, 401, JSON.stringify(refused.json));
  const refreshed = await post('/oauth/token', { grant_type: 'refresh_token', refresh_token: client.refresh_token }, authorization);
  assert.equal(refreshed.status, 200, JSON.stringify(refreshed.json));

  // the new access token presented to the FHIR API, then introspected, then revoked
  const fhir = await fetch(BASE_URL + '/baseR4/Patient?_count=1', { headers: { Authorization: 'Bearer ' + refreshed.json.access_token, Accept: 'application/fhir+json' } });
  await fhir.text();
  const introspected = await post('/authorizations/introspect', { token: refreshed.json.access_token }, authorization);
  assert.equal(introspected.json.active, true, JSON.stringify(introspected.json));
  const revoked = await post('/authorizations/revoke', { token: refreshed.json.access_token });
  assert.equal(revoked.status, 200);

  const trail = await rpcCall('rpcTest.storedSecrets', { action: 'securityEvents', clientId: client.clientId, needle: refreshed.json.access_token }, options);
  const codes = trail.events.map(function(event) { return event.code; });

  if (!trail.enabled) {
    await t.test('trail off: nothing is recorded', function() {
      assert.deepEqual(trail.events, []);
    });
    return;
  }

  await t.test('trail on: each step is recorded, in order', function() {
    for (const expected of ['token-refused', 'token-refreshed', 'token-introspected', 'token-revoked']) {
      assert.ok(codes.includes(expected), expected + ' is recorded; got ' + JSON.stringify(codes));
    }
    // A successful request authentication is recorded unless the deployment
    // leaves those out (recordAuthenticationSuccess: false, as the CI settings
    // do: every FHIR request from every suite would otherwise write one).
    assert.equal(codes.includes('request-authenticated'), trail.recordsAuthenticationSuccess,
      'request-authenticated recorded: ' + codes.includes('request-authenticated') + ', configured: ' + trail.recordsAuthenticationSuccess);
    assert.ok(codes.indexOf('token-refused') < codes.indexOf('token-refreshed'));
    assert.ok(codes.indexOf('token-refreshed') < codes.indexOf('token-revoked'));
  });

  await t.test('a refusal is a failure, a refresh is a success, and both name the grant', function() {
    const refusal = trail.events.find(function(event) { return event.code === 'token-refused'; });
    const refresh = trail.events.find(function(event) { return event.code === 'token-refreshed'; });
    assert.equal(refusal.outcome, '4');
    assert.equal(refresh.outcome, '0');
    assert.equal(refusal.grant, 'refresh_token');
    assert.equal(refresh.grant, 'refresh_token');
    assert.equal(refresh.hasAddress, true);
  });

  await t.test('no event contains a token or the client secret', async function() {
    assert.equal(trail.contains, false, 'the new access token is not in the trail');
    for (const needle of [client.refresh_token, client.access_token, client.client_secret, refreshed.json.refresh_token]) {
      const check = await rpcCall('rpcTest.storedSecrets', { action: 'securityEvents', clientId: client.clientId, needle: needle }, options);
      assert.equal(check.contains, false);
    }
  });
});
