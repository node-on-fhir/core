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
  checkRefresh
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
    assert.deepEqual(checkRefresh({ client: { _id: 'c1' }, now: NOW }), { ok: true });
    assert.equal(checkRefresh({ client: { authorization_expires_at: new Date(NOW.getTime() + 1000) }, now: NOW }).ok, true);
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
