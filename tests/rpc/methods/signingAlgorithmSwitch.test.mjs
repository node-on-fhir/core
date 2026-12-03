// tests/rpc/methods/signingAlgorithmSwitch.test.mjs
//
// The per-flow signing algorithm can be read, switched and switched back at
// run time by an admin or sysadmin, over the wire, with no restart. The test
// leaves every flow exactly as it found it.

import test from 'node:test';
import assert from 'node:assert/strict';
import { rpcCall, rpcEnvelope } from '../lib/rpcClient.mjs';

const GET = 'serverConfiguration.getSigningAlgorithms';
const SET = 'serverConfiguration.setSigningAlgorithm';
const NOT_AUTHORIZED = -32001;

test('per-flow signing algorithm', async function(t) {
  const user = await rpcCall('rpcTest.mintLoginToken', { username: 'rpc-smoke-signing-user', roles: ['user'] });
  const admin = await rpcCall('rpcTest.mintLoginToken', { username: 'rpc-smoke-signing-admin', roles: ['admin'] });
  const asAdmin = { token: admin.token };

  await t.test('reading and switching need the admin or sysadmin role', async function() {
    for (const options of [{}, { token: user.token }]) {
      assert.equal((await rpcEnvelope(GET, {}, options)).error.code, NOT_AUTHORIZED);
      assert.equal((await rpcEnvelope(SET, { flow: 'auditEvent', algorithm: 'RS256' }, options)).error.code, NOT_AUTHORIZED);
    }
  });

  const before = (await rpcCall(GET, {}, asAdmin)).flows;

  await t.test('both flows are listed with a default of RS256', function() {
    assert.deepEqual(before.map(function(flow) { return flow.flow; }).sort(), ['auditEvent', 'provenance']);
    for (const flow of before) {
      assert.equal(flow.defaultAlgorithm, 'RS256');
      assert.ok(flow.choosable.includes('RS256'));
      assert.ok(flow.choosable.includes(flow.algorithm));
    }
  });

  for (const flowName of ['auditEvent', 'provenance']) {
    await t.test(flowName + ': switch to ML-DSA and back', async function(t2) {
      const original = before.find(function(flow) { return flow.flow === flowName; });
      const postQuantum = original.choosable.find(function(name) { return name.startsWith('ML-DSA-'); });
      // what was explicitly set at run time before this test, if anything
      const restoreTo = original.source === 'runtime' ? original.algorithm : null;

      try {
        if (!postQuantum) {
          // No ML-DSA key for this flow on this server: the switch must be refused.
          const refused = await rpcEnvelope(SET, { flow: flowName, algorithm: 'ML-DSA-87' }, asAdmin);
          assert.ok(refused.error, 'a switch that cannot take effect must be refused');
          assert.equal(refused.error.data && refused.error.data.error, 'invalid-algorithm');
          t2.diagnostic('no ML-DSA key for ' + flowName + ' on this server; only the refusal was checked');
          return;
        }

        const switched = (await rpcCall(SET, { flow: flowName, algorithm: postQuantum }, asAdmin)).flow;
        assert.equal(switched.algorithm, postQuantum);
        assert.equal(switched.source, 'runtime');
        assert.equal(typeof switched.kid, 'string');
        const seen = (await rpcCall(GET, {}, asAdmin)).flows.find(function(flow) { return flow.flow === flowName; });
        assert.equal(seen.algorithm, postQuantum);

        const back = (await rpcCall(SET, { flow: flowName, algorithm: 'RS256' }, asAdmin)).flow;
        assert.equal(back.algorithm, 'RS256');
        assert.equal(back.source, 'runtime');
        assert.equal(back.kid, undefined);

        const cleared = (await rpcCall(SET, { flow: flowName, algorithm: null }, asAdmin)).flow;
        assert.notEqual(cleared.source, 'runtime');
      } finally {
        await rpcCall(SET, { flow: flowName, algorithm: restoreTo }, asAdmin);
      }
    });
  }

  await t.test('a parameter set the key does not have, an unknown algorithm and an unknown flow are refused', async function() {
    const audit = before.find(function(flow) { return flow.flow === 'auditEvent'; });
    const notLoaded = ['ML-DSA-44', 'ML-DSA-65', 'ML-DSA-87'].find(function(name) { return !audit.choosable.includes(name); });
    const refused = await rpcEnvelope(SET, { flow: 'auditEvent', algorithm: notLoaded }, asAdmin);
    assert.equal(refused.error.data && refused.error.data.error, 'invalid-algorithm');
    assert.ok((await rpcEnvelope(SET, { flow: 'auditEvent', algorithm: 'HS256' }, asAdmin)).error);
    assert.ok((await rpcEnvelope(SET, { flow: 'idToken', algorithm: 'RS256' }, asAdmin)).error);
    assert.ok((await rpcEnvelope(SET, { flow: 'auditEvent' }, asAdmin)).error);
  });

  await t.test('afterwards every flow is as it was', async function() {
    const after = (await rpcCall(GET, {}, asAdmin)).flows;
    assert.deepEqual(
      after.map(function(flow) { return flow.flow + ' ' + flow.algorithm + ' ' + flow.source; }).sort(),
      before.map(function(flow) { return flow.flow + ' ' + flow.algorithm + ' ' + flow.source; }).sort()
    );
  });
});
