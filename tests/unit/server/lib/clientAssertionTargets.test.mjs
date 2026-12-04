// tests/unit/server/lib/clientAssertionTargets.test.mjs
//
// The server signs outbound client assertions only for targets configured in
// settings.public.smartOnFhir: client id and audience must match one entry.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  MAX_ASSERTION_LIFETIME_SECONDS,
  tokenEndpointFor,
  isAcceptableAudienceUrl,
  findAssertionTarget,
  clampAssertionLifetime
} = require('../../../../server/lib/clientAssertionTargets.js');

const SETTINGS = [
  {
    vendor: 'Explicit',
    client_id: 'client-explicit',
    fhirServiceUrl: 'https://fhir.example.org/api/FHIR/R4',
    token_endpoint: 'https://auth.example.org/oauth2/token'
  },
  {
    vendor: 'Derived',
    client_id: 'client-derived',
    fhirServiceUrl: 'https://ehr.example.com/interconnect/api/FHIR/R4'
  },
  {
    vendor: 'TokenUri',
    client_id: 'client-tokenuri',
    tokenUri: 'https://tokens.example.net/token'
  },
  {
    vendor: 'Local',
    client_id: 'client-local',
    token_endpoint: 'http://localhost:3000/oauth/token'
  }
];

test('tokenEndpointFor follows the client order', function() {
  assert.equal(tokenEndpointFor(SETTINGS[0]), 'https://auth.example.org/oauth2/token');
  assert.equal(tokenEndpointFor(SETTINGS[1]), 'https://ehr.example.com/interconnect/oauth2/token');
  assert.equal(tokenEndpointFor(SETTINGS[2]), 'https://tokens.example.net/token');
  assert.equal(tokenEndpointFor({ client_id: 'x' }), null);
  assert.equal(tokenEndpointFor(null), null);
  assert.equal(tokenEndpointFor({ token_endpoint: '   ', tokenUri: 'https://t.example/token' }), 'https://t.example/token');
});

test('a configured target signs', async function(t) {
  await t.test('explicit token_endpoint', function() {
    const result = findAssertionTarget(SETTINGS, 'client-explicit', 'https://auth.example.org/oauth2/token');
    assert.equal(result.allowed, true);
    assert.equal(result.entry.vendor, 'Explicit');
  });

  await t.test('endpoint derived from fhirServiceUrl', function() {
    assert.equal(findAssertionTarget(SETTINGS, 'client-derived', 'https://ehr.example.com/interconnect/oauth2/token').allowed, true);
  });

  await t.test('tokenUri', function() {
    assert.equal(findAssertionTarget(SETTINGS, 'client-tokenuri', 'https://tokens.example.net/token').allowed, true);
  });

  await t.test('loopback http for local development', function() {
    assert.equal(findAssertionTarget(SETTINGS, 'client-local', 'http://localhost:3000/oauth/token').allowed, true);
  });

  await t.test('two entries may share a client id', function() {
    const settings = SETTINGS.concat([{ client_id: 'client-explicit', token_endpoint: 'https://second.example.org/token' }]);
    assert.equal(findAssertionTarget(settings, 'client-explicit', 'https://second.example.org/token').allowed, true);
    assert.equal(findAssertionTarget(settings, 'client-explicit', 'https://auth.example.org/oauth2/token').allowed, true);
  });
});

test('an unconfigured target is refused', async function(t) {
  await t.test('unknown client id', function() {
    const result = findAssertionTarget(SETTINGS, 'attacker-client', 'https://auth.example.org/oauth2/token');
    assert.equal(result.allowed, false);
    assert.match(result.reason, /client id/);
  });

  await t.test('known client id, other audience', function() {
    const result = findAssertionTarget(SETTINGS, 'client-explicit', 'https://attacker.example/token');
    assert.equal(result.allowed, false);
    assert.match(result.reason, /audience/);
  });

  await t.test('one entry\'s client id with another entry\'s audience', function() {
    assert.equal(findAssertionTarget(SETTINGS, 'client-explicit', 'https://tokens.example.net/token').allowed, false);
  });

  await t.test('an explicit token_endpoint replaces the derived one', function() {
    assert.equal(findAssertionTarget(SETTINGS, 'client-explicit', 'https://fhir.example.org/oauth2/token').allowed, false);
  });

  await t.test('near misses on the audience', function() {
    for (const audience of [
      'https://auth.example.org/oauth2/token/',
      'https://auth.example.org/oauth2/token?x=1',
      'https://AUTH.example.org/oauth2/token',
      'https://auth.example.org.attacker.example/oauth2/token',
      'http://auth.example.org/oauth2/token'
    ]) {
      assert.equal(findAssertionTarget(SETTINGS, 'client-explicit', audience).allowed, false, audience);
    }
  });

  await t.test('http is refused outside loopback even when configured', function() {
    const settings = [{ client_id: 'c', token_endpoint: 'http://ehr.example.com/token' }];
    assert.equal(findAssertionTarget(settings, 'c', 'http://ehr.example.com/token').allowed, false);
  });

  await t.test('missing or wrongly typed input', function() {
    assert.equal(findAssertionTarget(SETTINGS, '', 'https://auth.example.org/oauth2/token').allowed, false);
    assert.equal(findAssertionTarget(SETTINGS, 'client-explicit', '').allowed, false);
    assert.equal(findAssertionTarget(SETTINGS, { $ne: null }, 'https://auth.example.org/oauth2/token').allowed, false);
    assert.equal(findAssertionTarget(SETTINGS, 'client-explicit', ['https://auth.example.org/oauth2/token']).allowed, false);
    assert.equal(findAssertionTarget(SETTINGS, 'client-explicit', 'not a url').allowed, false);
  });

  await t.test('no configuration refuses everything', function() {
    assert.equal(findAssertionTarget(undefined, 'client-explicit', 'https://auth.example.org/oauth2/token').allowed, false);
    assert.equal(findAssertionTarget([], 'client-explicit', 'https://auth.example.org/oauth2/token').allowed, false);
    assert.equal(findAssertionTarget({ client_id: 'client-explicit' }, 'client-explicit', 'https://auth.example.org/oauth2/token').allowed, false);
  });

  await t.test('an entry without a client id never matches', function() {
    const settings = [{ token_endpoint: 'https://auth.example.org/oauth2/token' }, null, 'x'];
    assert.equal(findAssertionTarget(settings, 'undefined', 'https://auth.example.org/oauth2/token').allowed, false);
  });
});

test('isAcceptableAudienceUrl', function() {
  assert.equal(isAcceptableAudienceUrl('https://auth.example.org/token'), true);
  assert.equal(isAcceptableAudienceUrl('http://127.0.0.1:3000/token'), true);
  assert.equal(isAcceptableAudienceUrl('http://auth.example.org/token'), false);
  assert.equal(isAcceptableAudienceUrl('https://user:pass@auth.example.org/token'), false);
  assert.equal(isAcceptableAudienceUrl('javascript:alert(1)'), false);
  assert.equal(isAcceptableAudienceUrl('file:///etc/passwd'), false);
});

test('clampAssertionLifetime', function() {
  assert.equal(MAX_ASSERTION_LIFETIME_SECONDS, 300);
  assert.equal(clampAssertionLifetime(300), 300);
  assert.equal(clampAssertionLifetime(60), 60);
  assert.equal(clampAssertionLifetime(31536000), 300);
  assert.equal(clampAssertionLifetime(Infinity), 300);
  assert.equal(clampAssertionLifetime(0), 300);
  assert.equal(clampAssertionLifetime(-5), 300);
  assert.equal(clampAssertionLifetime('600'), 300);
  assert.equal(clampAssertionLifetime(undefined), 300);
  assert.equal(clampAssertionLifetime(0.4), 1);
});
