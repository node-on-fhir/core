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
  assert.deepEqual(resolved.summary.widened, [{ role: 'citizen', resource: 'Location', from: 'U', to: 'R', unlimited: false, by: 'open-up', directory: true }]);
  assert.ok(resolved.warnings.some(function(text) { return /widens/.test(text) && /citizen/.test(text) && /Location/.test(text); }));
});

test('granting a directory resource to a role that had none is reported as widening from nothing', function() {
  const resolved = resolvePacks({ core: core, packagePacks: [], settingsPacks: [
    { name: 'new-reach', mode: 'extend', consents: [consent('new-1', 'patient', 'Organization', 'N')] }
  ] });
  assert.deepEqual(resolved.summary.widened, [{ role: 'patient', resource: 'Organization', from: null, to: 'N', unlimited: false, by: 'new-reach', directory: true }]);
});

test('validatePack names what is wrong', function() {
  assert.equal(validatePack({ name: 'ok', mode: 'extend', consents: [] }, 'settings').ok, true);
  assert.match(validatePack({ name: 'x', mode: 'extend', consents: [], zIndex: 'high', package: '@x/p' }, 'package').problems.join(' '), /zIndex/);
  assert.match(validatePack({ name: 'x', mode: 'extend', consents: [] }, 'package').problems.join(' '), /package/);
});

function warned(resolved, pattern) {
  return resolved.warnings.filter(function(text) { return pattern.test(text); });
}
const okPackage = { name: 'clinic', package: '@x/clinic', zIndex: 50, mode: 'extend', locked: false, consents: [consent('clinic-1', 'patient', 'Patient', 'N')] };

test('a role name containing the separator is reported whole', function() {
  const resolved = resolvePacks({ core: core, packagePacks: [], settingsPacks: [
    { name: 'pipe', mode: 'extend', consents: [consent('p-1', 'x|y', 'Location', 'V')] }
  ] });
  assert.deepEqual(resolved.summary.widened, [{ role: 'x|y', resource: 'Location', from: null, to: 'V', unlimited: false, by: 'pipe', directory: true }]);
  assert.ok(resolved.warnings.some(function(text) { return /x\|y/.test(text) && /Location/.test(text); }));
});

test('a lock that is not a boolean makes the package pack malformed', function() {
  const base = { name: 'x', package: '@x/p', zIndex: 1, mode: 'extend', consents: [] };
  assert.match(validatePack(Object.assign({}, base, { locked: 'true' }), 'package').problems.join(' '), /locked/);
  assert.equal(validatePack(Object.assign({}, base, { locked: undefined }), 'package').ok, true);
  assert.equal(validatePack(base, 'package').ok, true);
  assert.equal(validatePack(Object.assign({}, base, { locked: true }), 'package').ok, true);
});

test('a malformed package pack makes settings packs ignored', function() {
  const resolved = resolvePacks({
    core: core,
    packagePacks: [
      { name: 'bad', package: '@x/bad', zIndex: 99, mode: 'extend', locked: 'true', consents: [] },
      okPackage
    ],
    settingsPacks: [{ name: 'trial', mode: 'extend', consents: [consent('trial-1', 'citizen', 'Patient', 'V')] }]
  });
  assert.deepEqual(resolved.summary.ignoredSettingsPacks, ['trial']);
  assert.equal(resolved.grants.some(function(grant) { return grant.id === 'trial-1'; }), false);
  assert.equal(resolved.summary.malformedPackagePacks, 1);
  assert.equal(resolved.summary.owner, '@x/clinic');
  assert.ok(resolved.warnings.some(function(text) { return /ignored/.test(text) && /could not be read/.test(text); }));
});

test('no malformed package pack means no malformed count', function() {
  const resolved = resolvePacks({ core: core, packagePacks: [okPackage], settingsPacks: [] });
  assert.equal(resolved.summary.malformedPackagePacks, 0);
});

test('the same settings pack twice is applied once and warned', function() {
  const pack = { name: 'trial', mode: 'extend', consents: [consent('trial-1', 'patient', 'Location', 'N')] };
  const resolved = resolvePacks({ core: core, packagePacks: [], settingsPacks: [pack, pack] });
  assert.deepEqual(resolved.summary.packs, ['default', 'trial']);
  assert.equal(resolved.summary.grants, 3);
  assert.equal(warned(resolved, /duplicate/).length, 1);
});

test('the same package pack twice is one owner and one duplicate warning', function() {
  const resolved = resolvePacks({ core: core, packagePacks: [okPackage, okPackage], settingsPacks: [] });
  assert.equal(resolved.summary.owner, '@x/clinic');
  assert.deepEqual(resolved.summary.ignoredPackagePacks, []);
  // /zIndex tie/, not /tie/: the widening warning for role "patient" contains "tie".
  assert.equal(warned(resolved, /zIndex tie/).length, 0);
  assert.deepEqual(resolved.summary.errors, []);
  assert.equal(warned(resolved, /ignored/).length, 0);
  assert.equal(warned(resolved, /duplicate/).length, 1);
});

test('an unlimited ceiling is reported as no ceiling, never null', function() {
  const resolved = resolvePacks({ core: core, packagePacks: [], settingsPacks: [
    { name: 'wide', mode: 'extend', consents: [consent('w-1', 'citizen', 'Location', undefined)] }
  ] });
  assert.deepEqual(resolved.summary.widened, [{ role: 'citizen', resource: 'Location', from: 'U', to: null, unlimited: true, by: 'wide', directory: true }]);
  const text = warned(resolved, /widens/);
  assert.equal(text.length, 1);
  assert.match(text[0], /no ceiling/);
  assert.doesNotMatch(text[0], /null/);
});

test('summary.replacedBy names the last replacing pack, or null', function() {
  assert.equal(resolvePacks({ core: core, packagePacks: [], settingsPacks: [] }).summary.replacedBy, null);
  const bySettings = resolvePacks({ core: core, packagePacks: [], settingsPacks: [
    { name: 'only-this', mode: 'replace', consents: [] }
  ] });
  assert.equal(bySettings.summary.replacedBy, 'only-this');
  const byPackage = resolvePacks({ core: core, settingsPacks: [], packagePacks: [
    { name: 'desktop', package: '@x/desktop', zIndex: 1, mode: 'replace', locked: true, consents: [] }
  ] });
  assert.equal(byPackage.summary.replacedBy, 'desktop');
});

test('a replace pack that grants a directory resource above core is reported', function() {
  const resolved = resolvePacks({ core: core, packagePacks: [], settingsPacks: [
    { name: 'swap', mode: 'replace', consents: [consent('s-1', 'citizen', 'Location', 'R')] }
  ] });
  assert.deepEqual(resolved.summary.widened, [{ role: 'citizen', resource: 'Location', from: 'U', to: 'R', unlimited: false, by: 'swap', directory: true }]);
});

test('a missing core is warned and nothing throws', function() {
  const resolved = resolvePacks({ core: undefined, packagePacks: [], settingsPacks: [] });
  assert.equal(resolved.grants.length, 0);
  assert.ok(resolved.warnings.some(function(text) { return /core pack/.test(text); }));
});

test('undefined pack lists are treated as empty', function() {
  const resolved = resolvePacks({ core: core });
  assert.equal(resolved.summary.grants, 2);
  assert.deepEqual(resolved.warnings, []);
});

// ---- Final fix round ----

test('a pack widening a non-directory resource is reported, with directory: false', function() {
  const resolved = resolvePacks({ core: core, packagePacks: [], settingsPacks: [
    { name: 'see-all', mode: 'extend', consents: [consent('see-1', 'healthcare provider', 'Patient', undefined)] }
  ] });
  assert.deepEqual(resolved.summary.widened, [{ role: 'healthcare provider', resource: 'Patient', from: 'N', to: null, unlimited: true, by: 'see-all', directory: false }]);
  const text = warned(resolved, /widens/);
  assert.equal(text.length, 1);
  assert.match(text[0], /healthcare provider/);
  assert.match(text[0], /Patient/);
  assert.match(text[0], /resource type/);
});

test('every applied settings pack is warned with the grants it adds, even over core alone', function() {
  const resolved = resolvePacks({ core: core, packagePacks: [], settingsPacks: [
    { name: 'trial', mode: 'extend', consents: [consent('trial-1', 'patient', 'Group', 'N'), consent('trial-2', 'patient', 'List', 'N')] }
  ] });
  const text = warned(resolved, /settings pack "trial" is modifying/);
  assert.equal(text.length, 1);
  assert.match(text[0], /adds 2 grants/);
});

test('a replacing settings pack is warned with the grants it adds and removes', function() {
  const resolved = resolvePacks({ core: core, packagePacks: [], settingsPacks: [
    { name: 'only-this', mode: 'replace', consents: [consent('only-1', 'patient', 'Patient', 'N')] }
  ] });
  const text = warned(resolved, /settings pack "only-this" is modifying/);
  assert.equal(text.length, 1);
  assert.match(text[0], /adds 1 grant\b/);
  assert.match(text[0], /removes 2 grants/);
});

test('a settings pack over a package pack keeps the package sentence and adds the count', function() {
  const resolved = resolvePacks({ core: core, packagePacks: [okPackage], settingsPacks: [
    { name: 'trial', mode: 'extend', consents: [consent('trial-1', 'patient', 'Group', 'N')] }
  ] });
  const text = warned(resolved, /The settings pack "trial" is modifying the access policy supplied by package @x\/clinic/);
  assert.equal(text.length, 1);
  assert.match(text[0], /adds 1 grant\b/);
});

test('a dropped package pack is named in the warning', function() {
  const resolved = resolvePacks({ core: core, settingsPacks: [], packagePacks: [
    { name: 'bad', package: '@x/bad', zIndex: 99, mode: 'extend', locked: 'yes', consents: [] }
  ] });
  const text = warned(resolved, /package pack .*was dropped/);
  assert.equal(text.length, 1);
  assert.match(text[0], /@x\/bad/);
  assert.match(text[0], /"bad"/);
  assert.equal(resolved.summary.malformedPackagePacks, 1);
});

test('a core pack that yields no grants is warned', function() {
  const resolved = resolvePacks({ core: { name: 'default', consents: [] }, packagePacks: [], settingsPacks: [] });
  assert.equal(resolved.summary.grants, 0);
  assert.ok(resolved.warnings.some(function(text) { return /no grants/.test(text); }));
});

test('a zIndex tie is an error as well as a warning', function() {
  const resolved = resolvePacks({
    core: core,
    packagePacks: [
      { name: 'b-pack', package: '@x/b', zIndex: 50, mode: 'extend', locked: false, consents: [] },
      { name: 'a-pack', package: '@x/a', zIndex: 50, mode: 'extend', locked: false, consents: [] }
    ],
    settingsPacks: []
  });
  assert.equal(resolved.summary.errors.length, 1);
  assert.match(resolved.summary.errors[0], /tie/);
});

test('core alone has no errors', function() {
  assert.deepEqual(resolvePacks({ core: core, packagePacks: [], settingsPacks: [] }).summary.errors, []);
});

// ---- Final fix round 2: a pack that adds an action must be reported ----

test('a package pack adding a new action on a pair core grants is reported in addedActions', function() {
  const resolved = resolvePacks({ core: core, settingsPacks: [], packagePacks: [
    { name: 'clinic-correct', package: '@x/clinic', zIndex: 50, mode: 'extend', locked: false,
      consents: [consent('cc-1', 'healthcare provider', 'Patient', 'N', ['correct'])] }
  ] });
  assert.deepEqual(resolved.summary.addedActions, [{ role: 'healthcare provider', resource: 'Patient', action: 'correct', directory: false, by: 'clinic-correct' }]);
  assert.deepEqual(resolved.summary.widened, []);
  assert.ok(resolved.warnings.some(function(text) { return /correct/.test(text) && /Patient/.test(text); }));
});

test('a settings pack adding an action on a directory resource is reported as directory', function() {
  const resolved = resolvePacks({ core: core, packagePacks: [], settingsPacks: [
    { name: 'edit-places', mode: 'extend', consents: [consent('ep-1', 'citizen', 'Location', 'U', ['correct'])] }
  ] });
  assert.deepEqual(resolved.summary.addedActions, [{ role: 'citizen', resource: 'Location', action: 'correct', directory: true, by: 'edit-places' }]);
  assert.deepEqual(resolved.summary.widened, []);
  const text = warned(resolved, /directory/).filter(function(line) { return /correct/.test(line) && /citizen/.test(line); });
  assert.equal(text.length, 1);
  assert.match(text[0], /Location/);
});

test('a pack that only repeats an existing tuple adds no actions', function() {
  const resolved = resolvePacks({ core: core, packagePacks: [], settingsPacks: [
    { name: 'again', mode: 'extend', consents: [consent('ag-1', 'citizen', 'Location', 'U', ['access'])] }
  ] });
  assert.deepEqual(resolved.summary.addedActions, []);
});

test('a role name containing | and " is reported whole in addedActions', function() {
  const role = 'a|b"c';
  const resolved = resolvePacks({ core: core, packagePacks: [], settingsPacks: [
    { name: 'odd', mode: 'extend', consents: [consent('odd-1', role, 'Patient', 'N', ['access'])] }
  ] });
  assert.deepEqual(resolved.summary.addedActions, [{ role: role, resource: 'Patient', action: 'access', directory: false, by: 'odd' }]);
});

test('an owning package pack with no new actions is still warned with its grant count', function() {
  const resolved = resolvePacks({ core: core, settingsPacks: [], packagePacks: [
    { name: 'same', package: '@x/same', zIndex: 5, mode: 'extend', locked: false,
      consents: [consent('same-1', 'citizen', 'Location', 'U')] }
  ] });
  assert.deepEqual(resolved.summary.addedActions, []);
  const text = warned(resolved, /Package @x\/same supplies access-policy pack "same"/);
  assert.equal(text.length, 1);
  assert.match(text[0], /adds 1 grant\b/);
});

test('a replacing package pack is warned with the grants in force, and its actions are not listed one by one', function() {
  const resolved = resolvePacks({ core: core, settingsPacks: [], packagePacks: [
    { name: 'desktop', package: '@x/desktop', zIndex: 100, mode: 'replace', locked: true, consents: [consent('desktop-1', 'SYSTEM', 'Patient', 'V')] }
  ] });
  assert.deepEqual(resolved.summary.addedActions, []);
  const text = warned(resolved, /Package @x\/desktop supplies access-policy pack "desktop"/);
  assert.equal(text.length, 1);
  assert.match(text[0], /replaces core: 1 grant in force/);
});

test('core alone adds no actions and warns nothing', function() {
  const resolved = resolvePacks({ core: core, packagePacks: [], settingsPacks: [] });
  assert.deepEqual(resolved.summary.addedActions, []);
  assert.deepEqual(resolved.warnings, []);
});
