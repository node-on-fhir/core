// tests/unit/server/lib/authorizeRules.test.mjs
//
// /oauth/authorize never issues a code on its own: only for a fresh EHR launch
// token, otherwise the user goes to the picker page; and it only redirects to
// a registered redirect_uri.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { LAUNCH_LIFETIME_SECONDS, resolveRedirectUri, decideAuthorization } = require('../../../../server/lib/authorizeRules.js');

const NOW = new Date('2026-12-03T12:00:00Z');
const REDIRECT = 'https://app.example/cb';
const AUD = 'https://ehr.example.org/baseR4';

function client(extra) {
  return Object.assign({ _id: 'c1', client_id: 'c1', redirect_uris: [REDIRECT, 'https://app.example/other'] }, extra || {});
}
function launched(secondsAgo, extra) {
  return client(Object.assign({ launch_context: 'launch-token-1', launch_context_created_at: new Date(NOW.getTime() - secondsAgo * 1000) }, extra || {}));
}
function decide(overrides) {
  return decideAuthorization(Object.assign({ client: client(), redirectUri: REDIRECT, state: 'st', responseType: 'code', aud: AUD, expectedAud: AUD, now: NOW }, overrides || {}));
}

test('resolveRedirectUri', function() {
  assert.equal(resolveRedirectUri(client(), REDIRECT), REDIRECT);
  assert.equal(resolveRedirectUri(client(), undefined), REDIRECT);
  assert.equal(resolveRedirectUri(client(), 'https://attacker.example/cb'), null);
  assert.equal(resolveRedirectUri(client(), REDIRECT + '/'), null);
  assert.equal(resolveRedirectUri(client(), ['https://attacker.example/cb']), null);
  assert.equal(resolveRedirectUri(client({ redirect_uris: [] }), undefined), null);
  assert.equal(resolveRedirectUri(client({ redirect_uris: undefined }), REDIRECT), null);
});

test('a request with no launch goes to the picker, whatever else it carries', function() {
  assert.deepEqual(decide(), { action: 'picker', redirectUri: REDIRECT });
  assert.deepEqual(decide({ redirectUri: undefined }), { action: 'picker', redirectUri: REDIRECT });
  // a stored launch on the record does not help a request that does not present it
  assert.equal(decide({ client: launched(5) }).action, 'picker');
});

test('EHR launch', async function(t) {
  await t.test('the stored, fresh launch token issues a code', function() {
    assert.deepEqual(decide({ client: launched(5), launch: 'launch-token-1' }), { action: 'issue', redirectUri: REDIRECT });
    assert.equal(decide({ client: launched(LAUNCH_LIFETIME_SECONDS), launch: 'launch-token-1' }).action, 'issue');
  });

  await t.test('any other launch value is refused, by redirect to the registered URI', function() {
    for (const launch of ['made-up', 'launch-token-', 'launch-token-12', 'LAUNCH-TOKEN-1']) {
      const result = decide({ client: launched(5), launch: launch });
      assert.equal(result.action, 'redirect-error', launch);
      assert.equal(result.error, 'access_denied');
      assert.ok(result.location.startsWith(REDIRECT + '?'));
    }
  });

  await t.test('a launch value when the client has no stored launch is refused', function() {
    assert.equal(decide({ launch: 'anything' }).action, 'redirect-error');
    assert.equal(decide({ client: client({ launch_context: '' }), launch: '' }).action, 'picker');
  });

  await t.test('an old launch token is refused', function() {
    assert.equal(decide({ client: launched(LAUNCH_LIFETIME_SECONDS + 1), launch: 'launch-token-1' }).action, 'redirect-error');
  });

  await t.test('a launch token with no creation time is refused', function() {
    assert.equal(decide({ client: client({ launch_context: 'launch-token-1' }), launch: 'launch-token-1' }).action, 'redirect-error');
  });

  await t.test('a non-string launch value is refused', function() {
    assert.equal(decide({ client: launched(5), launch: { $ne: null } }).action, 'redirect-error');
  });
});

test('redirects only go to a registered redirect_uri', async function(t) {
  await t.test('unregistered redirect_uri: answered directly, no redirect', function() {
    for (const overrides of [
      { redirectUri: 'https://attacker.example/cb' },
      { redirectUri: 'https://attacker.example/cb', aud: 'https://wrong.example' },
      { redirectUri: 'https://attacker.example/cb', state: '' },
      { redirectUri: 'https://attacker.example/cb', client: launched(5), launch: 'launch-token-1' }
    ]) {
      const result = decide(overrides);
      assert.equal(result.action, 'reject');
      assert.equal(result.status, 412);
      assert.equal(JSON.stringify(result).includes('attacker.example'), false);
    }
  });

  await t.test('bad aud with a registered redirect: error goes to that redirect', function() {
    const result = decide({ aud: 'https://wrong.example/baseR4' });
    assert.equal(result.action, 'redirect-error');
    const url = new URL(result.location);
    assert.equal(url.origin + url.pathname, REDIRECT);
    assert.equal(url.searchParams.get('error'), 'invalid_request');
    assert.equal(url.searchParams.get('state'), 'st');
  });

  await t.test('aud may be omitted, and a trailing slash is ignored', function() {
    assert.equal(decide({ aud: undefined }).action, 'picker');
    assert.equal(decide({ aud: AUD + '/' }).action, 'picker');
  });

  await t.test('aud may be another base URL the operator listed, and nothing else', function() {
    const ALIAS = 'https://ehr-alias.example.org/baseR4';
    assert.equal(decide({ aud: ALIAS }).action, 'redirect-error', 'not accepted unless listed');
    assert.equal(decide({ aud: ALIAS, additionalAudiences: [ALIAS] }).action, 'picker');
    assert.equal(decide({ aud: ALIAS + '/', additionalAudiences: [ALIAS] }).action, 'picker');
    assert.equal(decide({ aud: ALIAS, additionalAudiences: [ALIAS + '/'] }).action, 'picker');
    assert.equal(decide({ aud: AUD, additionalAudiences: [ALIAS] }).action, 'picker', 'the canonical base still works');
    assert.equal(decide({ aud: 'https://wrong.example/baseR4', additionalAudiences: [ALIAS] }).action, 'redirect-error');
    assert.equal(decide({ aud: ALIAS + '/extra', additionalAudiences: [ALIAS] }).action, 'redirect-error', 'exact match, no prefix match');
    for (const bad of ['', null, 42, {}, [ALIAS]]) {
      assert.equal(decide({ aud: ALIAS, additionalAudiences: [bad] }).action, 'redirect-error', JSON.stringify(bad));
    }
    assert.equal(decide({ aud: ALIAS, additionalAudiences: ALIAS }).action, 'redirect-error', 'a bare string is not a list');
  });

  await t.test('missing state: error to the registered redirect', function() {
    for (const state of [undefined, '', null]) {
      const result = decide({ state: state });
      assert.equal(result.action, 'redirect-error');
      assert.equal(new URL(result.location).searchParams.get('state'), 'unspecified');
    }
  });

  await t.test('response_type other than code: error to the registered redirect', function() {
    assert.equal(decide({ responseType: 'token' }).error, 'unsupported_response_type');
    assert.equal(decide({ responseType: undefined }).error, 'invalid_request');
  });
});

test('unknown client and unusable registration', function() {
  const unknown = decide({ client: null });
  assert.equal(unknown.action, 'reject');
  assert.equal(unknown.status, 401);
  assert.equal(decide({ client: client({ redirect_uris: [] }), redirectUri: undefined }).action, 'reject');
  assert.equal(decide({ client: client({ redirect_uris: ['not a url'] }), redirectUri: undefined }).status, 400);
});

test('a refused launch says why', async function(t) {
  function reasonOf(overrides) {
    const result = decide(overrides);
    assert.equal(result.action, 'redirect-error');
    return { reason: result.reason, description: new URL(result.location).searchParams.get('error_description') };
  }
  await t.test('created for a different client', function() {
    const refusal = reasonOf({ client: launched(5), launch: 'other-clients-launch', launchHeldByAnotherClient: true });
    assert.equal(refusal.reason, 'other-client');
    assert.match(refusal.description, /different registered app/);
  });
  await t.test('already used by this client', function() {
    const refusal = reasonOf({ client: client(), launch: 'launch-token-1', launchAlreadyUsed: true });
    assert.equal(refusal.reason, 'used');
    assert.match(refusal.description, /already been used/);
  });
  await t.test('older than the lifetime', function() {
    const refusal = reasonOf({ client: launched(LAUNCH_LIFETIME_SECONDS + 1), launch: 'launch-token-1' });
    assert.equal(refusal.reason, 'expired');
    assert.match(refusal.description, /expired/);
  });
  await t.test('never issued', function() {
    assert.equal(reasonOf({ client: launched(5), launch: 'made-up' }).reason, 'unknown');
    assert.equal(reasonOf({ client: launched(5), launch: { $ne: null } }).reason, 'unknown');
  });
  await t.test('neither flag turns a refusal into an issue', function() {
    assert.equal(decide({ client: launched(5), launch: 'made-up', launchAlreadyUsed: true, launchHeldByAnotherClient: true }).action, 'redirect-error');
  });
});
