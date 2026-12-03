// tests/unit/server/lib/testSigningRoute.test.mjs
//
// POST /generateAndSignJwt is a test utility: off unless the operator sets
// HONEYCOMB_TEST_SIGNING_ROUTE=true, and never on in production.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  TEST_SIGNING_ROUTE_ENV,
  isTestSigningRouteEnabled,
  statusForSigningError
} = require('../../../../server/lib/testSigningRoute.js');

test('the variable name is fixed', function() {
  assert.equal(TEST_SIGNING_ROUTE_ENV, 'HONEYCOMB_TEST_SIGNING_ROUTE');
});

test('isTestSigningRouteEnabled', async function(t) {
  await t.test('off when the variable is unset', function() {
    assert.equal(isTestSigningRouteEnabled({}), false);
    assert.equal(isTestSigningRouteEnabled({ NODE_ENV: 'development' }), false);
  });

  await t.test('on only for the exact string "true"', function() {
    assert.equal(isTestSigningRouteEnabled({ HONEYCOMB_TEST_SIGNING_ROUTE: 'true' }), true);
    for (const value of ['1', 'TRUE', 'True', 'yes', 'on', ' true', '', 'false', '0']) {
      assert.equal(isTestSigningRouteEnabled({ HONEYCOMB_TEST_SIGNING_ROUTE: value }), false, JSON.stringify(value));
    }
    assert.equal(isTestSigningRouteEnabled({ HONEYCOMB_TEST_SIGNING_ROUTE: true }), false);
  });

  await t.test('never on in production', function() {
    assert.equal(isTestSigningRouteEnabled({ HONEYCOMB_TEST_SIGNING_ROUTE: 'true', NODE_ENV: 'production' }), false);
  });

  await t.test('other test flags do not turn it on', function() {
    assert.equal(isTestSigningRouteEnabled({ TEST_RUN: 'true', NODE_ENV: 'test', TEST: 'true' }), false);
  });

  await t.test('no environment is off', function() {
    assert.equal(isTestSigningRouteEnabled(undefined), false);
    assert.equal(isTestSigningRouteEnabled(null), false);
  });
});

test('statusForSigningError', async function(t) {
  await t.test('no caller is 401, a caller without the role is 403', function() {
    assert.equal(statusForSigningError({ error: 'not-authorized' }, null), 401);
    assert.equal(statusForSigningError({ error: 'not-authorized' }, 'user-1'), 403);
  });

  await t.test('bad input is 400, no signing key is 503', function() {
    assert.equal(statusForSigningError({ error: 'validation-failed' }, 'user-1'), 400);
    assert.equal(statusForSigningError({ error: 'feature-disabled' }, 'user-1'), 503);
  });

  await t.test('anything else is 500', function() {
    assert.equal(statusForSigningError(new Error('boom'), 'user-1'), 500);
    assert.equal(statusForSigningError(undefined, null), 500);
  });
});
