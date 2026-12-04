// tests/rpc/methods/generateMlDsaKeys.test.mjs
//
// serverConfiguration.generateMlDsaKeys: admin or sysadmin only; returns the
// keys once as a settings snippet that the key loader accepts; the keys are
// not written to the server log.
//
// To also check the server log, set METEOR_LOG_PATH to the file the server's
// output is written to; without it that one assertion is skipped.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { rpcCall, rpcEnvelope } from '../lib/rpcClient.mjs';

const require = createRequire(import.meta.url);
const { loadMlDsaKeys } = require('../../../server/lib/mlDsaKeys.js');

const METHOD = 'serverConfiguration.generateMlDsaKeys';
const NOT_AUTHORIZED = -32001;

test('ML-DSA key generation', async function(t) {
  const user = await rpcCall('rpcTest.mintLoginToken', { username: 'rpc-smoke-signing-user', roles: ['user'] });
  const practitioner = await rpcCall('rpcTest.mintLoginToken', { username: 'rpc-smoke-signing-practitioner', roles: ['healthcare practitioner'] });
  const admin = await rpcCall('rpcTest.mintLoginToken', { username: 'rpc-smoke-signing-admin', roles: ['admin'] });
  const sysadmin = await rpcCall('rpcTest.mintLoginToken', { username: 'rpc-smoke-signing-sysadmin', roles: ['sysadmin'] });

  await t.test('signed out, a user and a practitioner are refused and receive nothing', async function() {
    for (const options of [{}, { token: user.token }, { token: practitioner.token }]) {
      const e = await rpcEnvelope(METHOD, {}, options);
      assert.equal(e.error && e.error.code, NOT_AUTHORIZED);
      assert.equal(e.result, undefined);
      assert.equal(JSON.stringify(e).includes('PRIVATE KEY'), false);
    }
  });

  await t.test('an admin gets a snippet that the key loader accepts', async function() {
    const result = await rpcCall(METHOD, {}, { token: admin.token });
    const snippet = JSON.parse(result.settingsSnippet);
    assert.deepEqual(Object.keys(snippet), ['mlDsa']);
    assert.deepEqual(Object.keys(snippet.mlDsa.keys), ['oauth', 'auditEvent', 'provenance', 'clientAssertion']);

    const loaded = loadMlDsaKeys({ x509: {}, mlDsa: snippet.mlDsa });
    assert.deepEqual(loaded.problems, []);
    assert.deepEqual(result.keys.map(function(key) { return key.purpose; }), ['oauth', 'auditEvent', 'provenance', 'clientAssertion']);
    for (const key of result.keys) {
      assert.equal(key.algorithm, 'ML-DSA-87');
      assert.equal(loaded.keys[key.purpose].kid, key.kid);
      assert.deepEqual(Object.keys(key).sort(), ['algorithm', 'kid', 'purpose']);
    }
  });

  await t.test('a sysadmin may choose the parameter set and the purposes; each call returns new keys', async function() {
    const first = await rpcCall(METHOD, { algorithm: 'ML-DSA-44', purposes: ['auditEvent'] }, { token: sysadmin.token });
    const second = await rpcCall(METHOD, { algorithm: 'ML-DSA-44', purposes: ['auditEvent'] }, { token: sysadmin.token });
    assert.deepEqual(first.keys.map(function(key) { return key.purpose + ' ' + key.algorithm; }), ['auditEvent ML-DSA-44']);
    assert.notEqual(first.keys[0].kid, second.keys[0].kid);
    assert.notEqual(first.settingsSnippet, second.settingsSnippet);
  });

  await t.test('unknown algorithm, purpose or extra parameter is rejected', async function() {
    for (const params of [{ algorithm: 'RS256' }, { purposes: ['everything'] }, { purposes: [] }, { store: true }]) {
      const e = await rpcEnvelope(METHOD, params, { token: admin.token });
      assert.ok(e.error, JSON.stringify(params));
      assert.equal(e.result, undefined);
    }
  });

  await t.test('the generated keys are not in the server log', async function(t2) {
    const logPath = process.env.METEOR_LOG_PATH;
    if (!logPath || !fs.existsSync(logPath)) {
      t2.skip('set METEOR_LOG_PATH to the server log file to run this check');
      return;
    }
    const result = await rpcCall(METHOD, { algorithm: 'ML-DSA-65' }, { token: admin.token });
    const snippet = JSON.parse(result.settingsSnippet);
    // give the server a moment to flush its log
    await new Promise(function(resolve) { setTimeout(resolve, 1500); });
    const log = fs.readFileSync(logPath, 'utf8');
    for (const purpose of Object.keys(snippet.mlDsa.keys)) {
      const lines = snippet.mlDsa.keys[purpose].privateKey.split('\n').filter(function(line) { return line && !line.startsWith('-----'); });
      for (const line of lines) {
        assert.equal(log.includes(line), false, 'private key material for ' + purpose + ' appears in the server log');
      }
    }
    // the kid, which is public, is what the log carries
    assert.equal(log.includes(result.keys[0].kid), true, 'the log records which keys were generated, by kid');
  });
});
