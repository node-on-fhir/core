// tests/unit/server/lib/vpnTrustRules.test.mjs
//
//   node --test tests/unit/server/lib/vpnTrustRules.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rules = require('../../../../server/lib/vpnTrustRules.js');

const SECRET = 'a'.repeat(40);
const config = rules.readConfig({ proxySecret: SECRET, mapGroupsToRoles: { clinicians: 'healthcare practitioner', ops: ['admin', 'user'] }, defaultRole: 'vpn-user' }, {});
function headers(extra) {
  return Object.assign({ 'x-vpn-proxy-secret': SECRET, 'x-remote-user': 'jdoe', 'x-remote-groups': 'clinicians, staff' }, extra || {});
}

test('no secret, or a short one: nothing is believed', function() {
  for (const settings of [undefined, {}, { proxySecret: '' }, { proxySecret: 'short' }, { proxySecret: 12345 }]) {
    const unconfigured = rules.readConfig(settings, {});
    assert.equal(unconfigured.configured, false);
    assert.equal(rules.identityFromHeaders({ 'x-remote-user': 'admin', 'x-forwarded-for': '10.0.0.5', 'x-vpn-proxy-secret': '' }, unconfigured), null);
    assert.equal(rules.identityFromHeaders({ 'x-remote-user': 'admin', 'x-vpn-proxy-secret': settings && settings.proxySecret }, unconfigured), null);
  }
});

test('the environment variable supplies the secret and wins over settings', function() {
  const fromEnv = rules.readConfig({ proxySecret: 'b'.repeat(40) }, { VPN_PROXY_SECRET: SECRET });
  assert.equal(fromEnv.configured, true);
  assert.equal(rules.requestIsFromTrustedProxy(headers(), fromEnv), true);
  assert.equal(rules.requestIsFromTrustedProxy(headers({ 'x-vpn-proxy-secret': 'b'.repeat(40) }), fromEnv), false);
});

test('identity headers without the proxy secret are ignored', function() {
  assert.equal(rules.identityFromHeaders({ 'x-remote-user': 'admin', 'x-forwarded-for': '10.0.0.5' }, config), null);
  assert.equal(rules.identityFromHeaders(headers({ 'x-vpn-proxy-secret': SECRET + 'x' }), config), null);
  assert.equal(rules.identityFromHeaders(headers({ 'x-vpn-proxy-secret': SECRET.slice(1) }), config), null);
  assert.equal(rules.identityFromHeaders(headers({ 'x-vpn-proxy-secret': ['x', SECRET] }), config), null);
  assert.equal(rules.identityFromHeaders(null, config), null);
});

test('with the secret, the proxy\'s identity is taken', function() {
  const identity = rules.identityFromHeaders(headers({ 'x-remote-email': 'jdoe@example.org', 'x-remote-name': 'J Doe' }), config);
  assert.deepEqual(identity, { username: 'jdoe', groups: ['clinicians', 'staff'], email: 'jdoe@example.org', name: 'J Doe' });
});

test('malformed user names are refused', function() {
  for (const username of ['', ' ', '$ne', 'a b', '../admin', 'x'.repeat(200), '{"$gt":""}']) {
    assert.equal(rules.identityFromHeaders(headers({ 'x-remote-user': username }), config), null, username);
  }
});

test('a required group must be present', function() {
  const strict = rules.readConfig({ proxySecret: SECRET, requireGroups: ['clinicians'] }, {});
  assert.notEqual(rules.identityFromHeaders(headers(), strict), null);
  assert.equal(rules.identityFromHeaders(headers({ 'x-remote-groups': 'staff' }), strict), null);
});

test('groups map to roles through own properties only', function() {
  assert.deepEqual(rules.rolesForGroups(['clinicians', 'ops', 'unknown'], config), ['healthcare practitioner', 'admin', 'user', 'vpn-user']);
  assert.deepEqual(rules.rolesForGroups(['constructor', '__proto__', 'toString'], config), ['vpn-user']);
  assert.deepEqual(rules.rolesForGroups([], rules.readConfig({ proxySecret: SECRET }, {})), []);
});
