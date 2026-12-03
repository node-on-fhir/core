// tests/rpc/methods/oauthClientsMutations.test.mjs
//
// oauthClients.validate and oauthClients.update change a registered OAuth
// client (mark it verified; edit redirect URIs, key URL, scopes, ...). Only a
// signed-in admin or sysadmin may call them. The role check comes before the
// record lookup, so a caller without the role learns nothing about which ids
// exist. The admitted legs use an id that does not exist: reaching
// "not-found" proves the gate was passed without changing any record.

import test from 'node:test';
import assert from 'node:assert/strict';
import { rpcCall, rpcEnvelope } from '../lib/rpcClient.mjs';

const NOT_AUTHORIZED = -32001;
const MISSING_ID = 'rpc-test-no-such-oauth-client';

const MUTATIONS = [
  { name: 'oauthClients.validate', params: { oauthClientId: MISSING_ID } },
  { name: 'oauthClients.update', params: { oauthClientId: MISSING_ID, updateData: { redirect_uris: ['https://attacker.example/cb'] } } }
];

test('oauthClients mutations require the admin or sysadmin role', async function(t) {
  const user = await rpcCall('rpcTest.mintLoginToken', { username: 'rpc-smoke-signing-user', roles: ['user'] });
  const practitioner = await rpcCall('rpcTest.mintLoginToken', { username: 'rpc-smoke-signing-practitioner', roles: ['healthcare practitioner'] });
  const admin = await rpcCall('rpcTest.mintLoginToken', { username: 'rpc-smoke-signing-admin', roles: ['admin'] });
  const sysadmin = await rpcCall('rpcTest.mintLoginToken', { username: 'rpc-smoke-signing-sysadmin', roles: ['sysadmin'] });

  for (const mutation of MUTATIONS) {
    await t.test(mutation.name, async function(t2) {
      await t2.test('no token is refused', async function() {
        const e = await rpcEnvelope(mutation.name, mutation.params);
        assert.equal(e.error && e.error.code, NOT_AUTHORIZED);
      });

      for (const [label, caller] of [['user', user], ['practitioner', practitioner]]) {
        await t2.test('a ' + label + ' is refused before the record is looked up', async function() {
          const e = await rpcEnvelope(mutation.name, mutation.params, { token: caller.token });
          assert.ok(e.error, 'must be refused');
          assert.equal(e.error.code, NOT_AUTHORIZED);
          assert.notEqual(e.error.data && e.error.data.error, 'not-found');
        });
      }

      for (const [label, caller] of [['admin', admin], ['sysadmin', sysadmin]]) {
        await t2.test('an ' + label + ' passes the role gate', async function() {
          const e = await rpcEnvelope(mutation.name, mutation.params, { token: caller.token });
          assert.ok(e.error, 'the id does not exist, so the call still ends in an error');
          assert.notEqual(e.error.code, NOT_AUTHORIZED);
          assert.equal(e.error.data && e.error.data.error, 'not-found');
        });
      }
    });
  }
});
