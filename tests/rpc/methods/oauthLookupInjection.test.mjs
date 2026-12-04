// tests/rpc/methods/oauthLookupInjection.test.mjs
//
// The OAuth endpoints look records up by values taken from the request
// (client id, authorization code, refresh token, token). Those values must be
// plain strings: a JSON body or a bracketed query string can carry an object
// such as { "$ne": null }, which as a database query value would match some
// other party's record. Every such request must be refused without issuing or
// changing anything.

import test from 'node:test';
import assert from 'node:assert/strict';
import { rpcCall, rpcEnvelope, BASE_URL } from '../lib/rpcClient.mjs';
import { practitionerLoginToken } from '../lib/oauthCode.mjs';

const MATCH_ANYTHING = { $ne: null };

async function postJson(path, body, headers) {
  const response = await fetch(BASE_URL + path, {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' }, headers || {}),
    body: JSON.stringify(body)
  });
  const json = await response.json().catch(function() { return {}; });
  return { status: response.status, json: json };
}

test('token endpoint: an object is never a refresh token or a code', async function(t) {
  await t.test('refresh_token grant', async function() {
    const result = await postJson('/oauth/token', { grant_type: 'refresh_token', refresh_token: MATCH_ANYTHING });
    assert.equal(result.status, 400);
    assert.equal(result.json.access_token, undefined);
    assert.equal(result.json.refresh_token, undefined);
  });

  await t.test('authorization_code grant', async function() {
    const result = await postJson('/oauth/token', { grant_type: 'authorization_code', code: MATCH_ANYTHING, redirect_uri: 'https://rpc-test.example/cb' });
    assert.ok(result.status >= 400 && result.status < 500, 'got ' + result.status);
    assert.equal(result.json.access_token, undefined);
  });

  await t.test('authorization_code grant with an object client_id', async function() {
    const result = await postJson('/oauth/token', { grant_type: 'authorization_code', code: 'rpc-test-no-such-code', client_id: MATCH_ANYTHING });
    assert.ok(result.status >= 400 && result.status < 500, 'got ' + result.status);
    assert.equal(result.json.access_token, undefined);
  });
});

test('introspection: an object is never a token', async function() {
  const admin = await rpcCall('rpcTest.mintLoginToken', { username: 'rpc-smoke-signing-admin', roles: ['admin'] });
  const result = await postJson('/authorizations/introspect', { token: MATCH_ANYTHING }, { Authorization: 'Bearer ' + admin.token });
  assert.equal(result.status, 200);
  assert.deepEqual(result.json, { active: false });
});

test('revocation: an object is never a token', async function() {
  const result = await postJson('/authorizations/revoke', { token: MATCH_ANYTHING });
  assert.equal(result.status, 400);
});

test('authorize: an object is never a client id', async function() {
  const response = await fetch(BASE_URL + '/oauth/authorize?response_type=code&state=s&client_id[$ne]=', { redirect: 'manual' });
  assert.ok(response.status >= 400 && response.status < 500, 'got ' + response.status);
  assert.equal(response.headers.get('location'), null);
});

test('oauth methods: an object is never a client id', async function(t) {
  const token = await practitionerLoginToken();
  for (const method of [
    { name: 'oauth.completeWithPatient', params: { clientId: MATCH_ANYTHING, patientId: 'rpc-test-patient-mongo', patientFhirId: 'rpc-test-patient', state: 's', redirectUri: 'https://rpc-test.example/cb' } },
    { name: 'oauth.createEhrLaunchContext', params: { clientId: MATCH_ANYTHING, patientId: 'rpc-test-patient-mongo', patientFhirId: 'rpc-test-patient' } }
  ]) {
    await t.test(method.name, async function() {
      const e = await rpcEnvelope(method.name, method.params, { token: token });
      assert.ok(e.error, 'must be refused');
      assert.equal(e.result, undefined);
      assert.equal(e.error.data && e.error.data.error, 'invalid_client');
    });
  }
});
