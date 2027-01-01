// npmPackages/byollmk/lib/modelCatalog.js
//
// Pure provider metadata, fallback model lists, and live `/v1/models` response
// normalization for Anthropic, OpenAI, Google Gemini, xAI, Ollama, and WebLLM.
// Zero imports — bare-checkout `node --test` safe.

export const CLOUD_PROVIDERS = [
  {
    id: 'anthropic',
    label: 'Anthropic',
    product: 'Claude',
    defaultOrigin: 'https://api.anthropic.com',
    defaultEndpoint: 'https://api.anthropic.com',
    placeholder: 'sk-ant-...'
  },
  {
    id: 'openai',
    label: 'OpenAI',
    product: 'ChatGPT',
    defaultOrigin: 'https://api.openai.com',
    defaultEndpoint: 'https://api.openai.com/v1',
    placeholder: 'sk-...'
  },
  {
    id: 'google',
    label: 'Google',
    product: 'Gemini',
    defaultOrigin: 'https://generativelanguage.googleapis.com',
    defaultEndpoint: 'https://generativelanguage.googleapis.com',
    placeholder: 'AIza...'
  },
  {
    id: 'xai',
    label: 'xAI',
    product: 'Grok',
    defaultOrigin: 'https://api.x.ai',
    defaultEndpoint: 'https://api.x.ai/v1',
    placeholder: 'xai-...'
  }
];

export const CLOUD_PROVIDER_IDS = CLOUD_PROVIDERS.map(function(p) { return p.id; });

// Curated fallbacks used when no key is saved yet, the user is offline, or the
// provider's live model-list request cannot be reached.
export const FALLBACK_MODELS = {
  anthropic: [
    { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', featured: true },
    { id: 'claude-opus-4-8', label: 'Claude Opus 4.8', featured: true },
    { id: 'claude-opus-4-7', label: 'Claude Opus 4.7', featured: true },
    { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5', featured: true },
    { id: 'claude-fable-5', label: 'Claude Fable 5', featured: false }
  ],
  openai: [
    { id: 'gpt-5', label: 'GPT-5', featured: true },
    { id: 'gpt-4.1', label: 'GPT-4.1', featured: true },
    { id: 'gpt-4o', label: 'GPT-4o', featured: true },
    { id: 'gpt-4o-mini', label: 'GPT-4o mini', featured: true }
  ],
  google: [
    { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', featured: true },
    { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', featured: true },
    { id: 'gemini-2.0-flash', label: 'Gemini 2.0 Flash', featured: true }
  ],
  xai: [
    { id: 'grok-4', label: 'Grok 4', featured: true },
    { id: 'grok-3', label: 'Grok 3', featured: true },
    { id: 'grok-3-mini', label: 'Grok 3 Mini', featured: true }
  ],
  ollama: [
    { id: 'llama3.2', label: 'Llama 3.2', featured: true },
    { id: 'mistral', label: 'Mistral 7B', featured: true },
    { id: 'phi3', label: 'Phi 3', featured: true },
    { id: 'medllama2', label: 'MedLlama 2', featured: true }
  ],
  webllm: [
    {
      id: 'Mistral-7B-Instruct-v0.3-q4f32_1-MLC',
      label: 'Mistral 7B Instruct',
      size: '4.1 GB',
      recommended: true,
      featured: true
    },
    {
      id: 'Llama-3.2-3B-Instruct-q4f32_1-MLC',
      label: 'Llama 3.2 3B',
      size: '1.8 GB',
      featured: true
    },
    {
      id: 'Llama-3.2-1B-Instruct-q4f32_1-MLC',
      label: 'Llama 3.2 1B',
      size: '650 MB',
      note: 'Fast & lightweight; may be too small for complex summaries',
      featured: true
    },
    {
      id: 'Phi-3.5-mini-instruct-q4f32_1-MLC',
      label: 'Phi 3.5 Mini',
      size: '2.2 GB',
      featured: true
    },
    {
      id: 'gemma-2-2b-it-q4f32_1-MLC',
      label: 'Gemma 2 2B',
      size: '1.3 GB',
      featured: true
    }
  ]
};

const FEATURED_LIMIT = 4;

// Non-chat OpenAI model ids (embeddings, audio, image, moderation, legacy).
const OPENAI_CHAT_PREFIX = /^(gpt-|o1|o3|o4|chatgpt-)/i;
const OPENAI_EXCLUDED = /(embedding|whisper|tts|dall-e|image|audio|realtime|transcribe|moderation|sora|search-preview|instruct|babbage|davinci|curie|ada|codex)/i;

// Non-text Google Gemini ids.
const GOOGLE_EXCLUDED = /(embedding|imagen|veo|tts|audio|live|aqa|robotics|computer-use|deep-research)/i;

// Non-text xAI ids.
const XAI_EXCLUDED = /(image|imagine|video|embed|tts|audio)/i;

// Trailing date snapshot patterns: -2025-04-14, -20250514, -0613, -0125
const DATED_SNAPSHOT_RE = /-(20\d{2}-\d{2}-\d{2}|20\d{6}|\d{4})$/;

export function isCloudProvider(provider) {
  return typeof provider === 'string' && CLOUD_PROVIDER_IDS.indexOf(provider) !== -1;
}

export function getCloudProviderMeta(provider) {
  return CLOUD_PROVIDERS.find(function(p) { return p.id === provider; }) || null;
}

// Best-effort provider inference for legacy callers that only pass a model id.
export function inferCloudProviderFromModel(modelId) {
  const id = String(modelId || '').trim().toLowerCase();
  if (!id) { return 'anthropic'; }
  if (id.indexOf('claude') !== -1) { return 'anthropic'; }
  if (id.indexOf('gemini') !== -1) { return 'google'; }
  if (id.indexOf('grok') !== -1) { return 'xai'; }
  if (/^(gpt-|o1|o3|o4|chatgpt-)/.test(id)) { return 'openai'; }
  return 'anthropic';
}

// Default outbound destination URL for a provider + optional custom endpoint.
// Returns null for WebLLM (stays in browser).
export function destinationUrlForSelection({ mode, apiProvider, model, endpoint } = {}) {
  if (mode === 'webllm') {
    return null;
  }
  const trimmedEndpoint = typeof endpoint === 'string' ? endpoint.trim() : '';
  if (mode === 'local-ollama') {
    return trimmedEndpoint || 'http://localhost:11434';
  }
  if (trimmedEndpoint) {
    return trimmedEndpoint;
  }
  const resolvedProvider = isCloudProvider(apiProvider) ? apiProvider : inferCloudProviderFromModel(model);
  const meta = getCloudProviderMeta(resolvedProvider);
  return meta ? meta.defaultOrigin : 'https://api.anthropic.com';
}

// Whether an OpenAI model uses the newer reasoning/GPT-5 parameter contract
// (`max_completion_tokens`, default temperature only).
export function usesOpenAiCompletionTokens(modelId) {
  const id = String(modelId || '').trim().toLowerCase();
  return /^(o1|o3|o4|gpt-5)/.test(id);
}

export function formatBytes(bytes) {
  const num = Number(bytes);
  if (!Number.isFinite(num) || num <= 0) { return ''; }
  if (num >= 1024 * 1024 * 1024) {
    return (num / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
  }
  if (num >= 1024 * 1024) {
    return Math.round(num / (1024 * 1024)) + ' MB';
  }
  return Math.round(num / 1024) + ' KB';
}

function formatModelLabel(id) {
  const raw = String(id || '').trim();
  if (!raw) { return ''; }
  return raw
    .replace(/^gpt-/i, 'GPT-')
    .replace(/^chatgpt-/i, 'ChatGPT ')
    .replace(/^claude-/i, 'Claude ')
    .replace(/^gemini-/i, 'Gemini ')
    .replace(/^grok-/i, 'Grok ')
    .replace(/-/g, ' ')
    .replace(/\b(pro|flash|mini|nano|opus|sonnet|haiku|fable|turbo|lite|preview|latest)\b/gi, function(word) {
      return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    });
}

function parseTimestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Unix seconds vs milliseconds
    return value > 1e12 ? value : value * 1000;
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

// Extract a comparable version tuple from a model id (e.g. gemini-2.5-pro -> [2, 5])
// so providers without timestamps (Google Gemini) still sort newest first.
function versionScore(id) {
  const match = String(id || '').match(/(\d+)(?:\.(\d+))?/);
  if (!match) { return 0; }
  const major = parseInt(match[1], 10) || 0;
  const minor = match[2] ? (parseInt(match[2], 10) || 0) : 0;
  return major * 100 + minor;
}

function isDatedSnapshot(id) {
  return DATED_SNAPSHOT_RE.test(String(id || ''));
}

function markFeatured(models) {
  const list = models.slice();
  let featuredCount = 0;
  for (let i = 0; i < list.length; i++) {
    const shouldFeature = !list[i].isSnapshot && featuredCount < FEATURED_LIMIT;
    if (shouldFeature) { featuredCount++; }
    list[i] = Object.assign({}, list[i], { featured: shouldFeature });
  }
  // If every returned model was a dated snapshot (e.g. older Anthropic accounts),
  // feature the newest entries anyway so the chip row is never empty.
  if (featuredCount === 0) {
    for (let i = 0; i < Math.min(FEATURED_LIMIT, list.length); i++) {
      list[i] = Object.assign({}, list[i], { featured: true });
    }
  }
  return list;
}

function dedupeById(models) {
  const seen = new Set();
  const out = [];
  for (let i = 0; i < models.length; i++) {
    const item = models[i];
    if (!item || !item.id || seen.has(item.id)) { continue; }
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

// Normalize a provider's raw model-list JSON payload into a clean, chat-ready,
// newest-first array of `{ id, label, createdAt, isSnapshot, featured, size? }`.
export function normalizeProviderModels(provider, payload) {
  if (!payload || typeof payload !== 'object') {
    return [];
  }

  if (provider === 'anthropic') {
    const raw = Array.isArray(payload.data) ? payload.data : [];
    const mapped = raw
      .filter(function(item) { return item && typeof item.id === 'string' && item.id.trim().length > 0; })
      .map(function(item) {
        const id = item.id.trim();
        const label = (typeof item.display_name === 'string' && item.display_name.trim())
          ? item.display_name.trim()
          : formatModelLabel(id);
        return {
          id: id,
          label: label,
          createdAt: parseTimestamp(item.created_at),
          isSnapshot: isDatedSnapshot(id)
        };
      });
    // Sort newest first; prefer canonical aliases over dated snapshots at equal date.
    mapped.sort(function(a, b) {
      if (b.createdAt !== a.createdAt) { return b.createdAt - a.createdAt; }
      if (a.isSnapshot !== b.isSnapshot) { return a.isSnapshot ? 1 : -1; }
      return a.id.localeCompare(b.id);
    });
    return markFeatured(dedupeById(mapped));
  }

  if (provider === 'openai') {
    const raw = Array.isArray(payload.data) ? payload.data : [];
    const mapped = raw
      .filter(function(item) {
        const id = item && typeof item.id === 'string' ? item.id.trim() : '';
        return id.length > 0 && OPENAI_CHAT_PREFIX.test(id) && !OPENAI_EXCLUDED.test(id);
      })
      .map(function(item) {
        const id = item.id.trim();
        return {
          id: id,
          label: formatModelLabel(id),
          createdAt: parseTimestamp(item.created),
          isSnapshot: isDatedSnapshot(id)
        };
      });
    // Canonical aliases first (newest first), then dated snapshots (newest first).
    mapped.sort(function(a, b) {
      if (a.isSnapshot !== b.isSnapshot) { return a.isSnapshot ? 1 : -1; }
      if (b.createdAt !== a.createdAt) { return b.createdAt - a.createdAt; }
      return b.id.localeCompare(a.id);
    });
    return markFeatured(dedupeById(mapped));
  }

  if (provider === 'google') {
    const raw = Array.isArray(payload.models) ? payload.models : [];
    const mapped = raw
      .filter(function(item) {
        if (!item || typeof item.name !== 'string') { return false; }
        const id = item.name.replace(/^models\//, '').trim();
        if (!/^gemini-/i.test(id) || GOOGLE_EXCLUDED.test(id)) { return false; }
        const methods = Array.isArray(item.supportedGenerationMethods) ? item.supportedGenerationMethods : [];
        return methods.length === 0 || methods.indexOf('generateContent') !== -1;
      })
      .map(function(item) {
        const id = item.name.replace(/^models\//, '').trim();
        const label = (typeof item.displayName === 'string' && item.displayName.trim())
          ? item.displayName.trim()
          : formatModelLabel(id);
        const isExperimental = /(exp|preview|-\d{3}$)/i.test(id);
        return {
          id: id,
          label: label,
          createdAt: 0,
          isSnapshot: isExperimental || isDatedSnapshot(id)
        };
      });
    // Highest version first; stable before preview/experimental at same version.
    mapped.sort(function(a, b) {
      const scoreDiff = versionScore(b.id) - versionScore(a.id);
      if (scoreDiff !== 0) { return scoreDiff; }
      if (a.isSnapshot !== b.isSnapshot) { return a.isSnapshot ? 1 : -1; }
      return a.id.localeCompare(b.id);
    });
    return markFeatured(dedupeById(mapped));
  }

  if (provider === 'xai') {
    const raw = Array.isArray(payload.data) ? payload.data : [];
    const mapped = raw
      .filter(function(item) {
        const id = item && typeof item.id === 'string' ? item.id.trim() : '';
        return id.length > 0 && !XAI_EXCLUDED.test(id);
      })
      .map(function(item) {
        const id = item.id.trim();
        return {
          id: id,
          label: formatModelLabel(id),
          createdAt: parseTimestamp(item.created),
          isSnapshot: isDatedSnapshot(id)
        };
      });
    mapped.sort(function(a, b) {
      if (a.isSnapshot !== b.isSnapshot) { return a.isSnapshot ? 1 : -1; }
      if (b.createdAt !== a.createdAt) { return b.createdAt - a.createdAt; }
      return b.id.localeCompare(a.id);
    });
    return markFeatured(dedupeById(mapped));
  }

  if (provider === 'ollama') {
    const raw = Array.isArray(payload.models) ? payload.models : [];
    const mapped = raw
      .filter(function(item) { return item && typeof item.name === 'string' && item.name.trim().length > 0; })
      .map(function(item) {
        const id = item.name.trim();
        return {
          id: id,
          label: id,
          size: formatBytes(item.size),
          createdAt: parseTimestamp(item.modified_at),
          isSnapshot: false,
          featured: true
        };
      });
    mapped.sort(function(a, b) { return b.createdAt - a.createdAt; });
    return dedupeById(mapped);
  }

  return [];
}

export function getFallbackModels(provider) {
  const list = FALLBACK_MODELS[provider];
  return Array.isArray(list) ? list.map(function(m) { return Object.assign({}, m); }) : [];
}

export default {
  CLOUD_PROVIDERS,
  CLOUD_PROVIDER_IDS,
  FALLBACK_MODELS,
  isCloudProvider,
  getCloudProviderMeta,
  inferCloudProviderFromModel,
  destinationUrlForSelection,
  usesOpenAiCompletionTokens,
  formatBytes,
  normalizeProviderModels,
  getFallbackModels
};
