// tests/unit/server/lib/authorizationCodeRules.test.mjs
//
// Authorization code lifetime and redirect binding; refresh-token revocation
// and expiry.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  CODE_LIFETIME_SECONDS,
  FIELDS_CLEARED_ON_REDEMPTION,
  REVOCATION_FIELDS,
  codeIssueFields,
  checkCodeRedemption,
  checkRefresh,
  refreshLifetime,
  refreshIssueFields,
  DEFAULT_REFRESH_ABSOLUTE_DAYS,
  DEFAULT_REFRESH_IDLE_DAYS
} = require('../../../../server/lib/authorizationCodeRules.js');

const NOW = new Date('2026-12-03T12:00:00Z');
const REDIRECT = 'https://app.example/cb';

function clientIssued(secondsAgo, extra) {
  return Object.assign({
    _id: 'c1',
    redirect_uris: [REDIRECT, 'https://app.example/other'],
    authorization_code: 'code-1',
    authorization_code_issued_at: new Date(NOW.getTime() - secondsAgo * 1000),
    authorization_code_redirect_uri: REDIRECT
  }, extra || {});
}

test('codes live ten minutes', function() {
  assert.equal(CODE_LIFETIME_SECONDS, 600);
});

test('codeIssueFields', function() {
  assert.deepEqual(codeIssueFields(NOW, REDIRECT), { authorization_code_issued_at: NOW, authorization_code_redirect_uri: REDIRECT });
  assert.deepEqual(codeIssueFields(NOW, undefined), { authorization_code_issued_at: NOW });
  assert.ok(codeIssueFields(undefined, '').authorization_code_issued_at instanceof Date);
});

test('the code and its PKCE binding are cleared on redemption', function() {
  for (const field of ['authorization_code', 'authorization_code_issued_at', 'authorization_code_redirect_uri', 'code_challenge']) {
    assert.ok(FIELDS_CLEARED_ON_REDEMPTION.includes(field), field);
  }
});

test('redeeming a code from a new authorization clears an earlier revocation', function() {
  // Tokens live on the client record. Revoking removes them and marks the
  // record; when the user later authorizes the same client again, the tokens
  // from that new grant must work, so the mark is cleared with the code.
  for (const field of ['revoked_at', 'revoked_by']) {
    assert.ok(FIELDS_CLEARED_ON_REDEMPTION.includes(field), field);
  }
  // The client_credentials grant clears the same mark, and nothing else.
  assert.deepEqual(REVOCATION_FIELDS, ['revoked_at', 'revoked_by']);
});

test('checkCodeRedemption: lifetime', async function(t) {
  await t.test('a fresh code is accepted', function() {
    assert.deepEqual(checkCodeRedemption({ client: clientIssued(5), now: NOW, redirectUri: REDIRECT }), { ok: true });
    assert.equal(checkCodeRedemption({ client: clientIssued(600), now: NOW, redirectUri: REDIRECT }).ok, true);
  });

  await t.test('a code older than ten minutes is refused', function() {
    const result = checkCodeRedemption({ client: clientIssued(601), now: NOW, redirectUri: REDIRECT });
    assert.equal(result.ok, false);
    assert.equal(result.status, 400);
    assert.equal(result.error, 'invalid_grant');
  });

  await t.test('a code with no issue time is refused', function() {
    const client = clientIssued(5);
    delete client.authorization_code_issued_at;
    assert.equal(checkCodeRedemption({ client: client, now: NOW, redirectUri: REDIRECT }).ok, false);
    assert.equal(checkCodeRedemption({ client: clientIssued(5, { authorization_code_issued_at: 'not a date' }), now: NOW, redirectUri: REDIRECT }).ok, false);
  });

  await t.test('a code dated in the future is refused', function() {
    assert.equal(checkCodeRedemption({ client: clientIssued(-3600), now: NOW, redirectUri: REDIRECT }).ok, false);
  });

  await t.test('an issue time stored as an ISO string works', function() {
    const client = clientIssued(5, { authorization_code_issued_at: new Date(NOW.getTime() - 5000).toISOString() });
    assert.equal(checkCodeRedemption({ client: client, now: NOW, redirectUri: REDIRECT }).ok, true);
  });
});

test('checkCodeRedemption: redirect_uri', async function(t) {
  await t.test('must equal the one the code was issued for', function() {
    assert.equal(checkCodeRedemption({ client: clientIssued(5), now: NOW, redirectUri: 'https://app.example/other' }).ok, false);
    assert.equal(checkCodeRedemption({ client: clientIssued(5), now: NOW, redirectUri: REDIRECT + '/' }).ok, false);
    assert.equal(checkCodeRedemption({ client: clientIssued(5), now: NOW, redirectUri: 'https://attacker.example/cb' }).ok, false);
  });

  await t.test('cannot be left out when the authorization request had one', function() {
    assert.equal(checkCodeRedemption({ client: clientIssued(5), now: NOW }).ok, false);
    assert.equal(checkCodeRedemption({ client: clientIssued(5), now: NOW, redirectUri: '' }).ok, false);
  });

  await t.test('when none was recorded, a registered one is accepted and others refused', function() {
    const client = clientIssued(5);
    delete client.authorization_code_redirect_uri;
    assert.equal(checkCodeRedemption({ client: client, now: NOW }).ok, true);
    assert.equal(checkCodeRedemption({ client: client, now: NOW, redirectUri: 'https://app.example/other' }).ok, true);
    assert.equal(checkCodeRedemption({ client: client, now: NOW, redirectUri: 'https://attacker.example/cb' }).ok, false);
    assert.equal(checkCodeRedemption({ client: Object.assign({}, client, { redirect_uris: undefined }), now: NOW, redirectUri: REDIRECT }).ok, false);
  });
});

test('checkCodeRedemption: no client', function() {
  assert.equal(checkCodeRedemption({ client: null, now: NOW }).ok, false);
  assert.equal(checkCodeRedemption(undefined).ok, false);
});

test('checkRefresh', async function(t) {
  await t.test('an active authorization is accepted', function() {
    assert.deepEqual(checkRefresh({ client: { _id: 'c1', access_token_created_at: NOW }, now: NOW }), { ok: true });
    assert.equal(checkRefresh({ client: { access_token_created_at: NOW, authorization_expires_at: new Date(NOW.getTime() + 1000) }, now: NOW }).ok, true);
  });

  await t.test('a revoked authorization is refused', function() {
    const result = checkRefresh({ client: { revoked_at: new Date(NOW.getTime() - 1000) }, now: NOW });
    assert.equal(result.ok, false);
    assert.equal(result.error, 'invalid_grant');
  });

  await t.test('an expired authorization is refused', function() {
    assert.equal(checkRefresh({ client: { authorization_expires_at: new Date(NOW.getTime() - 1000) }, now: NOW }).ok, false);
    assert.equal(checkRefresh({ client: { authorization_expires_at: NOW }, now: NOW }).ok, false);
    assert.equal(checkRefresh({ client: { authorization_expires_at: NOW.toISOString() }, now: new Date(NOW.getTime() + 1) }).ok, false);
  });

  await t.test('an unreadable expiry is refused', function() {
    assert.equal(checkRefresh({ client: { authorization_expires_at: 'soon' }, now: NOW }).ok, false);
  });

  await t.test('no client is refused', function() {
    assert.equal(checkRefresh({ client: null, now: NOW }).ok, false);
  });
});

const DAY = 24 * 60 * 60 * 1000;
function daysAgo(days) { return new Date(NOW.getTime() - days * DAY); }

test('refresh-token lifetime (security sweep M-2)', async function(t) {
  await t.test('defaults are at least the three months (g)(10) expects', function() {
    assert.ok(DEFAULT_REFRESH_ABSOLUTE_DAYS >= 90);
    assert.ok(DEFAULT_REFRESH_IDLE_DAYS >= 90);
    assert.deepEqual(refreshLifetime(undefined), { absoluteMs: DEFAULT_REFRESH_ABSOLUTE_DAYS * DAY, idleMs: DEFAULT_REFRESH_IDLE_DAYS * DAY });
  });

  await t.test('settings override the defaults; unusable values do not', function() {
    assert.deepEqual(refreshLifetime({ fhir: { refreshToken: { absoluteLifetimeDays: 365, idleLifetimeDays: 120 } } }), { absoluteMs: 365 * DAY, idleMs: 120 * DAY });
    assert.deepEqual(refreshLifetime({ fhir: { refreshToken: { absoluteLifetimeDays: 0, idleLifetimeDays: 'never' } } }), refreshLifetime(null));
    assert.deepEqual(refreshLifetime({ fhir: { refreshToken: { absoluteLifetimeDays: -5, idleLifetimeDays: Infinity } } }), refreshLifetime(null));
  });

  await t.test('a token inside both limits is accepted', function() {
    const client = { refresh_token_started_at: daysAgo(100), refresh_token_issued_at: daysAgo(10) };
    assert.deepEqual(checkRefresh({ client: client, now: NOW }), { ok: true });
  });

  await t.test('a token unused past the idle limit is refused', function() {
    const client = { refresh_token_started_at: daysAgo(95), refresh_token_issued_at: daysAgo(DEFAULT_REFRESH_IDLE_DAYS) };
    const result = checkRefresh({ client: client, now: NOW });
    assert.equal(result.ok, false);
    assert.equal(result.error, 'invalid_grant');
  });

  await t.test('rotation does not extend the absolute limit', function() {
    const client = { refresh_token_started_at: daysAgo(DEFAULT_REFRESH_ABSOLUTE_DAYS), refresh_token_issued_at: daysAgo(1) };
    assert.equal(checkRefresh({ client: client, now: NOW }).ok, false);
  });

  await t.test('a record from before these fields uses the time its tokens were written', function() {
    assert.equal(checkRefresh({ client: { access_token_created_at: daysAgo(10) }, now: NOW }).ok, true);
    assert.equal(checkRefresh({ client: { access_token_created_at: daysAgo(DEFAULT_REFRESH_IDLE_DAYS + 1) }, now: NOW }).ok, false);
    assert.equal(checkRefresh({ client: { access_token_created_at: daysAgo(10).toISOString() }, now: NOW }).ok, true);
  });

  await t.test('a record with no time at all is refused', function() {
    assert.equal(checkRefresh({ client: { _id: 'c1' }, now: NOW }).ok, false);
    assert.equal(checkRefresh({ client: { refresh_token_issued_at: 'soon' }, now: NOW }).ok, false);
  });

  await t.test('a configured lifetime is applied', function() {
    const client = { refresh_token_started_at: daysAgo(200), refresh_token_issued_at: daysAgo(100) };
    const lifetime = refreshLifetime({ fhir: { refreshToken: { absoluteLifetimeDays: 365, idleLifetimeDays: 120 } } });
    assert.equal(checkRefresh({ client: client, now: NOW }).ok, false);
    assert.equal(checkRefresh({ client: client, now: NOW, lifetime: lifetime }).ok, true);
  });

  await t.test('revocation and the authorization expiry still win', function() {
    const fresh = { refresh_token_started_at: daysAgo(1), refresh_token_issued_at: daysAgo(1) };
    assert.equal(checkRefresh({ client: Object.assign({ revoked_at: daysAgo(0) }, fresh), now: NOW }).ok, false);
    assert.equal(checkRefresh({ client: Object.assign({ authorization_expires_at: daysAgo(1) }, fresh), now: NOW }).ok, false);
  });

  await t.test('issue fields: a new authorization starts both clocks', function() {
    assert.deepEqual(refreshIssueFields(NOW), { refresh_token_issued_at: NOW, refresh_token_started_at: NOW });
  });

  await t.test('issue fields: a refresh restarts the idle clock and keeps the start', function() {
    const fields = refreshIssueFields(NOW, { refresh_token_started_at: daysAgo(40), refresh_token_issued_at: daysAgo(5) });
    assert.deepEqual(fields, { refresh_token_issued_at: NOW, refresh_token_started_at: daysAgo(40) });
  });

  await t.test('issue fields: refreshing an old record stamps its start from the time its tokens were written', function() {
    const fields = refreshIssueFields(NOW, { access_token_created_at: daysAgo(30) });
    assert.deepEqual(fields, { refresh_token_issued_at: NOW, refresh_token_started_at: daysAgo(30) });
  });
});
