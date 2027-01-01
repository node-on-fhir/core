// tests/unit/npmPackages/byollmk/llmEndpoint.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { checkLlmEndpoint, isMetadataAddress } from '../../../../npmPackages/byollmk/lib/llmEndpoint.js';

test('allows standard https APIs and loopback/private Ollama addresses', function() {
  assert.equal(checkLlmEndpoint('https://api.anthropic.com').ok, true);
  assert.equal(checkLlmEndpoint('http://localhost:11434').ok, true);
  assert.equal(checkLlmEndpoint('http://127.0.0.1:11434/').base, 'http://127.0.0.1:11434');
  assert.equal(checkLlmEndpoint('http://192.168.1.25:11434').ok, true);
});

test('blocks non-http protocols, embedded credentials, and cloud metadata services', function() {
  assert.equal(checkLlmEndpoint('file:///etc/passwd').ok, false);
  assert.equal(checkLlmEndpoint('https://user:pass@api.openai.com').ok, false);
  assert.equal(checkLlmEndpoint('http://169.254.169.254/latest/meta-data').ok, false);
  assert.equal(checkLlmEndpoint('http://metadata.google.internal').ok, false);
  assert.equal(isMetadataAddress('::ffff:169.254.169.254'), true);
  assert.equal(isMetadataAddress('fd00:ec2::254'), true);
  assert.equal(isMetadataAddress('100.100.100.200'), true);
  assert.equal(isMetadataAddress('api.openai.com'), false);
});
