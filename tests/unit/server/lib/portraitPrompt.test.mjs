// tests/unit/server/lib/portraitPrompt.test.mjs
//
// Run: node --test tests/unit/server/lib/portraitPrompt.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import portraitPromptModule from '../../../../server/lib/portraitPrompt.js';
const { composePortraitPrompt, PORTRAIT_BASE_PROMPT, MAX_USER_PROMPT_LENGTH } = portraitPromptModule;

test('layers are joined in order: base, house style, fragments', function() {
  const result = composePortraitPrompt({
    basePrompt: 'BASE',
    houseStyle: 'HOUSE',
    fragments: [{ name: 'moonbase', text: 'ROLE' }, { name: 'other', text: 'EXTRA' }],
    userPrompt: 'red bandana'
  });
  assert.equal(result.instructions, 'BASE\n\nHOUSE\n\nROLE\n\nEXTRA');
  assert.equal(result.prompt, 'red bandana');
  assert.deepEqual(result.layers, ['base', 'houseStyle', 'moonbase', 'other', 'user']);
});

test('empty layers are skipped and not listed', function() {
  const result = composePortraitPrompt({
    basePrompt: 'BASE',
    houseStyle: '   ',
    fragments: [{ name: 'quiet', text: '' }, { name: 'loud', text: 'X' }],
    userPrompt: ''
  });
  assert.equal(result.instructions, 'BASE\n\nX');
  assert.deepEqual(result.layers, ['base', 'loud']);
  assert.equal(result.prompt, 'A portrait of this settler.');
});

test('defaults: base prompt constant, no fragments', function() {
  const result = composePortraitPrompt({ userPrompt: 'grinning' });
  assert.equal(result.instructions, PORTRAIT_BASE_PROMPT);
  assert.deepEqual(result.layers, ['base', 'user']);
});

test('user prompt is trimmed and capped', function() {
  const result = composePortraitPrompt({ userPrompt: '  ' + 'a'.repeat(MAX_USER_PROMPT_LENGTH + 50) + '  ' });
  assert.equal(result.prompt.length, MAX_USER_PROMPT_LENGTH);
});

test('non-string fragment text is ignored', function() {
  const result = composePortraitPrompt({ basePrompt: 'BASE', fragments: [{ name: 'bad', text: { a: 1 } }, null], userPrompt: 'x' });
  assert.equal(result.instructions, 'BASE');
});
