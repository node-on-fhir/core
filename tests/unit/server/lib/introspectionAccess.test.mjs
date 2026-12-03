// tests/unit/server/lib/introspectionAccess.test.mjs
//
// Token introspection: who may ask, and about which tokens.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { accessTokenIsActive, mayDescribeToken } = require('../../../../server/lib/introspectionAccess.js');

const NOW = new Date('2026-12-03T12:00:00Z');
function minutesAgo(minutes) { return new Date(NOW.getTime() - minutes * 60000); }

test('mayDescribeToken', async function(t) {
  await t.test('an admin may ask about any token', function() {
    assert.equal(mayDescribeToken({ kind: 'admin' }, 'record-1'), true);
  });

  await t.test('a client or token holder only about their own record', function() {
    assert.equal(mayDescribeToken({ kind: 'client', recordId: 'record-1' }, 'record-1'), true);
    assert.equal(mayDescribeToken({ kind: 'token-holder', recordId: 'record-1' }, 'record-1'), true);
    assert.equal(mayDescribeToken({ kind: 'client', recordId: 'record-2' }, 'record-1'), false);
    assert.equal(mayDescribeToken({ kind: 'token-holder', recordId: 'record-2' }, 'record-1'), false);
    assert.equal(mayDescribeToken({ kind: 'client' }, undefined), false);
    assert.equal(mayDescribeToken({ kind: 'client', recordId: '' }, ''), false);
  });

  await t.test('no caller, or an unknown kind, may not', function() {
    assert.equal(mayDescribeToken(null, 'record-1'), false);
    assert.equal(mayDescribeToken(undefined, 'record-1'), false);
    assert.equal(mayDescribeToken({ kind: 'anonymous', recordId: 'record-1' }, 'record-1'), false);
    assert.equal(mayDescribeToken({ recordId: 'record-1' }, 'record-1'), false);
  });
});

test('accessTokenIsActive', async function(t) {
  await t.test('a recent token is active', function() {
    assert.equal(accessTokenIsActive({ access_token_created_at: minutesAgo(5) }, NOW, 3600), true);
    assert.equal(accessTokenIsActive({ access_token_created_at: minutesAgo(5).toISOString() }, NOW, 3600), true);
  });

  await t.test('past its lifetime it is not', function() {
    assert.equal(accessTokenIsActive({ access_token_created_at: minutesAgo(61) }, NOW, 3600), false);
  });

  await t.test('the default lifetime is a day', function() {
    assert.equal(accessTokenIsActive({ access_token_created_at: minutesAgo(23 * 60) }, NOW), true);
    assert.equal(accessTokenIsActive({ access_token_created_at: minutesAgo(25 * 60) }, NOW), false);
  });

  await t.test('revoked or expired authorizations are not active', function() {
    assert.equal(accessTokenIsActive({ access_token_created_at: minutesAgo(5), revoked_at: minutesAgo(1) }, NOW, 3600), false);
    assert.equal(accessTokenIsActive({ access_token_created_at: minutesAgo(5), authorization_expires_at: minutesAgo(1) }, NOW, 3600), false);
    assert.equal(accessTokenIsActive({ access_token_created_at: minutesAgo(5), authorization_expires_at: 'soon' }, NOW, 3600), false);
  });

  await t.test('no creation time, or no record, is not active', function() {
    assert.equal(accessTokenIsActive({}, NOW, 3600), false);
    assert.equal(accessTokenIsActive(null, NOW, 3600), false);
  });
});
