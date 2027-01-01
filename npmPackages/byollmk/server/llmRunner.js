// npmPackages/byollmk/server/llmRunner.js
//
// Zero-dependency HTTP runner for BYOLLMK providers (Anthropic, OpenAI,
// Google Gemini, xAI), Ollama, and Azure OpenAI, plus live model discovery
// reusing core's `imports/lib/apiKeyChecks.js` request definitions.
//
// SECURITY:
//   - Keys are never logged, returned, or placed in URLs.
//   - Caller-supplied endpoints are validated with checkLlmEndpoint() + DNS
//     resolution check against cloud metadata IPs.
//   - Redirects are never followed (`redirect: 'manual'`).

import { Meteor } from 'meteor/meteor';
import { fetch } from 'meteor/fetch';
import { get } from 'lodash';
import { promises as dnsPromises } from 'dns';

import { buildKeyCheckRequest } from '/imports/lib/apiKeyChecks.js';
import { checkLlmEndpoint, isMetadataAddress } from '../lib/llmEndpoint.js';
import {
  isCloudProvider,
  getCloudProviderMeta,
  usesOpenAiCompletionTokens,
  normalizeProviderModels,
  getFallbackModels
} from '../lib/modelCatalog.js';

const log = (Meteor.Logger ? Meteor.Logger.for('byollmk') : console);

const LIST_MODELS_TIMEOUT_MS = 8 * 1000;
const OLLAMA_LIST_TIMEOUT_MS = 4 * 1000;
const MODEL_CACHE_TTL_MS = 15 * 60 * 1000;

// In-memory per-account model catalog cache: '<userId>:<provider>:<endpoint>' -> { models, fetchedAt }
const modelListCache = new Map();

export async function requireSafeEndpoint(rawUrl) {
  const checked = checkLlmEndpoint(rawUrl);
  if (!checked.ok) {
    throw new Meteor.Error('invalid-endpoint', checked.reason);
  }
  let addresses = [];
  try {
    addresses = await dnsPromises.lookup(checked.hostname, { all: true });
  } catch (lookupError) {
    log.debug && log.debug('LLM endpoint host did not resolve', { host: checked.host, code: lookupError.code });
  }
  const blocked = addresses.some(function(entry) { return isMetadataAddress(get(entry, 'address')); });
  if (blocked) {
    throw new Meteor.Error('invalid-endpoint', 'That address is a cloud metadata service, not a language model endpoint.');
  }
  return checked;
}

async function fetchJsonNoRedirect(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(function() { controller.abort(); }, timeoutMs);
  try {
    const response = await fetch(url, Object.assign({}, options, {
      redirect: 'manual',
      signal: controller.signal
    }));
    if (response.status >= 300 && response.status < 400) {
      throw new Meteor.Error('llm-redirect', 'The endpoint answered with a redirect (HTTP ' + response.status + '). Enter the final address of the model server.');
    }
    return response;
  } finally {
    clearTimeout(timer);
  }
}

function assertCleanKey(apiKey) {
  const cleanKey = String(apiKey || '').trim();
  if (!cleanKey) {
    throw new Meteor.Error('missing-api-key', 'An API key is required for this provider.');
  }
  if (cleanKey.length > 4096 || !/^[\x21-\x7E]+$/.test(cleanKey)) {
    throw new Meteor.Error('invalid-api-key',
      'The API key contains whitespace or non-printable characters — check what was pasted.');
  }
  return cleanKey;
}

// Resolve the key to use: explicit caller-supplied key wins; otherwise read
// the caller's saved key server-side via Meteor.UserApiKeys (never sent back
// to the browser).
export async function resolveApiKeyForUser(userId, provider, explicitKey) {
  const trimmed = typeof explicitKey === 'string' ? explicitKey.trim() : '';
  if (trimmed) {
    return assertCleanKey(trimmed);
  }
  const hostStore = Meteor.UserApiKeys;
  if (hostStore && typeof hostStore.getApiKeyForProvider === 'function' && userId && provider) {
    const saved = await hostStore.getApiKeyForProvider(userId, provider);
    if (saved) {
      return assertCleanKey(saved);
    }
  }
  return '';
}

export async function listModelsForProvider({ userId, provider, apiKey, endpoint, forceRefresh = false }) {
  const now = Date.now();
  const normalizedEndpoint = typeof endpoint === 'string' ? endpoint.trim().replace(/\/+$/, '') : '';
  const cacheKey = (userId || 'anon') + ':' + provider + ':' + normalizedEndpoint;

  if (!forceRefresh && !apiKey) {
    const cached = modelListCache.get(cacheKey);
    if (cached && (now - cached.fetchedAt) < MODEL_CACHE_TTL_MS) {
      return {
        provider: provider,
        models: cached.models,
        source: 'cache',
        fetchedAt: new Date(cached.fetchedAt)
      };
    }
  }

  // Ollama: list locally pulled models via GET <endpoint>/api/tags
  if (provider === 'ollama' || provider === 'local-ollama') {
    const target = await requireSafeEndpoint(normalizedEndpoint || 'http://localhost:11434');
    try {
      const response = await fetchJsonNoRedirect(target.base + '/api/tags', { method: 'GET' }, OLLAMA_LIST_TIMEOUT_MS);
      if (response.ok) {
        const json = await response.json();
        const models = normalizeProviderModels('ollama', json);
        if (models.length > 0) {
          modelListCache.set(cacheKey, { models: models, fetchedAt: now });
          return {
            provider: 'ollama',
            models: models,
            source: 'live',
            fetchedAt: new Date(now)
          };
        }
        return {
          provider: 'ollama',
          models: [],
          source: 'live',
          fetchedAt: new Date(now),
          note: 'Ollama responded, but no models are pulled yet (run `ollama pull llama3.2`).'
        };
      }
      log.warn && log.warn('Ollama /api/tags returned non-OK status', { status: response.status, host: target.host });
    } catch (error) {
      log.debug && log.debug('Ollama /api/tags unreachable', { host: target.host, error: get(error, 'name', 'Error') });
    }
    return {
      provider: 'ollama',
      models: getFallbackModels('ollama'),
      source: 'fallback',
      fetchedAt: null,
      note: 'Could not reach Ollama at ' + target.origin + '. Showing default suggestions.'
    };
  }

  // Cloud providers: reuse core's buildKeyCheckRequest (same URLs & headers)
  if (!isCloudProvider(provider)) {
    return {
      provider: provider,
      models: getFallbackModels(provider),
      source: 'fallback',
      fetchedAt: null
    };
  }

  let resolvedKey = '';
  try {
    resolvedKey = await resolveApiKeyForUser(userId, provider, apiKey);
  } catch (keyError) {
    return {
      provider: provider,
      models: getFallbackModels(provider),
      source: 'fallback',
      fetchedAt: null,
      error: keyError.reason || keyError.message
    };
  }

  if (!resolvedKey) {
    return {
      provider: provider,
      models: getFallbackModels(provider),
      source: 'fallback',
      fetchedAt: null
    };
  }

  const request = buildKeyCheckRequest(provider, resolvedKey);
  if (!request) {
    return {
      provider: provider,
      models: getFallbackModels(provider),
      source: 'fallback',
      fetchedAt: null
    };
  }

  try {
    const response = await fetchJsonNoRedirect(request.url, {
      method: request.method,
      headers: request.headers
    }, LIST_MODELS_TIMEOUT_MS);

    if (response.status === 401 || response.status === 403 || (provider === 'xai' && response.status === 400)) {
      log.warn && log.warn('Live model list rejected key', { provider: provider, status: response.status });
      return {
        provider: provider,
        models: getFallbackModels(provider),
        source: 'fallback',
        fetchedAt: null,
        keyRejected: true
      };
    }

    if (!response.ok) {
      log.warn && log.warn('Live model list returned non-OK', { provider: provider, status: response.status });
      return {
        provider: provider,
        models: getFallbackModels(provider),
        source: 'fallback',
        fetchedAt: null
      };
    }

    const json = await response.json();
    const models = normalizeProviderModels(provider, json);
    if (models.length === 0) {
      return {
        provider: provider,
        models: getFallbackModels(provider),
        source: 'fallback',
        fetchedAt: null
      };
    }

    // Cache only when fetched using the saved key (don't pollute cache with one-off keys)
    if (!apiKey) {
      modelListCache.set(cacheKey, { models: models, fetchedAt: now });
    }
    log.info && log.info('Fetched live model list', { provider: provider, count: models.length });
    return {
      provider: provider,
      models: models,
      source: 'live',
      fetchedAt: new Date(now)
    };
  } catch (error) {
    log.warn && log.warn('Live model list failed', { provider: provider, error: get(error, 'name', 'Error') });
    return {
      provider: provider,
      models: getFallbackModels(provider),
      source: 'fallback',
      fetchedAt: null
    };
  }
}

// ---------------------------------------------------------------------------
// Unified completion runner
// ---------------------------------------------------------------------------

async function postJsonNoRedirect(url, headers, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: headers,
    body: JSON.stringify(body),
    redirect: 'manual'
  });
  if (response.status >= 300 && response.status < 400) {
    throw new Meteor.Error('generation-failed', 'The endpoint answered with a redirect (HTTP ' + response.status + '). Enter the final address of the model server.');
  }
  return response;
}

export async function runLlmCompletionWithMeta({
  userId,
  provider,
  model,
  apiKey,
  endpoint,
  systemPrompt,
  prompt,
  maxTokens = 1000,
  temperature = 0.7
}) {
  if (!apiKey && userId && provider !== 'ollama' && provider !== 'local-ollama') {
    apiKey = await resolveApiKeyForUser(userId, provider, '');
  }
  const systemText = typeof systemPrompt === 'string' && systemPrompt.trim()
    ? systemPrompt.trim()
    : 'You are a helpful clinical documentation assistant.';

  if (provider === 'openai' || provider === 'xai') {
    const cleanKey = assertCleanKey(apiKey);
    const meta = getCloudProviderMeta(provider);
    const base = endpoint
      ? (await requireSafeEndpoint(endpoint)).base
      : meta.defaultEndpoint;
    const url = base.endsWith('/chat/completions') ? base : base + '/chat/completions';

    const body = {
      model: model,
      messages: [
        { role: 'system', content: systemText },
        { role: 'user', content: prompt }
      ]
    };

    if (provider === 'openai' && usesOpenAiCompletionTokens(model)) {
      body.max_completion_tokens = maxTokens;
    } else {
      body.max_tokens = maxTokens;
      body.temperature = temperature;
    }

    const result = await postJsonNoRedirect(url, {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + cleanKey
    }, body);

    const data = await result.json();
    if (!result.ok || data.error) {
      const msg = get(data, 'error.message') || (typeof data.error === 'string' ? data.error : '') || (meta.label + ' API error (HTTP ' + result.status + ')');
      throw new Meteor.Error('generation-failed', msg);
    }
    const finishReason = get(data, 'choices.0.finish_reason', '');
    return {
      text: get(data, 'choices.0.message.content', ''),
      truncated: finishReason === 'length',
      finishReason: finishReason
    };
  }

  if (provider === 'anthropic') {
    const cleanKey = assertCleanKey(apiKey);
    const base = endpoint
      ? (await requireSafeEndpoint(endpoint)).base
      : 'https://api.anthropic.com';
    const url = base.endsWith('/v1/messages') ? base : base + '/v1/messages';

    // NOTE: `temperature` is intentionally omitted: newer Claude models
    // (Opus 4.7/4.8, Fable 5, 5.x) reject it with HTTP 400.
    const result = await postJsonNoRedirect(url, {
      'Content-Type': 'application/json',
      'x-api-key': cleanKey,
      'anthropic-version': '2023-06-01'
    }, {
      model: model,
      system: systemText,
      messages: [{ role: 'user', content: prompt }],
      max_tokens: maxTokens
    });

    const data = await result.json();
    if (!result.ok || data.error) {
      const msg = get(data, 'error.message') || ('Anthropic API error (HTTP ' + result.status + ')');
      throw new Meteor.Error('generation-failed', msg);
    }
    const blocks = Array.isArray(data.content) ? data.content : [];
    const textBlock = blocks.find(function(b) { return b && b.type === 'text'; });
    const stopReason = get(data, 'stop_reason', '');
    return {
      text: get(textBlock, 'text', ''),
      truncated: stopReason === 'max_tokens',
      finishReason: stopReason
    };
  }

  if (provider === 'google') {
    const cleanKey = assertCleanKey(apiKey);
    const base = endpoint
      ? (await requireSafeEndpoint(endpoint)).base
      : 'https://generativelanguage.googleapis.com';
    const safeModel = encodeURIComponent(String(model || '').replace(/^models\//, ''));
    const url = base + '/v1beta/models/' + safeModel + ':generateContent';

    const result = await postJsonNoRedirect(url, {
      'Content-Type': 'application/json',
      'x-goog-api-key': cleanKey
    }, {
      systemInstruction: {
        parts: [{ text: systemText }]
      },
      contents: [
        { role: 'user', parts: [{ text: prompt }] }
      ],
      generationConfig: {
        maxOutputTokens: maxTokens
      }
    });

    const data = await result.json();
    if (!result.ok || data.error) {
      const msg = get(data, 'error.message') || ('Google Gemini API error (HTTP ' + result.status + ')');
      throw new Meteor.Error('generation-failed', msg);
    }
    const parts = get(data, 'candidates.0.content.parts', []);
    const finishReason = get(data, 'candidates.0.finishReason', '');
    return {
      text: parts.map(function(part) { return get(part, 'text', ''); }).join(''),
      truncated: finishReason === 'MAX_TOKENS',
      finishReason: finishReason
    };
  }

  if (provider === 'ollama' || provider === 'local-ollama') {
    const checked = await requireSafeEndpoint(endpoint || 'http://localhost:11434');
    const result = await postJsonNoRedirect(checked.base + '/api/generate', {
      'Content-Type': 'application/json'
    }, {
      model: model,
      system: systemText,
      prompt: prompt,
      stream: false
    });
    const data = await result.json();
    if (!result.ok || data.error) {
      throw new Meteor.Error('generation-failed', typeof data.error === 'string' ? data.error : ('Ollama API error (HTTP ' + result.status + ')'));
    }
    const doneReason = get(data, 'done_reason', '');
    return {
      text: get(data, 'response', ''),
      truncated: doneReason === 'length',
      finishReason: doneReason
    };
  }

  if (provider === 'azure' || provider === 'azure-openai') {
    const cleanKey = assertCleanKey(apiKey);
    const checked = await requireSafeEndpoint(endpoint);
    const url = checked.base + '/openai/deployments/' + encodeURIComponent(model) + '/chat/completions?api-version=2023-05-15';
    const result = await postJsonNoRedirect(url, {
      'Content-Type': 'application/json',
      'api-key': cleanKey
    }, {
      messages: [
        { role: 'system', content: systemText },
        { role: 'user', content: prompt }
      ],
      temperature: temperature,
      max_tokens: maxTokens
    });
    const data = await result.json();
    if (!result.ok || data.error) {
      throw new Meteor.Error('generation-failed', get(data, 'error.message') || ('Azure OpenAI API error (HTTP ' + result.status + ')'));
    }
    const finishReason = get(data, 'choices.0.finish_reason', '');
    return {
      text: get(data, 'choices.0.message.content', ''),
      truncated: finishReason === 'length',
      finishReason: finishReason
    };
  }

  throw new Meteor.Error('invalid-params', 'Unsupported LLM provider: ' + provider);
}

export async function runLlmCompletion(options) {
  const result = await runLlmCompletionWithMeta(options);
  return result.text;
}

export function clearModelCacheForUser(userId) {
  if (!userId) { return; }
  const prefix = userId + ':';
  for (const key of modelListCache.keys()) {
    if (key.startsWith(prefix)) {
      modelListCache.delete(key);
    }
  }
}
