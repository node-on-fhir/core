// tests/unit/server/lib/clientAccessRules.test.mjs
//
// What an OAuth client may do before and after an administrator verifies it
// (security sweep 2026-12-22, C-4).

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rules = require('../../../../server/lib/clientAccessRules.js');

test('only verified === true counts as verified', function() {
  assert.equal(rules.isVerifiedClient({ verified: true }), true);
  for (const client of [{ verified: false }, {}, { verified: 'true' }, { verified: 1 }, null, undefined, 'client', true]) {
    assert.equal(rules.isVerifiedClient(client), false, JSON.stringify(client));
  }
});

test('Basic auth gives a role only to a verified client with an assigned role', function() {
  assert.equal(rules.basicAuthClientRole({ verified: true, role: 'healthcare provider' }), 'healthcare provider');
  assert.equal(rules.basicAuthClientRole({ verified: true, role: 'healthcare practitioner' }), 'healthcare practitioner');
  assert.equal(rules.basicAuthClientRole({ verified: true, role: 'patient' }), 'patient');
  assert.equal(rules.basicAuthClientRole({ verified: true, role: 'system' }), 'SYSTEM');
});

test('Basic auth has no default role', function() {
  assert.equal(rules.basicAuthClientRole({ verified: true }), null, 'verified, no role');
  assert.equal(rules.basicAuthClientRole({ verified: false, role: 'healthcare provider' }), null, 'role, not verified');
  assert.equal(rules.basicAuthClientRole({ role: 'system' }), null);
  assert.equal(rules.basicAuthClientRole({}), null);
  assert.equal(rules.basicAuthClientRole(null), null);
  for (const role of ['SYSTEM', 'admin', 'sysadmin', 'superuser', '', 42, ['system'], { $ne: null }]) {
    assert.equal(rules.basicAuthClientRole({ verified: true, role: role }), null, JSON.stringify(role));
    assert.equal(rules.isAssignableClientRole(role), false, JSON.stringify(role));
  }
});

test('the Basic-auth setting opens the system and client branches; dev auto-login opens only its own', function() {
  assert.deepEqual(rules.basicAuthBranches({ enableBasicAuth: true, devAutoLogin: false, isProduction: true }), { any: true, devUser: false, system: true, client: true });
  assert.deepEqual(rules.basicAuthBranches({ enableBasicAuth: false, devAutoLogin: true, isProduction: false }), { any: true, devUser: true, system: false, client: false });
  assert.deepEqual(rules.basicAuthBranches({ enableBasicAuth: true, devAutoLogin: true, isProduction: false }), { any: true, devUser: true, system: true, client: true });
});

test('dev auto-login never opens Basic auth in production', function() {
  assert.deepEqual(rules.basicAuthBranches({ enableBasicAuth: false, devAutoLogin: true, isProduction: true }), { any: false, devUser: false, system: false, client: false });
  assert.deepEqual(rules.basicAuthBranches({ enableBasicAuth: true, devAutoLogin: true, isProduction: true }), { any: true, devUser: false, system: true, client: true });
});

test('nothing is open by default, and a truthy non-boolean setting does not count', function() {
  const closed = { any: false, devUser: false, system: false, client: false };
  assert.deepEqual(rules.basicAuthBranches({}), closed);
  assert.deepEqual(rules.basicAuthBranches(undefined), closed);
  assert.deepEqual(rules.basicAuthBranches({ enableBasicAuth: 'false', devAutoLogin: 'true' }), closed);
});

test('client_credentials needs a verified client', function() {
  assert.equal(rules.mayUseClientCredentials({ verified: true }), true);
  assert.equal(rules.mayUseClientCredentials({ verified: false }), false);
  assert.equal(rules.mayUseClientCredentials({}), false);
  assert.equal(rules.mayUseClientCredentials(null), false);
});

test('system scopes are recognised by their prefix', function() {
  assert.equal(rules.isSystemScope('system/*.read'), true);
  assert.equal(rules.isSystemScope('system/Patient.rs'), true);
  for (const scope of ['patient/Observation.rs', 'user/*.cruds', 'launch', 'filesystem/x', 'xsystem/*.read', '', null, 7]) {
    assert.equal(rules.isSystemScope(scope), false, String(scope));
  }
  assert.equal(rules.hasSystemScope('openid patient/Observation.rs  system/Patient.rs'), true);
  assert.equal(rules.hasSystemScope('openid patient/Observation.rs'), false);
  assert.equal(rules.hasSystemScope(undefined), false);
});

test('withoutSystemScopes removes them and keeps the rest in order', function() {
  assert.equal(rules.withoutSystemScopes('system/*.read patient/Observation.rs system/Patient.rs offline_access'), 'patient/Observation.rs offline_access');
  assert.equal(rules.withoutSystemScopes('system/*.*'), '');
  assert.equal(rules.withoutSystemScopes('  launch   openid '), 'launch openid');
  assert.equal(rules.withoutSystemScopes(null), '');
});

test('an authorization-code approval records the requested scope minus system scopes', function() {
  assert.deepEqual(rules.authorizationCodeScope('patient/Observation.rs offline_access', 'system/*.read'), { ok: true, scope: 'patient/Observation.rs offline_access', removedSystemScopes: false });
  assert.deepEqual(rules.authorizationCodeScope('system/*.read patient/Observation.rs', ''), { ok: true, scope: 'patient/Observation.rs', removedSystemScopes: true });
});

test('with nothing requested it falls back to the registered scope, still minus system scopes', function() {
  assert.deepEqual(rules.authorizationCodeScope('', 'launch/patient patient/*.rs system/*.read'), { ok: true, scope: 'launch/patient patient/*.rs', removedSystemScopes: true });
  assert.deepEqual(rules.authorizationCodeScope(undefined, undefined), { ok: true, scope: '', removedSystemScopes: false });
});

test('an authorization-code request for system scopes only is refused', function() {
  const refused = rules.authorizationCodeScope('system/*.read system/Patient.rs', 'patient/*.rs');
  assert.equal(refused.ok, false);
  assert.equal(refused.error, 'invalid_scope');
  assert.equal(rules.authorizationCodeScope('', 'system/*.read').ok, false, 'a registration of system scopes only cannot be approved by a user either');
});

test('system access needs both a verified client and a system scope on the token', function() {
  assert.equal(rules.mayUseSystemAccess({ verified: true }, 'system/*.read'), true);
  assert.equal(rules.mayUseSystemAccess({ verified: false }, 'system/*.read'), false);
  assert.equal(rules.mayUseSystemAccess({}, 'system/*.read'), false);
  assert.equal(rules.mayUseSystemAccess({ verified: true }, 'patient/*.rs'), false);
  assert.equal(rules.mayUseSystemAccess({ verified: true }, ''), false);
  assert.equal(rules.mayUseSystemAccess(null, 'system/*.read'), false);
});

test('a stored token keeps system scopes only when client_credentials issued it', function() {
  const backend = { requested_scope: 'system/Patient.rs', scope: 'system/*.read', issuing_grant: 'client_credentials' };
  assert.equal(rules.tokenScope(backend), 'system/Patient.rs');
  assert.equal(rules.tokenScope({ scope: 'system/*.read', issuing_grant: 'client_credentials' }), 'system/*.read');

  const userApproved = { requested_scope: 'patient/Observation.rs system/*.read', scope: 'system/*.read', issuing_grant: 'authorization_code' };
  assert.equal(rules.tokenScope(userApproved), 'patient/Observation.rs');
});

test('a user-approved token does not fall back to the registered system scopes', function() {
  // nothing was requested, so the registered scope is the fallback; a backend
  // client's registered scope is all system/ scopes
  assert.equal(rules.tokenScope({ requested_scope: '', scope: 'system/*.read', issuing_grant: 'authorization_code' }), '');
  assert.equal(rules.tokenScope({ scope: 'launch/patient system/*.read', issuing_grant: 'authorization_code' }), 'launch/patient');
});

test('a record with no grant marker is treated as not client_credentials', function() {
  assert.equal(rules.tokenScope({ requested_scope: 'system/*.read patient/*.rs' }), 'patient/*.rs');
  assert.equal(rules.tokenScope({ requested_scope: 'system/*.read', issuing_grant: 'refresh_token' }), '');
  assert.equal(rules.tokenScope(null), '');
  assert.equal(rules.tokenScope({ requested_scope: { $ne: null }, scope: 7 }), '');
});
