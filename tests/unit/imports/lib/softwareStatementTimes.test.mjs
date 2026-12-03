// tests/unit/imports/lib/softwareStatementTimes.test.mjs
//
// A software statement / client assertion built on the UDAP registration page
// is issued now and expires within five minutes.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { STATEMENT_LIFETIME_SECONDS, freshStatementTimes, statementTimesToSign } = require('../../../../imports/lib/softwareStatementTimes.js');

const NOW = 1800000000;

test('fresh values: issued now, five minutes to live', function() {
  assert.equal(STATEMENT_LIFETIME_SECONDS, 300);
  assert.deepEqual(freshStatementTimes(NOW), { iat: NOW, exp: NOW + 300 });
  assert.deepEqual(freshStatementTimes(NOW + 0.9), { iat: NOW, exp: NOW + 300 });
  const live = freshStatementTimes();
  assert.equal(live.exp - live.iat, 300);
  assert.ok(Math.abs(live.iat - Date.now() / 1000) < 5);
});

test('usable form values are kept', function() {
  assert.deepEqual(statementTimesToSign({ iat: NOW - 10, exp: NOW + 200 }, NOW), { iat: NOW - 10, exp: NOW + 200 });
  assert.deepEqual(statementTimesToSign({ iat: String(NOW), exp: String(NOW + 300) }, NOW), { iat: NOW, exp: NOW + 300 });
});

test('the old defaults (a year ahead, iat equal to exp) are replaced', function() {
  const yearAhead = NOW + 365 * 86400;
  assert.deepEqual(statementTimesToSign({ iat: yearAhead, exp: yearAhead }, NOW), { iat: NOW, exp: NOW + 300 });
});

test('stale, long-lived, future-dated or unreadable values are replaced', function() {
  const fresh = { iat: NOW, exp: NOW + 300 };
  assert.deepEqual(statementTimesToSign({ iat: NOW - 900, exp: NOW - 600 }, NOW), fresh);     // expired while the form sat open
  assert.deepEqual(statementTimesToSign({ iat: NOW, exp: NOW + 3600 }, NOW), fresh);          // an hour
  assert.deepEqual(statementTimesToSign({ iat: NOW - 3600, exp: NOW + 60 }, NOW), fresh);     // exp - iat too long
  assert.deepEqual(statementTimesToSign({ iat: NOW + 60, exp: NOW + 120 }, NOW), fresh);      // issued in the future
  assert.deepEqual(statementTimesToSign({ iat: '', exp: 'soon' }, NOW), fresh);
  assert.deepEqual(statementTimesToSign(undefined, NOW), fresh);
});
