// tests/rpc/methods/clientVerification.test.mjs
//
// What a self-registered (unverified) OAuth client may do (security sweep
// 2026-12-22, finding C-4), against a booted dev/TEST_RUN server:
//   - registration stays open, but stores verified:false unless an
//     administrator's login is presented
//   - an unverified client cannot use client_credentials
//   - an authorization-code token never carries a system/ scope, so it cannot
//     reach bulk export
//   - Basic auth names a client only when it is verified AND has a role
//
//   node --test tests/rpc/methods/clientVerification.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { rpcCall, rpcEnvelope, BASE_URL, RPC_URL } from '../lib/rpcClient.mjs';
import { ddpSubscribe, hasWebSocket } from '../lib/ddpClient.mjs';
import { approveAtPicker } from '../lib/oauthCode.mjs';

const jwt = createRequire(import.meta.url)('jsonwebtoken');
const ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
const REDIRECT_URI = 'https://rpc-test.example/cb';

async function register(body, loginToken) {
  const headers = { 'Content-Type': 'application/json' };
  if (loginToken) { headers['Authorization'] = 'Bearer ' + loginToken; }
  const response = await fetch(BASE_URL + '/oauth/registration', { method: 'POST', headers, body: JSON.stringify(body) });
  assert.equal(response.status, 201);
  return response.json();
}

async function tokenRequest(params) {
  const response = await fetch(BASE_URL + '/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params)
  });
  const json = await response.json().catch(function() { return {}; });
  return { status: response.status, json: json };
}

// Who the server thinks is calling when this Authorization header is sent.
async function whoAmI(authorization) {
  const response = await fetch(RPC_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': authorization },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'rpcTest.echo', params: {} })
  });
  return (await response.json()).result;
}

function basic(clientId, secret) {
  return 'Basic ' + Buffer.from(clientId + ':' + secret).toString('base64');
}

test('unverified OAuth clients', async function(t) {
  const admin = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-client-admin', roles: ['admin'] });
  const patientUser = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-client-patient', roles: ['user', 'patient'] });
  const adminOptions = { token: admin.token };
  const smart = await (await fetch(BASE_URL + '/.well-known/smart-configuration')).json();
  const tokenEndpoint = smart.token_endpoint;

  async function storedClient(clientId) {
    for (let attempt = 0; attempt < 15; attempt++) {
      const published = await ddpSubscribe('OAuthClients', [], { loginToken: admin.token });
      const found = published.docs.find(function(doc) { return doc.client_id === clientId; });
      if (found) { return found; }
      await new Promise(function(resolve) { setTimeout(resolve, 500); });
    }
    return null;
  }

  function backendClientBody(key, kid) {
    return {
      client_name: 'access-test-backend-client',
      grant_types: ['client_credentials'],
      token_endpoint_auth_method: 'private_key_jwt',
      scope: 'system/*.read',
      jwks: { keys: [Object.assign(key.publicKey.export({ format: 'jwk' }), { kid: kid, alg: 'RS384', use: 'sig' })] }
    };
  }
  function assertion(clientId, key, kid) {
    const now = Math.floor(Date.now() / 1000);
    return jwt.sign(
      { iss: clientId, sub: clientId, aud: tokenEndpoint, jti: randomUUID(), iat: now, exp: now + 300 },
      key.privateKey.export({ type: 'pkcs8', format: 'pem' }),
      { algorithm: 'RS384', keyid: kid }
    );
  }
  function clientCredentials(clientId, key, kid) {
    return tokenRequest({ grant_type: 'client_credentials', client_assertion_type: ASSERTION_TYPE, client_assertion: assertion(clientId, key, kid) });
  }

  await t.test('registration: unverified by default, verified for an administrator', { skip: hasWebSocket ? false : 'needs a global WebSocket (Node 22+)' }, async function() {
    const body = { client_name: 'access-test-registration', redirect_uris: [REDIRECT_URI], grant_types: ['authorization_code'], response_types: ['code'], token_endpoint_auth_method: 'none' };
    const anonymous = await register(body);
    const byPatient = await register(body, patientUser.token);
    const byAdmin = await register(body, admin.token);
    assert.equal((await storedClient(anonymous.client_id)).verified, false);
    assert.equal((await storedClient(byPatient.client_id)).verified, false, 'a non-administrator login does not verify a client');
    assert.equal((await storedClient(byAdmin.client_id)).verified, true);
  });

  await t.test('registration cannot set verified or role from the request body', { skip: hasWebSocket ? false : 'needs a global WebSocket (Node 22+)' }, async function() {
    const sneaky = await register({
      client_name: 'access-test-sneaky', redirect_uris: [REDIRECT_URI], grant_types: ['authorization_code'],
      response_types: ['code'], token_endpoint_auth_method: 'none', verified: true, role: 'system'
    });
    const stored = await storedClient(sneaky.client_id);
    assert.equal(stored.verified, false);
    assert.equal(stored.role, undefined);
  });

  await t.test('client_credentials: refused for an unverified client, issued for a verified one', async function() {
    const key = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const kid = 'access-test-key-' + randomUUID();

    const unverified = await register(backendClientBody(key, kid));
    const refused = await clientCredentials(unverified.client_id, key, kid);
    assert.equal(refused.json.access_token, undefined, 'an unverified client must not get a token');
    assert.ok(refused.status >= 400, 'status ' + refused.status);

    const verified = await register(backendClientBody(key, kid), admin.token);
    const issued = await clientCredentials(verified.client_id, key, kid);
    assert.equal(issued.status, 200);
    assert.equal(typeof issued.json.access_token, 'string');

    // An administrator approving the first client afterwards lets it through.
    await rpcCall('oauthClients.validate', { oauthClientId: unverified.client_id }, adminOptions);
    const afterApproval = await clientCredentials(unverified.client_id, key, kid);
    assert.equal(afterApproval.status, 200);
  });

  await t.test('authorization_code: a system/ scope is never granted, and the token cannot reach bulk export', async function() {
    const client = await register({
      client_name: 'access-test-system-scope-client', redirect_uris: [REDIRECT_URI],
      grant_types: ['authorization_code'], response_types: ['code'], token_endpoint_auth_method: 'none',
      scope: 'system/*.read patient/Observation.rs'
    });

    const code = await approveAtPicker(client.client_id, REDIRECT_URI, 'system/*.read patient/Observation.rs');
    const issued = await tokenRequest({ grant_type: 'authorization_code', code: code, client_id: client.client_id, redirect_uri: REDIRECT_URI });
    assert.equal(issued.status, 200);
    assert.equal(String(issued.json.scope).includes('system/'), false, 'granted scope: ' + issued.json.scope);
    assert.ok(String(issued.json.scope).includes('patient/Observation.rs'), 'the patient scope is kept');

    const exported = await fetch(BASE_URL + '/baseR4/Group/access-test-group/$export', {
      headers: { 'Authorization': 'Bearer ' + issued.json.access_token, 'Accept': 'application/fhir+json', 'Prefer': 'respond-async' }
    });
    assert.ok(exported.status === 401 || exported.status === 403, 'bulk export must refuse, got ' + exported.status);

    // Asking for nothing but system scopes leaves nothing to approve.
    const onlySystem = await rpcEnvelope('oauth.completeWithPatient', {
      clientId: client.client_id, patientId: 'rpc-test-patient-mongo', patientFhirId: 'rpc-test-patient',
      state: 'rpc-test-state', redirectUri: REDIRECT_URI, scope: 'system/*.read'
    }, { token: (await rpcCall('rpcTest.mintLoginToken', { username: 'rpc-smoke-signing-practitioner', roles: ['healthcare practitioner'] })).token });
    assert.ok(onlySystem.error, 'a system-only request must be refused at approval');
  });

  await t.test('Basic auth: only a verified client with an assigned role is recognised', async function() {
    await rpcCall('rpcTest.accessControlFixture', { action: 'enableBasicAuth' }, adminOptions);
    try {
      const body = { client_name: 'access-test-basic-client', redirect_uris: [REDIRECT_URI], grant_types: ['authorization_code'], response_types: ['code'], token_endpoint_auth_method: 'client_secret_basic' };

      const unverified = await register(body);
      assert.ok(unverified.client_secret);
      const asUnverified = await whoAmI(basic(unverified.client_id, unverified.client_secret));
      assert.equal(asUnverified.userId, null, 'an unverified client must not be recognised, got role ' + asUnverified.role);

      const verified = await register(body, admin.token);
      const withoutRole = await whoAmI(basic(verified.client_id, verified.client_secret));
      assert.equal(withoutRole.userId, null, 'a verified client with no role must not be recognised, got role ' + withoutRole.role);

      const badRole = await rpcEnvelope('oauthClients.update', { oauthClientId: verified.client_id, updateData: { role: 'superuser' } }, adminOptions);
      assert.ok(badRole.error, 'an unknown role is refused');

      await rpcCall('oauthClients.update', { oauthClientId: verified.client_id, updateData: { role: 'healthcare provider' } }, adminOptions);
      const withRole = await whoAmI(basic(verified.client_id, verified.client_secret));
      assert.equal(withRole.userId, verified.client_id);
      assert.equal(withRole.role, 'healthcare provider');

      const wrongSecret = await whoAmI(basic(verified.client_id, 'not-the-secret'));
      assert.equal(wrongSecret.userId, null);
    } finally {
      await rpcCall('rpcTest.accessControlFixture', { action: 'restoreBasicAuth' }, adminOptions);
    }
  });

  await t.test('a non-administrator cannot assign a client role', async function() {
    const client = await register({ client_name: 'access-test-role-client', redirect_uris: [REDIRECT_URI], grant_types: ['authorization_code'], response_types: ['code'], token_endpoint_auth_method: 'none' });
    const refused = await rpcEnvelope('oauthClients.update', { oauthClientId: client.client_id, updateData: { role: 'system' } }, { token: patientUser.token });
    assert.ok(refused.error);
  });
});
