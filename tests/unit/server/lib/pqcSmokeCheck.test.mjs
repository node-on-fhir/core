// tests/unit/server/lib/pqcSmokeCheck.test.mjs
//
// The post-quantum smoke check: on a runtime with ML-DSA and ML-KEM in
// node:crypto (Node 24.7+, OpenSSL 3.5+) it passes; on one without, or with a
// broken implementation, it reports the failure and never throws.
// Run with the app's own Node:  meteor node --test <this file>

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { ML_DSA_PARAMETER_SETS, ML_KEM_PARAMETER_SET, runPqcSmokeCheck, describePqcSmokeResult } = require('../../../../server/lib/pqcSmokeCheck.js');

test('passes on this runtime, for all three ML-DSA parameter sets and ML-KEM-768', function() {
  const result = runPqcSmokeCheck();
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.node, process.version);
  assert.equal(result.openssl, process.versions.openssl);

  assert.deepEqual(ML_DSA_PARAMETER_SETS, ['ml-dsa-44', 'ml-dsa-65', 'ml-dsa-87']);
  // FIPS 204 signature sizes
  assert.equal(result.mlDsa['ml-dsa-44'].signatureBytes, 2420);
  assert.equal(result.mlDsa['ml-dsa-65'].signatureBytes, 3309);
  assert.equal(result.mlDsa['ml-dsa-87'].signatureBytes, 4627);
  for (const name of ML_DSA_PARAMETER_SETS) {
    assert.equal(result.mlDsa[name].ok, true, name);
  }

  assert.equal(ML_KEM_PARAMETER_SET, 'ml-kem-768');
  assert.equal(result.mlKem.ok, true);
  // FIPS 203: ML-KEM-768 ciphertext 1088 bytes, shared secret 32 bytes
  assert.equal(result.mlKem.ciphertextBytes, 1088);
  assert.equal(result.mlKem.sharedSecretBytes, 32);
});

test('a runtime without the algorithms fails the check without throwing', function() {
  const older = {
    generateKeyPairSync: function(name) { const error = new Error('The argument \'type\' must be a supported key type. Received \'' + name + '\''); error.code = 'ERR_INVALID_ARG_VALUE'; throw error; }
  };
  const result = runPqcSmokeCheck({ crypto: older });
  assert.equal(result.ok, false);
  for (const name of ML_DSA_PARAMETER_SETS) {
    assert.equal(result.mlDsa[name].ok, false);
    assert.match(result.mlDsa[name].error, /supported key type/);
  }
  assert.equal(result.mlKem.ok, false);
});

test('a signature that verifies when it should not fails the check', function() {
  const alwaysTrue = Object.assign({}, crypto, {
    generateKeyPairSync: crypto.generateKeyPairSync,
    sign: crypto.sign,
    verify: function() { return true; },
    encapsulate: crypto.encapsulate,
    decapsulate: crypto.decapsulate
  });
  const result = runPqcSmokeCheck({ crypto: alwaysTrue });
  assert.equal(result.ok, false);
  assert.equal(result.mlDsa['ml-dsa-65'].ok, false);
  assert.match(result.mlDsa['ml-dsa-65'].error, /altered message/);
  assert.equal(result.mlKem.ok, true);
});

test('a signature that does not verify fails the check', function() {
  const neverTrue = Object.assign({}, crypto, { generateKeyPairSync: crypto.generateKeyPairSync, sign: crypto.sign, verify: function() { return false; }, encapsulate: crypto.encapsulate, decapsulate: crypto.decapsulate });
  const result = runPqcSmokeCheck({ crypto: neverTrue });
  assert.equal(result.ok, false);
  assert.match(result.mlDsa['ml-dsa-44'].error, /did not verify/);
});

test('ML-KEM secrets that disagree fail the check', function() {
  const broken = Object.assign({}, crypto, {
    generateKeyPairSync: crypto.generateKeyPairSync, sign: crypto.sign, verify: crypto.verify, encapsulate: crypto.encapsulate,
    decapsulate: function() { return Buffer.alloc(32, 9); }
  });
  const result = runPqcSmokeCheck({ crypto: broken });
  assert.equal(result.ok, false);
  assert.equal(result.mlKem.ok, false);
  assert.match(result.mlKem.error, /shared secrets differ/);
  assert.equal(result.mlDsa['ml-dsa-87'].ok, true);
});

test('the result carries no key material', function() {
  const text = JSON.stringify(runPqcSmokeCheck());
  assert.equal(/PRIVATE|BEGIN|"priv"|privateKey/i.test(text), false);
  assert.ok(text.length < 1000);
});

test('describePqcSmokeResult gives one line for a log', function() {
  assert.match(describePqcSmokeResult(runPqcSmokeCheck()), /^post-quantum smoke check passed/);
  const failed = describePqcSmokeResult(runPqcSmokeCheck({ crypto: { generateKeyPairSync: function() { throw new Error('nope'); } } }));
  assert.match(failed, /^post-quantum smoke check FAILED/);
  assert.match(failed, /ml-dsa-44/);
  assert.match(failed, /ml-kem-768/);
  assert.equal(failed.includes('\n'), false);
});

// --- 2.3: the start-up report

const { reportPqcSmokeCheck } = require('../../../../server/lib/pqcSmokeCheck.js');

function recordingLog() {
  const calls = [];
  return {
    calls: calls,
    info: function(message, data) { calls.push({ level: 'info', message: message, data: data }); },
    warn: function(message, data) { calls.push({ level: 'warn', message: message, data: data }); },
    error: function(message, data) { calls.push({ level: 'error', message: message, data: data }); }
  };
}

test('start-up report: a passing check logs one info line and no warning', function() {
  const log = recordingLog();
  const result = reportPqcSmokeCheck(log);
  assert.equal(result.ok, true);
  assert.equal(log.calls.length, 1);
  assert.equal(log.calls[0].level, 'info');
  assert.match(log.calls[0].message, /post-quantum smoke check passed/);
  assert.equal(log.calls[0].data.node, process.version);
});

test('start-up report: a failing check logs a warning that names what failed', function() {
  const log = recordingLog();
  const withoutPqc = { generateKeyPairSync: function(name) { throw new Error('unsupported key type ' + name); } };
  const result = reportPqcSmokeCheck(log, { crypto: withoutPqc });
  assert.equal(result.ok, false);
  assert.equal(log.calls.length, 1);
  assert.equal(log.calls[0].level, 'warn');
  assert.match(log.calls[0].message, /post-quantum smoke check FAILED/);
  assert.deepEqual(log.calls[0].data.failed.sort(), ['ml-dsa-44', 'ml-dsa-65', 'ml-dsa-87', 'ml-kem-768']);
  assert.equal(log.calls[0].data.node, process.version);
  assert.equal(log.calls[0].data.openssl, process.versions.openssl);
});

test('start-up report: a partial failure names only what failed', function() {
  const log = recordingLog();
  const kemBroken = Object.assign({}, crypto, { generateKeyPairSync: crypto.generateKeyPairSync, sign: crypto.sign, verify: crypto.verify, encapsulate: function() { throw new Error('no KEM here'); }, decapsulate: crypto.decapsulate });
  reportPqcSmokeCheck(log, { crypto: kemBroken });
  assert.equal(log.calls[0].level, 'warn');
  assert.deepEqual(log.calls[0].data.failed, ['ml-kem-768']);
});

test('start-up report: never throws, even with a logger that does', function() {
  const throwingLog = { info: function() { throw new Error('logger down'); }, warn: function() { throw new Error('logger down'); } };
  assert.doesNotThrow(function() { reportPqcSmokeCheck(throwingLog); });
  assert.doesNotThrow(function() { reportPqcSmokeCheck(throwingLog, { crypto: { generateKeyPairSync: function() { throw new Error('x'); } } }); });
  assert.doesNotThrow(function() { reportPqcSmokeCheck(undefined); });
});
