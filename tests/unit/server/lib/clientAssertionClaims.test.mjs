// tests/unit/server/lib/clientAssertionClaims.test.mjs
//
// client_credentials: claim checks on a verified client_assertion, scope
// intersection with the registration, and the jti replay record.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  validateAssertionClaims,
  scopeCovers,
  grantScopes,
  jtiReplayGuard
} = require('../../../../server/lib/clientAssertionClaims.js');

const NOW = 1800000000;
const TOKEN_ENDPOINT = 'https://ehr.example.org/oauth/token';

function claims(overrides) {
  return Object.assign({ iss: 'client-1', sub: 'client-1', aud: TOKEN_ENDPOINT, jti: 'jti-1', iat: NOW, exp: NOW + 300 }, overrides || {});
}
function check(payload, extra) {
  return validateAssertionClaims(Object.assign({ payload: payload, clientIds: ['mongo-1', 'client-1'], expectedAudiences: [TOKEN_ENDPOINT], nowSeconds: NOW }, extra || {}));
}

test('a well-formed assertion is accepted', function() {
  assert.deepEqual(check(claims()), { ok: true, jti: 'jti-1', exp: NOW + 300 });
  assert.equal(check(claims({ aud: [TOKEN_ENDPOINT, 'https://other.example'] })).ok, true);
  assert.equal(check(claims({ aud: TOKEN_ENDPOINT + '/' })).ok, true);
  const noIat = claims(); delete noIat.iat;
  assert.equal(check(noIat).ok, true);
});

test('iss and sub', function() {
  assert.equal(check(claims({ sub: 'someone-else' })).ok, false);
  assert.equal(check(claims({ iss: 'other', sub: 'other' })).ok, false);
  assert.equal(check(claims({ iss: undefined, sub: undefined })).ok, false);
});

test('aud must be the token endpoint', function() {
  for (const aud of [undefined, '', 'https://ehr.example.org/baseR4', 'https://attacker.example/oauth/token', 'https://ehr.example.org/oauth/token/extra', ['https://attacker.example'], 42]) {
    const result = check(claims({ aud: aud }));
    assert.equal(result.ok, false, JSON.stringify(aud));
    assert.equal(result.error, 'invalid_client');
    assert.equal(result.status, 401);
  }
  assert.equal(check(claims(), { expectedAudiences: [] }).ok, false);
});

test('exp and iat', async function(t) {
  await t.test('exp is required and must be a number', function() {
    assert.equal(check(claims({ exp: undefined })).ok, false);
    assert.equal(check(claims({ exp: String(NOW + 60) })).ok, false);
  });

  await t.test('expired is refused', function() {
    assert.equal(check(claims({ iat: NOW - 400, exp: NOW - 100 })).ok, false);
  });

  await t.test('more than five minutes ahead is refused', function() {
    assert.equal(check(claims({ iat: NOW, exp: NOW + 3600 })).ok, false);
    const noIat = claims({ exp: NOW + 3600 }); delete noIat.iat;
    assert.equal(check(noIat).ok, false);
  });

  await t.test('exp - iat over five minutes is refused even when exp is near', function() {
    assert.equal(check(claims({ iat: NOW - 86400, exp: NOW + 60 })).ok, false);
    assert.equal(check(claims({ iat: NOW - 1, exp: NOW + 300 })).ok, false);
  });

  await t.test('iat in the future or not a number is refused', function() {
    assert.equal(check(claims({ iat: NOW + 120, exp: NOW + 300 })).ok, false);
    assert.equal(check(claims({ iat: 'now' })).ok, false);
  });
});

test('jti is required', function() {
  assert.equal(check(claims({ jti: undefined })).ok, false);
  assert.equal(check(claims({ jti: '' })).ok, false);
  assert.equal(check(claims({ jti: 7 })).ok, false);
  assert.equal(check(claims({ jti: 'x'.repeat(257) })).ok, false);
});

test('no payload is refused', function() {
  assert.equal(check(undefined).ok, false);
  assert.equal(check('a string').ok, false);
});

test('scopeCovers', function() {
  assert.equal(scopeCovers('system/*.read', 'system/Patient.read'), true);
  assert.equal(scopeCovers('system/*.read', 'system/Patient.rs'), true);
  assert.equal(scopeCovers('system/*.rs', 'system/Observation.r'), true);
  assert.equal(scopeCovers('system/Patient.rs', 'system/Patient.rs'), true);
  assert.equal(scopeCovers('system/*.*', 'system/Patient.cruds'), true);
  assert.equal(scopeCovers('system/Patient.rs', 'system/Patient.rs?category=x'), true);

  assert.equal(scopeCovers('system/*.read', 'system/Patient.write'), false);
  assert.equal(scopeCovers('system/*.read', 'system/*.*'), false);
  assert.equal(scopeCovers('system/*.rs', 'system/Patient.cruds'), false);
  assert.equal(scopeCovers('system/Patient.rs', 'system/Observation.rs'), false);
  assert.equal(scopeCovers('system/Patient.rs', 'system/*.rs'), false);
  assert.equal(scopeCovers('patient/*.read', 'system/Patient.read'), false);
  assert.equal(scopeCovers('system/Observation.rs?category=vital-signs', 'system/Observation.rs'), false);
  assert.equal(scopeCovers('system/*.read', 'openid'), false);
  assert.equal(scopeCovers('offline_access', 'offline_access'), true);
});

test('grantScopes', async function(t) {
  await t.test('requested scopes are cut down to the registration', function() {
    assert.deepEqual(grantScopes('system/Patient.rs system/Observation.cruds', 'system/*.rs'), { ok: true, scope: 'system/Patient.rs' });
    assert.deepEqual(grantScopes('system/Patient.read system/Patient.read', 'system/*.read'), { ok: true, scope: 'system/Patient.read' });
  });

  await t.test('a request for more than the registration gets nothing extra', function() {
    const result = grantScopes('system/*.*', 'system/*.read');
    assert.equal(result.ok, false);
    assert.equal(result.error, 'invalid_scope');
    assert.equal(result.status, 400);
  });

  await t.test('no request means the registered scope', function() {
    assert.deepEqual(grantScopes(undefined, 'system/Patient.rs system/Group.rs'), { ok: true, scope: 'system/Patient.rs system/Group.rs' });
  });

  await t.test('no registered scope means read-only system access', function() {
    assert.deepEqual(grantScopes(undefined, undefined), { ok: true, scope: 'system/*.read' });
    assert.deepEqual(grantScopes('system/Patient.rs', ''), { ok: true, scope: 'system/Patient.rs' });
    assert.equal(grantScopes('system/Patient.write', undefined).ok, false);
  });
});

test('jtiReplayGuard', function() {
  const guard = jtiReplayGuard('mongo-1', 'jti-1', NOW + 300, NOW);
  assert.deepEqual(guard.record.selector, { _id: 'mongo-1', 'used_assertion_jtis.jti': { $ne: 'jti-1' } });
  assert.deepEqual(guard.record.modifier, { $push: { used_assertion_jtis: { jti: 'jti-1', exp: NOW + 300 } } });
  assert.deepEqual(guard.prune.selector, { _id: 'mongo-1' });
  assert.ok(guard.prune.modifier.$pull.used_assertion_jtis.exp.$lt < NOW);
});
