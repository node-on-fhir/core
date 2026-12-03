// tests/rpc/methods/signingMethods.test.mjs
//
// Methods that sign with the server's own key, or mint a certificate from it,
// admit only a signed-in admin or sysadmin. Asserted over the wire against a
// running server (rpcTest.* fixtures registered).
//
// The "admitted" leg asserts only that the role gate let the call through:
// what happens next depends on whether this server has a signing key
// configured, which a test must not assume.

import test from 'node:test';
import assert from 'node:assert/strict';
import { rpcCall, rpcEnvelope, discover } from '../lib/rpcClient.mjs';

const NOT_AUTHORIZED = -32001;

// Canonical names and the legacy aliases that resolve to them.
const SIGNING_METHODS = [
  { name: 'udapCore.signJwt', params: { jwtHeader: { typ: 'JWT' }, jwtPayload: { iss: 'rpc-test' } } },
  { name: 'generateAndSignJwt', params: { jwtHeader: { typ: 'JWT' }, jwtPayload: { iss: 'rpc-test' } } },
  { name: 'udapCore.generateCertificate', params: {} },
  { name: 'generateCertificate', params: {} },
  { name: 'rfc7523.generateJwtAssertion', params: { clientId: 'rpc-test-client', tokenEndpoint: 'https://example.org/token' } },
  // Registered only when the provider-directory workflow package is loaded.
  { name: 'udap.signJwt', params: { iss: 'rpc-test' }, optional: true }
];

async function tokenFor(username, roles) {
  const minted = await rpcCall('rpcTest.mintLoginToken', { username: username, roles: roles });
  return minted.token;
}

test('signing methods require the admin or sysadmin role', async function(t) {
  const registered = new Set((await discover()).map(function(method) { return method.name; }));
  const userToken = await tokenFor('rpc-smoke-signing-user', ['user']);
  const practitionerToken = await tokenFor('rpc-smoke-signing-practitioner', ['healthcare practitioner']);
  const adminToken = await tokenFor('rpc-smoke-signing-admin', ['admin']);
  const sysadminToken = await tokenFor('rpc-smoke-signing-sysadmin', ['sysadmin']);

  for (const method of SIGNING_METHODS) {
    await t.test(method.name, async function(t2) {
      if (method.optional && !registered.has(method.name)) {
        t2.skip(method.name + ' is not registered on this server');
        return;
      }

      await t2.test('no token is refused', async function() {
        const e = await rpcEnvelope(method.name, method.params);
        assert.ok(e.error, 'must be refused');
        assert.equal(e.error.code, NOT_AUTHORIZED);
        assert.equal(e.result, undefined);
      });

      await t2.test('a signed-in user without the role is refused', async function() {
        const e = await rpcEnvelope(method.name, method.params, { token: userToken });
        assert.ok(e.error, 'must be refused');
        assert.equal(e.error.code, NOT_AUTHORIZED);
        assert.equal(e.result, undefined);
      });

      await t2.test('a practitioner is refused', async function() {
        const e = await rpcEnvelope(method.name, method.params, { token: practitionerToken });
        assert.ok(e.error, 'must be refused');
        assert.equal(e.error.code, NOT_AUTHORIZED);
      });

      await t2.test('an admin passes the role gate', async function() {
        const e = await rpcEnvelope(method.name, method.params, { token: adminToken });
        if (e.error) {
          assert.notEqual(e.error.code, NOT_AUTHORIZED, 'admin must not be refused by the role gate');
        }
      });

      await t2.test('a sysadmin passes the role gate', async function() {
        const e = await rpcEnvelope(method.name, method.params, { token: sysadminToken });
        if (e.error) {
          assert.notEqual(e.error.code, NOT_AUTHORIZED, 'sysadmin must not be refused by the role gate');
        }
      });
    });
  }
});
