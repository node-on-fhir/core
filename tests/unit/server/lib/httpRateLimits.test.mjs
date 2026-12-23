// tests/unit/server/lib/httpRateLimits.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const limits = require('../../../../server/lib/httpRateLimits.js');

test('every OAuth route has a default limit', function() {
  for (const route of ['token', 'registration', 'authorize', 'introspect', 'revoke', 'identity']) {
    const limit = limits.oauthLimitFor(route, undefined);
    assert.ok(limit.calls > 0 && limit.intervalMs > 0, route);
  }
  assert.equal(limits.oauthLimitFor('no-such-route', undefined), null);
});

test('settings replace, or switch off, a route limit', function() {
  const settings = { fhir: { oauthRateLimits: { token: { calls: 5, intervalMs: 1000 }, registration: false, revoke: 0 } } };
  assert.deepEqual(limits.oauthLimitFor('token', settings), { calls: 5, intervalMs: 1000 });
  assert.equal(limits.oauthLimitFor('registration', settings), null);
  assert.equal(limits.oauthLimitFor('revoke', settings), null);
  assert.deepEqual(limits.oauthLimitFor('introspect', settings), limits.OAUTH_DEFAULTS.introspect);
  assert.equal(limits.oauthLimitFor('token', { fhir: { oauthRateLimits: false } }), null);
});

test('an unusable setting falls back to the default instead of switching the limit off', function() {
  for (const value of [{ calls: -1, intervalMs: 1000 }, { calls: 'many' }, {}, 'off', true]) {
    assert.deepEqual(limits.oauthLimitFor('token', { fhir: { oauthRateLimits: { token: value } } }), limits.OAUTH_DEFAULTS.token, JSON.stringify(value));
  }
});

test('the FHIR limit reads the settings it always used', function() {
  assert.deepEqual(limits.fhirLimit(undefined), { calls: 1000, intervalMs: 3600000 });
  assert.deepEqual(limits.fhirLimit({ fhir: { rateLimit: { tokensPerInterval: 50, interval: 'minute' } } }), { calls: 50, intervalMs: 60000 });
  assert.deepEqual(limits.fhirLimit({ fhir: { rateLimit: { tokensPerInterval: 50, interval: 5000 } } }), { calls: 50, intervalMs: 5000 });
  assert.deepEqual(limits.fhirLimit({ fhir: { rateLimit: { tokensPerInterval: 0, interval: 'fortnight' } } }), { calls: 1000, intervalMs: 3600000 });
});

test('one address spending its budget does not affect another', function() {
  let now = 0;
  const limiter = limits.createAddressLimiter({ now: function() { return now; } });
  const limit = { calls: 3, intervalMs: 1000 };
  assert.deepEqual([1, 2, 3, 4].map(function() { return limiter.take('fhir', '203.0.113.1', limit); }), [true, true, true, false]);
  assert.equal(limiter.take('fhir', '203.0.113.2', limit), true, 'a second address has its own budget');
  assert.equal(limiter.take('oauth:token', '203.0.113.1', limit), true, 'a second scope has its own budget');
  now = 1000;
  assert.equal(limiter.take('fhir', '203.0.113.1', limit), true, 'the budget returns when the interval has passed');
});

test('no limit always allows, and a missing address shares one bucket', function() {
  const limiter = limits.createAddressLimiter();
  assert.equal(limiter.take('fhir', '203.0.113.1', null), true);
  const limit = { calls: 1, intervalMs: 60000 };
  assert.equal(limiter.take('fhir', undefined, limit), true);
  assert.equal(limiter.take('fhir', null, limit), false);
});
