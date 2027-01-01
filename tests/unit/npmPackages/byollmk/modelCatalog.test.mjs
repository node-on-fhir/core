// tests/unit/npmPackages/byollmk/modelCatalog.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CLOUD_PROVIDERS,
  CLOUD_PROVIDER_IDS,
  isCloudProvider,
  getCloudProviderMeta,
  inferCloudProviderFromModel,
  destinationUrlForSelection,
  usesOpenAiCompletionTokens,
  formatBytes,
  normalizeProviderModels,
  getFallbackModels
} from '../../../../npmPackages/byollmk/lib/modelCatalog.js';

test('cloud provider catalog covers Anthropic, OpenAI, Google, and xAI', function() {
  assert.deepEqual(CLOUD_PROVIDER_IDS, ['anthropic', 'openai', 'google', 'xai']);
  assert.equal(CLOUD_PROVIDERS.length, 4);
  CLOUD_PROVIDER_IDS.forEach(function(id) {
    assert.equal(isCloudProvider(id), true, id);
    const meta = getCloudProviderMeta(id);
    assert.ok(meta && meta.label && meta.defaultOrigin.startsWith('https://'), id);
  });
  assert.equal(isCloudProvider('ollama'), false);
  assert.equal(isCloudProvider('umls'), false);
  assert.equal(isCloudProvider(null), false);
});

test('fallback catalogs are non-empty for every supported mode and provider', function() {
  ['anthropic', 'openai', 'google', 'xai', 'ollama', 'webllm'].forEach(function(id) {
    const models = getFallbackModels(id);
    assert.ok(models.length >= 3, id);
    assert.ok(models.some(function(m) { return m.featured; }), id);
  });
});

test('inferCloudProviderFromModel maps model prefixes accurately', function() {
  assert.equal(inferCloudProviderFromModel('claude-opus-4-8'), 'anthropic');
  assert.equal(inferCloudProviderFromModel('gpt-5'), 'openai');
  assert.equal(inferCloudProviderFromModel('o3-mini'), 'openai');
  assert.equal(inferCloudProviderFromModel('o4-mini'), 'openai');
  assert.equal(inferCloudProviderFromModel('gemini-2.5-pro'), 'google');
  assert.equal(inferCloudProviderFromModel('grok-4'), 'xai');
});

test('destinationUrlForSelection returns null for WebLLM and respects custom endpoints', function() {
  assert.equal(destinationUrlForSelection({ mode: 'webllm', model: 'Mistral-7B' }), null);
  assert.equal(destinationUrlForSelection({ mode: 'local-ollama' }), 'http://localhost:11434');
  assert.equal(destinationUrlForSelection({ mode: 'local-ollama', endpoint: 'http://10.0.0.5:11434' }), 'http://10.0.0.5:11434');
  assert.equal(destinationUrlForSelection({ mode: 'byollmk', apiProvider: 'google', model: 'gemini-2.5-pro' }), 'https://generativelanguage.googleapis.com');
  assert.equal(destinationUrlForSelection({ mode: 'byollmk', apiProvider: 'openai', endpoint: 'https://proxy.example.org/v1' }), 'https://proxy.example.org/v1');
});

test('usesOpenAiCompletionTokens identifies GPT-5 and o-series reasoning models', function() {
  assert.equal(usesOpenAiCompletionTokens('gpt-5'), true);
  assert.equal(usesOpenAiCompletionTokens('gpt-5.4'), true);
  assert.equal(usesOpenAiCompletionTokens('o1'), true);
  assert.equal(usesOpenAiCompletionTokens('o3-mini'), true);
  assert.equal(usesOpenAiCompletionTokens('o4-mini'), true);
  assert.equal(usesOpenAiCompletionTokens('gpt-4o'), false);
  assert.equal(usesOpenAiCompletionTokens('gpt-4.1'), false);
});

test('normalizeProviderModels handles Anthropic responses newest-first', function() {
  const result = normalizeProviderModels('anthropic', {
    data: [
      { id: 'claude-3-5-haiku-20241022', display_name: 'Claude 3.5 Haiku', created_at: '2024-10-22T00:00:00Z' },
      { id: 'claude-sonnet-4-6', display_name: 'Claude Sonnet 4.6', created_at: '2026-02-01T00:00:00Z' },
      { id: 'claude-opus-4-8', display_name: 'Claude Opus 4.8', created_at: '2026-08-01T00:00:00Z' },
      { id: 'claude-opus-4-8', display_name: 'Duplicate', created_at: '2026-08-01T00:00:00Z' }
    ]
  });
  assert.equal(result.length, 3);
  assert.equal(result[0].id, 'claude-opus-4-8');
  assert.equal(result[0].label, 'Claude Opus 4.8');
  assert.equal(result[0].featured, true);
  assert.equal(result[1].id, 'claude-sonnet-4-6');
  assert.equal(result[2].isSnapshot, true);
});

test('normalizeProviderModels filters non-chat OpenAI models and prioritizes canonical aliases', function() {
  const result = normalizeProviderModels('openai', {
    data: [
      { id: 'whisper-1', created: 1700000000 },
      { id: 'text-embedding-3-large', created: 1710000000 },
      { id: 'dall-e-3', created: 1710000000 },
      { id: 'tts-1-hd', created: 1710000000 },
      { id: 'gpt-4o-realtime-preview', created: 1720000000 },
      { id: 'gpt-4o-2024-08-06', created: 1723000000 },
      { id: 'gpt-4o', created: 1715000000 },
      { id: 'gpt-5', created: 1755000000 },
      { id: 'o4-mini', created: 1745000000 }
    ]
  });
  const ids = result.map(function(m) { return m.id; });
  assert.deepEqual(ids, ['gpt-5', 'o4-mini', 'gpt-4o', 'gpt-4o-2024-08-06']);
  assert.equal(result[0].featured, true);
  assert.equal(result[3].isSnapshot, true);
  assert.equal(result[3].featured, false);
});

test('normalizeProviderModels filters Google models to generateContent Gemini models sorted by version', function() {
  const result = normalizeProviderModels('google', {
    models: [
      { name: 'models/embedding-001', displayName: 'Embedding 001', supportedGenerationMethods: ['embedContent'] },
      { name: 'models/imagen-3.0-generate-002', displayName: 'Imagen 3', supportedGenerationMethods: ['predict'] },
      { name: 'models/gemini-2.0-flash', displayName: 'Gemini 2.0 Flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-pro-preview-05-06', displayName: 'Gemini 2.5 Pro Preview', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-pro', displayName: 'Gemini 2.5 Pro', supportedGenerationMethods: ['generateContent'] }
    ]
  });
  const ids = result.map(function(m) { return m.id; });
  assert.deepEqual(ids, ['gemini-2.5-pro', 'gemini-2.5-pro-preview-05-06', 'gemini-2.0-flash']);
  assert.equal(result[0].label, 'Gemini 2.5 Pro');
  assert.equal(result[0].featured, true);
  assert.equal(result[1].isSnapshot, true);
});

test('normalizeProviderModels filters xAI image models and sorts newest first', function() {
  const result = normalizeProviderModels('xai', {
    data: [
      { id: 'grok-2-image-1212', created: 1734000000 },
      { id: 'grok-3-mini', created: 1740000000 },
      { id: 'grok-4', created: 1752000000 }
    ]
  });
  assert.deepEqual(result.map(function(m) { return m.id; }), ['grok-4', 'grok-3-mini']);
});

test('normalizeProviderModels maps Ollama /api/tags output with human-readable sizes', function() {
  const result = normalizeProviderModels('ollama', {
    models: [
      { name: 'llama3.2:latest', size: 2019393189, modified_at: '2026-10-01T12:00:00Z' },
      { name: 'mistral:7b', size: 4400000000, modified_at: '2026-11-01T12:00:00Z' }
    ]
  });
  assert.equal(result.length, 2);
  assert.equal(result[0].id, 'mistral:7b');
  assert.equal(result[0].size, '4.1 GB');
  assert.equal(result[1].id, 'llama3.2:latest');
  assert.equal(result[1].size, '1.9 GB');
});

test('formatBytes formats GB, MB, KB and ignores invalid inputs', function() {
  assert.equal(formatBytes(0), '');
  assert.equal(formatBytes(null), '');
  assert.equal(formatBytes(512 * 1024), '512 KB');
  assert.equal(formatBytes(650 * 1024 * 1024), '650 MB');
  assert.equal(formatBytes(2 * 1024 * 1024 * 1024), '2.0 GB');
});
