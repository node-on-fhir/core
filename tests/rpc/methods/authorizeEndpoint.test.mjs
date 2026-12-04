// tests/rpc/methods/authorizeEndpoint.test.mjs
//
// /oauth/authorize is reached by a plain browser navigation with no login. It
// must never hand out an authorization code on its own:
//   - a request naming a patient gets no code; the user is sent to the picker;
//   - a made-up `launch` value gets no code;
//   - a real launch token, created by a signed-in clinician, gets one code,
//     once, bound to the patient that clinician chose;
//   - the browser is never redirected to a redirect_uri the client did not
//     register.

import test from 'node:test';
import assert from 'node:assert/strict';
import { rpcCall, BASE_URL } from '../lib/rpcClient.mjs';
import { practitionerLoginToken } from '../lib/oauthCode.mjs';

const REDIRECT_URI = 'https://rpc-test.example/cb';
const ATTACKER_URI = 'https://attacker.example/cb';

async function registerPublicClient() {
  const response = await fetch(BASE_URL + '/oauth/registration', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'rpc-test-authorize-client',
      redirect_uris: [REDIRECT_URI],
      grant_types: ['authorization_code'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      launch_uri: 'https://rpc-test.example/launch'
    })
  });
  assert.equal(response.status, 201);
  return response.json();
}

async function authorize(params) {
  const response = await fetch(BASE_URL + '/oauth/authorize?' + new URLSearchParams(params), { redirect: 'manual' });
  const location = response.headers.get('location') || '';
  return { status: response.status, location: location, url: location ? new URL(location) : null };
}

function assertNoCode(result) {
  assert.ok(result.status < 500, 'got ' + result.status);
  if (result.url) {
    assert.equal(result.url.searchParams.get('code'), null, 'an authorization code was issued: ' + result.location.replace(/code=[^&]+/, 'code=<set>'));
  }
}

function assertNotSentToAttacker(result) {
  assert.ok(result.status < 500, 'got ' + result.status);
  assert.notEqual(result.url ? result.url.hostname : null, 'attacker.example', 'redirected to an unregistered redirect_uri');
}

test('/oauth/authorize does not issue a code to an unattended request', async function(t) {
  const client = await registerPublicClient();
  const base = { response_type: 'code', client_id: client.client_id, redirect_uri: REDIRECT_URI, state: 'st-1' };

  await t.test('naming a patient: no code, sent to the picker', async function() {
    const result = await authorize(Object.assign({ scope: 'patient/Observation.rs', patient: 'rpc-test-patient' }, base));
    assertNoCode(result);
    assert.equal(result.status, 302);
    assert.ok(result.location.startsWith(BASE_URL + '/oauth-patient-picker'), 'expected the picker, got ' + result.location);
    assert.equal(result.url.searchParams.get('client_id'), client.client_id);
    assert.equal(result.url.searchParams.get('redirect_uri'), REDIRECT_URI);
  });

  await t.test('no patient scope at all: still no code', async function() {
    assertNoCode(await authorize(Object.assign({ scope: 'user/Observation.rs' }, base)));
    assertNoCode(await authorize(base));
  });

  await t.test('a made-up launch value: no code, error returned to the registered redirect', async function() {
    const result = await authorize(Object.assign({ scope: 'launch patient/Observation.rs', launch: 'rpc-test-made-up-launch' }, base));
    assertNoCode(result);
    assert.ok(result.location.startsWith(REDIRECT_URI + '?'));
    assert.equal(result.url.searchParams.get('error'), 'access_denied');
    assert.equal(result.url.searchParams.get('state'), 'st-1');
  });
});

test('/oauth/authorize redirects only to a registered redirect_uri', async function(t) {
  const client = await registerPublicClient();
  const base = { response_type: 'code', client_id: client.client_id, state: 'st-2', scope: 'patient/Observation.rs' };

  await t.test('bad aud with an unregistered redirect_uri', async function() {
    assertNotSentToAttacker(await authorize(Object.assign({ redirect_uri: ATTACKER_URI, aud: 'https://wrong.example/fhir' }, base)));
  });

  await t.test('missing state with an unregistered redirect_uri', async function() {
    const params = Object.assign({ redirect_uri: ATTACKER_URI }, base);
    delete params.state;
    assertNotSentToAttacker(await authorize(params));
  });

  await t.test('unregistered redirect_uri on an otherwise good request', async function() {
    const result = await authorize(Object.assign({ redirect_uri: ATTACKER_URI }, base));
    assertNotSentToAttacker(result);
    assert.equal(result.status, 412);
  });

  await t.test('bad aud with the registered redirect_uri: error goes there', async function() {
    const result = await authorize(Object.assign({ redirect_uri: REDIRECT_URI, aud: 'https://wrong.example/fhir' }, base));
    assert.ok(result.location.startsWith(REDIRECT_URI + '?'));
    assert.equal(result.url.searchParams.get('error'), 'invalid_request');
    assertNoCode(result);
  });

  await t.test('missing state with the registered redirect_uri: an error, not a crash', async function() {
    const params = Object.assign({ redirect_uri: REDIRECT_URI }, base);
    delete params.state;
    const result = await authorize(params);
    assertNoCode(result);
    assert.ok(result.location.startsWith(REDIRECT_URI + '?'));
  });

  await t.test('unknown client: answered directly', async function() {
    const result = await authorize({ response_type: 'code', client_id: 'rpc-test-no-such-client', redirect_uri: ATTACKER_URI, state: 'st' });
    assertNotSentToAttacker(result);
    assert.ok(result.status >= 400);
  });
});

test('EHR launch: a launch token from a signed-in clinician yields one code for that patient', async function(t) {
  const client = await registerPublicClient();
  const launch = await rpcCall('oauth.createEhrLaunchContext', {
    clientId: client.client_id,
    patientId: 'rpc-test-patient-mongo',
    patientFhirId: 'rpc-test-ehr-patient'
  }, { token: await practitionerLoginToken() });
  assert.equal(typeof launch.launchToken, 'string');

  const params = { response_type: 'code', client_id: client.client_id, redirect_uri: REDIRECT_URI, state: 'st-3', scope: 'launch patient/Observation.rs', launch: launch.launchToken, patient: 'rpc-test-someone-else' };
  const first = await authorize(params);
  assert.equal(first.status, 302);
  assert.ok(first.location.startsWith(REDIRECT_URI + '?'), 'got ' + first.location.replace(/code=[^&]+/, 'code=<set>'));
  const code = first.url.searchParams.get('code');
  assert.equal(typeof code, 'string');
  assert.equal(first.url.searchParams.get('state'), 'st-3');

  await t.test('the same launch token a second time: no code', async function() {
    const second = await authorize(params);
    assertNoCode(second);
  });

  await t.test('the code redeems for the patient chosen at launch, not the one in the request', async function() {
    const response = await fetch(BASE_URL + '/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code: code, client_id: client.client_id, redirect_uri: REDIRECT_URI })
    });
    assert.equal(response.status, 200);
    const json = await response.json();
    assert.equal(typeof json.access_token, 'string');
    assert.equal(json.patient, 'rpc-test-ehr-patient');
  });
});
