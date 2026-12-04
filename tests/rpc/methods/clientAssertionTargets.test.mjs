// tests/rpc/methods/clientAssertionTargets.test.mjs
//
// udapCore.generateClientAssertionJwt signs with the server key and is
// callable before login, so it signs only for targets configured in
// settings.public.smartOnFhir. Over the wire: an unconfigured target is
// refused with not-authorized, for a signed-out and a signed-in caller alike.
// (The allowed leg is covered by the unit test; this server may have no
// signing key and its configured targets are not known to the test.)

import test from 'node:test';
import assert from 'node:assert/strict';
import { rpcCall, rpcEnvelope } from '../lib/rpcClient.mjs';

const NOT_AUTHORIZED = -32001;
const UNCONFIGURED = { clientId: 'rpc-test-unconfigured-client', audience: 'https://unconfigured.example.org/oauth2/token' };

for (const name of ['udapCore.generateClientAssertionJwt', 'generateClientAssertionJwt']) {
  test(name + ' refuses an unconfigured target', async function(t) {
    await t.test('signed out', async function() {
      const e = await rpcEnvelope(name, UNCONFIGURED);
      assert.ok(e.error, 'must be refused');
      assert.equal(e.error.code, NOT_AUTHORIZED);
      assert.equal(e.result, undefined);
    });

    await t.test('signed in as admin', async function() {
      const admin = await rpcCall('rpcTest.mintLoginToken', { username: 'rpc-smoke-signing-admin', roles: ['admin'] });
      const e = await rpcEnvelope(name, UNCONFIGURED, { token: admin.token });
      assert.ok(e.error, 'must be refused');
      assert.equal(e.error.code, NOT_AUTHORIZED);
    });

    await t.test('a caller-supplied key does not bypass the rule', async function() {
      const e = await rpcEnvelope(name, Object.assign({ privateKeyPem: 'not-a-key' }, UNCONFIGURED));
      assert.ok(e.error, 'must be refused');
      assert.equal(e.error.code, NOT_AUTHORIZED);
    });
  });
}
