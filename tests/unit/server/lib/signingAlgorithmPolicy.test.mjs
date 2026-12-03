// tests/unit/server/lib/signingAlgorithmPolicy.test.mjs
//
// Which algorithm a signing flow uses: the current one by default, an ML-DSA
// parameter set when an operator switches the flow at run time, and the
// current one again when they switch back.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { SIGNING_FLOWS, CLASSIC_DEFAULT, choosableAlgorithms, resolveSigningAlgorithm, checkSwitch } = require('../../../../server/lib/signingAlgorithmPolicy.js');

const KEY_87 = { purpose: 'auditEvent', algorithm: 'ML-DSA-87', kid: 'kid-87' };
const KEY_65 = { purpose: 'provenance', algorithm: 'ML-DSA-65', kid: 'kid-65' };

test('the flows and their defaults', function() {
  assert.deepEqual(Object.keys(SIGNING_FLOWS).sort(), ['auditEvent', 'provenance']);
  assert.equal(CLASSIC_DEFAULT, 'RS256');
  assert.equal(SIGNING_FLOWS.auditEvent.defaultAlgorithm, 'RS256');
  assert.equal(SIGNING_FLOWS.provenance.defaultAlgorithm, 'RS256');
  assert.equal(SIGNING_FLOWS.auditEvent.keyPurpose, 'auditEvent');
});

test('default: nothing set means the current algorithm, whether or not an ML-DSA key exists', function() {
  assert.deepEqual(resolveSigningAlgorithm({ flow: 'auditEvent' }), { flow: 'auditEvent', algorithm: 'RS256', source: 'default' });
  assert.deepEqual(resolveSigningAlgorithm({ flow: 'auditEvent', mlDsaKey: KEY_87 }), { flow: 'auditEvent', algorithm: 'RS256', source: 'default' });
  assert.deepEqual(resolveSigningAlgorithm({ flow: 'provenance', runtime: {}, settings: {} }), { flow: 'provenance', algorithm: 'RS256', source: 'default' });
});

test('switch, then switch back', function() {
  const switched = resolveSigningAlgorithm({ flow: 'auditEvent', runtime: { auditEvent: 'ML-DSA-87' }, mlDsaKey: KEY_87 });
  assert.deepEqual(switched, { flow: 'auditEvent', algorithm: 'ML-DSA-87', source: 'runtime', kid: 'kid-87' });

  // back, by naming the classic algorithm ...
  assert.deepEqual(resolveSigningAlgorithm({ flow: 'auditEvent', runtime: { auditEvent: 'RS256' }, mlDsaKey: KEY_87 }), { flow: 'auditEvent', algorithm: 'RS256', source: 'runtime' });
  // ... or by removing the run-time entry
  assert.deepEqual(resolveSigningAlgorithm({ flow: 'auditEvent', runtime: {}, mlDsaKey: KEY_87 }), { flow: 'auditEvent', algorithm: 'RS256', source: 'default' });
  assert.deepEqual(resolveSigningAlgorithm({ flow: 'auditEvent', runtime: { auditEvent: null }, mlDsaKey: KEY_87 }), { flow: 'auditEvent', algorithm: 'RS256', source: 'default' });
});

test('one flow switching does not move the other', function() {
  const runtime = { auditEvent: 'ML-DSA-87' };
  assert.equal(resolveSigningAlgorithm({ flow: 'auditEvent', runtime, mlDsaKey: KEY_87 }).algorithm, 'ML-DSA-87');
  assert.equal(resolveSigningAlgorithm({ flow: 'provenance', runtime, mlDsaKey: KEY_65 }).algorithm, 'RS256');
});

test('settings can set a flow; the run-time value wins over settings', function() {
  const settings = { provenance: 'ML-DSA-65' };
  assert.deepEqual(resolveSigningAlgorithm({ flow: 'provenance', settings, mlDsaKey: KEY_65 }), { flow: 'provenance', algorithm: 'ML-DSA-65', source: 'settings', kid: 'kid-65' });
  assert.deepEqual(resolveSigningAlgorithm({ flow: 'provenance', settings, runtime: { provenance: 'RS256' }, mlDsaKey: KEY_65 }), { flow: 'provenance', algorithm: 'RS256', source: 'runtime' });
});

test('an ML-DSA choice that cannot be honoured keeps the current algorithm and says why', async function(t) {
  await t.test('no ML-DSA key for the flow', function() {
    const result = resolveSigningAlgorithm({ flow: 'auditEvent', runtime: { auditEvent: 'ML-DSA-87' } });
    assert.equal(result.algorithm, 'RS256');
    assert.equal(result.source, 'default');
    assert.match(result.note, /no ML-DSA key/);
  });

  await t.test('the key is another parameter set', function() {
    const result = resolveSigningAlgorithm({ flow: 'auditEvent', runtime: { auditEvent: 'ML-DSA-65' }, mlDsaKey: KEY_87 });
    assert.equal(result.algorithm, 'RS256');
    assert.match(result.note, /ML-DSA-87/);
  });

  await t.test('an unknown algorithm name', function() {
    for (const name of ['HS256', 'none', 'ml-dsa-87', 'ML-DSA-128', 7, {}]) {
      const result = resolveSigningAlgorithm({ flow: 'auditEvent', runtime: { auditEvent: name }, mlDsaKey: KEY_87 });
      assert.equal(result.algorithm, 'RS256', String(name));
      assert.match(result.note, /not a signing algorithm/);
    }
  });

  await t.test('a bad run-time value keeps the current algorithm, even when settings name ML-DSA', function() {
    const result = resolveSigningAlgorithm({ flow: 'auditEvent', runtime: { auditEvent: 'nonsense' }, settings: { auditEvent: 'ML-DSA-87' }, mlDsaKey: KEY_87 });
    assert.equal(result.algorithm, 'RS256');
  });
});

test('an unknown flow is an error', function() {
  assert.throws(function() { resolveSigningAlgorithm({ flow: 'idToken' }); }, /unknown signing flow/);
  assert.throws(function() { resolveSigningAlgorithm({}); }, /unknown signing flow/);
});

test('choosableAlgorithms: the classic default always, plus the loaded key\'s parameter set', function() {
  assert.deepEqual(choosableAlgorithms('auditEvent', undefined), ['RS256']);
  assert.deepEqual(choosableAlgorithms('auditEvent', KEY_87), ['RS256', 'ML-DSA-87']);
  assert.deepEqual(choosableAlgorithms('provenance', KEY_65), ['RS256', 'ML-DSA-65']);
});

test('checkSwitch: what an operator may set', function() {
  assert.deepEqual(checkSwitch('auditEvent', 'ML-DSA-87', KEY_87), { ok: true });
  assert.deepEqual(checkSwitch('auditEvent', 'RS256', undefined), { ok: true });
  assert.equal(checkSwitch('auditEvent', 'ML-DSA-87', undefined).ok, false);
  assert.match(checkSwitch('auditEvent', 'ML-DSA-87', undefined).reason, /no ML-DSA key/);
  assert.equal(checkSwitch('auditEvent', 'ML-DSA-65', KEY_87).ok, false);
  assert.equal(checkSwitch('auditEvent', 'HS256', KEY_87).ok, false);
  assert.equal(checkSwitch('idToken', 'RS256', KEY_87).ok, false);
});
