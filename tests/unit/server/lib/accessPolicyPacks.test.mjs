// tests/unit/server/lib/accessPolicyPacks.test.mjs
//
//   node --test tests/unit/server/lib/accessPolicyPacks.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { resolvePacks, validatePack } = require('../../../../server/lib/accessPolicyPacks.js');

function consent(id, role, resource, label, actions) {
  return {
    resourceType: 'Consent', id: id, status: 'active',
    provision: { type: 'deny', provision: [{
      type: 'permit',
      actor: [{ role: { coding: [{ display: role }] } }],
      action: [{ coding: (actions || ['access']).map(function(code) { return { code: code }; }) }],
      securityLabel: label ? [{ code: label }] : undefined,
      class: [{ code: resource }]
    }] }
  };
}
const core = { name: 'default', consents: [
  consent('core-citizen-location', 'citizen', 'Location', 'U'),
  consent('core-provider-patient', 'healthcare provider', 'Patient', 'N')
] };
function pairs(grants) {
  return grants.map(function(grant) { return grant.role + '|' + grant.resource + '|' + grant.maxConfidentiality; });
}

test('core alone', function() {
  const resolved = resolvePacks({ core: core, packagePacks: [], settingsPacks: [] });
  assert.deepEqual(pairs(resolved.grants), ['citizen|Location|U', 'healthcare provider|Patient|N']);
  assert.deepEqual(resolved.summary.packs, ['default']);
  assert.equal(resolved.summary.owner, 'core');
  assert.equal(resolved.summary.grants, 2);
  assert.deepEqual(resolved.summary.roles, ['citizen', 'healthcare provider']);
  assert.deepEqual(resolved.warnings, []);
});

test('a settings pack extends core', function() {
  const resolved = resolvePacks({ core: core, packagePacks: [], settingsPacks: [
    { name: 'trial', mode: 'extend', consents: [consent('trial-1', 'patient', 'Location', 'N')] }
  ] });
  assert.deepEqual(resolved.summary.packs, ['default', 'trial']);
  assert.deepEqual(resolved.summary.settingsPacksApplied, ['trial']);
  assert.equal(resolved.grants.length, 3);
});

test('a settings pack may replace core, and that is warned', function() {
  const resolved = resolvePacks({ core: core, packagePacks: [], settingsPacks: [
    { name: 'only-this', mode: 'replace', consents: [consent('only-1', 'patient', 'Patient', 'N')] }
  ] });
  assert.deepEqual(pairs(resolved.grants), ['patient|Patient|N']);
  assert.deepEqual(resolved.summary.packs, ['only-this']);
  assert.ok(resolved.warnings.some(function(text) { return /replaced/.test(text) && /only-this/.test(text); }));
});

test('a package pack extends core; settings then apply on top, loudly', function() {
  const resolved = resolvePacks({
    core: core,
    packagePacks: [{ name: 'clinic', package: '@x/clinic', zIndex: 50, mode: 'extend', locked: false, consents: [consent('clinic-1', 'patient', 'Patient', 'N')] }],
    settingsPacks: [{ name: 'trial', mode: 'extend', consents: [consent('trial-1', 'patient', 'Location', 'N')] }]
  });
  assert.deepEqual(resolved.summary.packs, ['default', 'clinic', 'trial']);
  assert.equal(resolved.summary.owner, '@x/clinic');
  assert.deepEqual(resolved.summary.settingsPacksApplied, ['trial']);
  assert.ok(resolved.warnings.some(function(text) { return /settings/.test(text) && /@x\/clinic/.test(text) && /trial/.test(text); }));
});

test('a locked package pack makes settings packs ignored', function() {
  const resolved = resolvePacks({
    core: core,
    packagePacks: [{ name: 'clinic', package: '@x/clinic', zIndex: 50, mode: 'extend', locked: true, consents: [consent('clinic-1', 'patient', 'Patient', 'N')] }],
    settingsPacks: [{ name: 'trial', mode: 'replace', consents: [consent('trial-1', 'citizen', 'Patient', 'V')] }]
  });
  assert.deepEqual(resolved.summary.packs, ['default', 'clinic']);
  assert.equal(resolved.summary.locked, true);
  assert.deepEqual(resolved.summary.ignoredSettingsPacks, ['trial']);
  assert.equal(resolved.grants.some(function(grant) { return grant.id === 'trial-1'; }), false);
  assert.ok(resolved.warnings.some(function(text) { return /ignored/.test(text) && /trial/.test(text) && /locked/.test(text); }));
});

test('a package pack may replace core', function() {
  const resolved = resolvePacks({
    core: core,
    packagePacks: [{ name: 'desktop', package: '@x/desktop', zIndex: 100, mode: 'replace', locked: true, consents: [consent('desktop-1', 'SYSTEM', 'Patient', 'V')] }],
    settingsPacks: []
  });
  assert.deepEqual(pairs(resolved.grants), ['SYSTEM|Patient|V']);
  assert.deepEqual(resolved.summary.packs, ['desktop']);
  assert.ok(resolved.warnings.some(function(text) { return /replaced/.test(text); }));
});

test('one package owns policy: the highest zIndex wins, the rest are ignored', function() {
  const resolved = resolvePacks({
    core: core,
    packagePacks: [
      { name: 'low', package: '@x/low', zIndex: 10, mode: 'extend', locked: false, consents: [consent('low-1', 'patient', 'Patient', 'N')] },
      { name: 'high', package: '@x/high', zIndex: 90, mode: 'extend', locked: false, consents: [consent('high-1', 'patient', 'Location', 'N')] }
    ],
    settingsPacks: []
  });
  assert.equal(resolved.summary.owner, '@x/high');
  assert.deepEqual(resolved.summary.ignoredPackagePacks, ['low']);
  assert.equal(resolved.grants.some(function(grant) { return grant.id === 'low-1'; }), false);
  assert.ok(resolved.warnings.some(function(text) { return /@x\/low/.test(text); }));
});

test('a zIndex tie is decided by package name and warned', function() {
  const resolved = resolvePacks({
    core: core,
    packagePacks: [
      { name: 'b-pack', package: '@x/b', zIndex: 50, mode: 'extend', locked: false, consents: [] },
      { name: 'a-pack', package: '@x/a', zIndex: 50, mode: 'extend', locked: false, consents: [] }
    ],
    settingsPacks: []
  });
  assert.equal(resolved.summary.owner, '@x/a');
  assert.ok(resolved.warnings.some(function(text) { return /tie/.test(text); }));
});

test('a consent that cannot be read is dropped and warned, and the rest still load', function() {
  const broken = consent('broken', 'patient', 'Patient', 'N');
  broken.provision.provision = [];
  const resolved = resolvePacks({ core: { name: 'default', consents: core.consents.concat([broken]) }, packagePacks: [], settingsPacks: [] });
  assert.equal(resolved.grants.length, 2);
  assert.equal(resolved.summary.consents, 3);
  assert.ok(resolved.warnings.some(function(text) { return /broken/.test(text); }));
});

test('a malformed pack is dropped whole and warned', function() {
  const resolved = resolvePacks({ core: core, packagePacks: [], settingsPacks: [
    { name: '', mode: 'extend', consents: [] },
    { name: 'bad-mode', mode: 'merge', consents: [] },
    { name: 'no-list', mode: 'extend', consents: 'everything' },
    null
  ] });
  assert.deepEqual(resolved.summary.packs, ['default']);
  assert.equal(resolved.warnings.length, 4);
});

test('widening a ceiling on a directory resource is reported', function() {
  const resolved = resolvePacks({ core: core, packagePacks: [], settingsPacks: [
    { name: 'open-up', mode: 'extend', consents: [consent('open-1', 'citizen', 'Location', 'R')] }
  ] });
  assert.deepEqual(resolved.summary.widened, [{ role: 'citizen', resource: 'Location', from: 'U', to: 'R', by: 'open-up' }]);
  assert.ok(resolved.warnings.some(function(text) { return /widens/.test(text) && /citizen/.test(text) && /Location/.test(text); }));
});

test('granting a directory resource to a role that had none is reported as widening from nothing', function() {
  const resolved = resolvePacks({ core: core, packagePacks: [], settingsPacks: [
    { name: 'new-reach', mode: 'extend', consents: [consent('new-1', 'patient', 'Organization', 'N')] }
  ] });
  assert.deepEqual(resolved.summary.widened, [{ role: 'patient', resource: 'Organization', from: null, to: 'N', by: 'new-reach' }]);
});

test('validatePack names what is wrong', function() {
  assert.equal(validatePack({ name: 'ok', mode: 'extend', consents: [] }, 'settings').ok, true);
  assert.match(validatePack({ name: 'x', mode: 'extend', consents: [], zIndex: 'high', package: '@x/p' }, 'package').problems.join(' '), /zIndex/);
  assert.match(validatePack({ name: 'x', mode: 'extend', consents: [] }, 'package').problems.join(' '), /package/);
});
