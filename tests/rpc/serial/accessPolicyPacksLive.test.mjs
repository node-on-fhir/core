// tests/rpc/serial/accessPolicyPacksLive.test.mjs
//
// Settings packs and a package pack against a booted dev/TEST_RUN server
// (fable spec 2026-12-22-access-policy-packs-design): precedence, the lock,
// and that nothing widens who sees a restricted directory entry without
// being reported. Every change here is in memory and is put back.
//
// Not safe to run in parallel with tests/rpc/methods/accessPolicy.test.mjs:
// both read the one live access list. The summary assertions there assume
// the default pack alone, so this file restores it in t.after and in each
// subtest's finally. It lives in tests/rpc/serial/ and runs via
// `npm run test:rpc-serial`.
//
//   node --test tests/rpc/serial/accessPolicyPacksLive.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { rpcCall, rpcEnvelope } from '../lib/rpcClient.mjs';

function consent(id, role, resource, label) {
  return {
    resourceType: 'Consent', id: id, status: 'active',
    provision: { type: 'deny', provision: [{
      type: 'permit', actor: [{ role: { coding: [{ display: role }] } }],
      action: [{ coding: [{ code: 'access' }] }], securityLabel: [{ code: label }], class: [{ code: resource }]
    }] }
  };
}

test('access policy packs, live', async function(t) {
  const user = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-packs-user', roles: ['user'] });
  const admin = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-packs-admin', roles: ['admin'] });
  const options = { token: user.token };
  const fixture = function(action, extra) { return rpcCall('rpcTest.accessPolicy', Object.assign({ action: action }, extra || {}), options); };
  const check = function(role, resource, label) { return fixture('check', { role: role, resource: resource, label: label, actionName: 'access' }); };
  const summary = async function() { return rpcCall('accessPolicy.summary', {}, { token: admin.token }); };

  t.after(async function() { await rpcEnvelope('rpcTest.accessPolicy', { action: 'restorePacks' }, options); });

  await t.test('a settings pack extends the default pack', async function() {
    try {
      await fixture('applySettingsPacks', { packs: [{ name: 'trial', mode: 'extend', consents: [consent('access-test-trial-1', 'patient', 'Group', 'N')] }] });
      const resolved = await summary();
      assert.deepEqual(resolved.summary.packs, ['default', 'trial']);
      assert.deepEqual(resolved.summary.settingsPacksApplied, ['trial']);
      assert.equal((await check('patient', 'Group', 'normal')).granted, true);
      assert.equal((await check('citizen', 'Location', 'restricted')).granted, false, 'directory limits untouched');
    } finally {
      await fixture('restorePacks');
    }
    assert.equal((await check('patient', 'Group', 'normal')).granted, false, 'back to the default pack');
  });

  await t.test('a settings pack that widens a directory ceiling is reported', async function() {
    try {
      await fixture('applySettingsPacks', { packs: [{ name: 'open-up', mode: 'extend', consents: [consent('access-test-open-1', 'patient', 'Location', 'R')] }] });
      const resolved = await summary();
      assert.deepEqual(resolved.summary.widened, [{ role: 'patient', resource: 'Location', from: 'N', to: 'R', unlimited: false, by: 'open-up', directory: true }]);
      assert.ok(resolved.warnings.some(function(text) { return /widens/.test(text) && /patient/.test(text) && /Location/.test(text); }));
      // The pack said restricted, but the patient role's clearance is normal: still hidden.
      assert.equal((await check('patient', 'Location', 'restricted')).granted, false);
    } finally {
      await fixture('restorePacks');
    }
  });

  await t.test('a package pack extends core, and settings apply on top with a warning', async function() {
    try {
      await fixture('registerTestPackagePack', { pack: { name: 'access-test-clinic', package: '@access-test/clinic', zIndex: 50, mode: 'extend', locked: false,
        consents: [consent('access-test-clinic-1', 'patient', 'Group', 'N')] } });
      await fixture('applySettingsPacks', { packs: [{ name: 'trial', mode: 'extend', consents: [consent('access-test-trial-2', 'patient', 'List', 'N')] }] });
      const resolved = await summary();
      assert.deepEqual(resolved.summary.packs, ['default', 'access-test-clinic', 'trial']);
      assert.equal(resolved.summary.owner, '@access-test/clinic');
      assert.ok(resolved.warnings.some(function(text) { return /settings pack "trial" is modifying/.test(text); }));
      assert.equal((await check('patient', 'List', 'normal')).granted, true);
    } finally {
      await fixture('restorePacks');
    }
  });

  await t.test('a locked package pack makes settings packs ignored', async function() {
    try {
      await fixture('registerTestPackagePack', { pack: { name: 'access-test-locked', package: '@access-test/locked', zIndex: 50, mode: 'extend', locked: true,
        consents: [consent('access-test-locked-1', 'patient', 'Group', 'N')] } });
      await fixture('applySettingsPacks', { packs: [{ name: 'loosen', mode: 'extend', consents: [consent('access-test-loosen-1', 'citizen', 'Location', 'V')] }] });
      const resolved = await summary();
      assert.deepEqual(resolved.summary.packs, ['default', 'access-test-locked']);
      assert.deepEqual(resolved.summary.ignoredSettingsPacks, ['loosen']);
      // The locked pack's own patient -> Group grant is reported; nothing from the
      // ignored settings pack is, and no directory resource is widened.
      assert.equal(resolved.summary.widened.some(function(entry) { return entry.by === 'loosen'; }), false);
      assert.equal(resolved.summary.widened.some(function(entry) { return entry.directory === true; }), false);
      assert.equal((await check('citizen', 'Location', 'restricted')).granted, false);
    } finally {
      await fixture('restorePacks');
    }
  });

  await t.test('a malformed package pack reaches the resolver and makes settings packs ignored', async function() {
    try {
      const outcome = await fixture('registerTestPackagePack', { pack: { name: 'access-test-malformed', package: '@access-test/malformed', zIndex: 50, mode: 'extend', locked: 'yes',
        consents: [consent('access-test-malformed-1', 'patient', 'Group', 'N')] } });
      assert.equal(outcome.registered, false);
      await fixture('applySettingsPacks', { packs: [{ name: 'loosen', mode: 'extend', consents: [consent('access-test-loosen-2', 'citizen', 'Group', 'N')] }] });
      const resolved = await summary();
      assert.equal(resolved.summary.malformedPackagePacks, 1);
      assert.ok(resolved.summary.ignoredSettingsPacks.includes('loosen'));
      assert.equal(resolved.summary.settingsPacksApplied.includes('loosen'), false);
      assert.equal((await check('citizen', 'Group', 'unrestricted')).granted, false, 'the ignored settings grant is not in force');
      assert.ok(resolved.warnings.some(function(text) { return /@access-test\/malformed/.test(text) && /dropped/.test(text); }));
    } finally {
      await fixture('restorePacks');
    }
    const restored = await summary();
    assert.equal(restored.summary.malformedPackagePacks, 0, 'restorePacks forgets the stored malformed pack');
  });

  await t.test('a package pack may replace core', async function() {
    try {
      await fixture('registerTestPackagePack', { pack: { name: 'access-test-only', package: '@access-test/only', zIndex: 90, mode: 'replace', locked: true,
        consents: [consent('access-test-only-1', 'SYSTEM', 'Patient', 'V')] } });
      const resolved = await summary();
      assert.deepEqual(resolved.summary.packs, ['access-test-only']);
      assert.equal((await check('SYSTEM', 'Patient', 'very restricted')).granted, true);
      const patient = await check('patient', 'Observation', 'normal');
      assert.equal(patient.granted, false, 'the patient role holds nothing once core is replaced');
    } finally {
      await fixture('restorePacks');
    }
    assert.equal((await check('patient', 'Observation', 'normal')).granted, true, 'restored');
  });
});
