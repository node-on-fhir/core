// tests/rpc/methods/mintLoginTokenRace.test.mjs
//
// rpcTest.mintLoginToken creates its user on first use. Test files run in
// parallel, so several of them can ask for the same new user at once; every
// one of those calls must still come back with a working token (the first
// run against a fresh database used to fail one of them with a 403).

import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rpcEnvelope, rpcCall } from '../lib/rpcClient.mjs';

test('concurrent first-time mints for one new user all succeed', async function() {
  const username = 'rpc-smoke-race-' + randomUUID();
  const envelopes = await Promise.all(Array.from({ length: 8 }, function() {
    return rpcEnvelope('rpcTest.mintLoginToken', { username: username, roles: ['user'] });
  }));

  const failures = envelopes.filter(function(envelope) { return envelope.error; });
  assert.deepEqual(failures.map(function(envelope) { return envelope.error.code + ' ' + envelope.error.message; }), []);

  const userIds = new Set(envelopes.map(function(envelope) { return envelope.result.userId; }));
  assert.equal(userIds.size, 1, 'all calls must resolve to the same user');

  // every token works
  for (const envelope of envelopes) {
    const guarded = await rpcCall('rpcTest.guarded', {}, { token: envelope.result.token });
    assert.equal(guarded.userId, envelope.result.userId);
  }
});
