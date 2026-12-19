// tests/unit/imports/lib/onrampingChecklist.test.mjs
// Run: node --experimental-detect-module --test tests/unit/imports/lib/onrampingChecklist.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import checklist from '../../../../imports/lib/onrampingChecklist.js';
const { hasAiModelKey, buildOnrampingChecklist } = checklist;

test('a new account has both steps left to do', function() {
  const result = buildOnrampingChecklist({ apiKeys: [], patientId: '' });
  assert.deepEqual(result.items.map(function(i) { return [i.id, i.done]; }),
    [['demographics', false], ['aiModelKey', false]]);
  assert.equal(result.remaining, 2);
  assert.equal(result.complete, false);
});

test('the demographics step comes first', function() {
  assert.equal(buildOnrampingChecklist({}).items[0].id, 'demographics');
});

test('a key for an AI model service ticks the key step', function() {
  ['anthropic', 'openai', 'google', 'xai'].forEach(function(provider) {
    assert.equal(hasAiModelKey([{ provider: provider }]), true, provider);
  });
});

test('a key for some other service does not tick the key step', function() {
  assert.equal(hasAiModelKey([{ provider: 'umls' }, { provider: 'googleMaps' }, { provider: 'custom' }]), false);
});

test('a linked patient record ticks the demographics step', function() {
  const result = buildOnrampingChecklist({ apiKeys: [], patientId: 'abc' });
  assert.equal(result.items[0].done, true);
  assert.equal(result.remaining, 1);
});

test('everything done reads as complete', function() {
  const result = buildOnrampingChecklist({ apiKeys: [{ provider: 'anthropic' }], patientId: 'abc' });
  assert.equal(result.complete, true);
  assert.equal(result.remaining, 0);
});

test('missing or malformed facts do not throw', function() {
  assert.equal(buildOnrampingChecklist(null).remaining, 2);
  assert.equal(buildOnrampingChecklist({ apiKeys: 'nope' }).remaining, 2);
  assert.equal(hasAiModelKey([null, undefined, {}]), false);
});
