// npmPackages/byollmk/client/webllmRunner.js
//
// Browser-side WebLLM cache inspector and completion runner.
// Lazy-loads @mlc-ai/web-llm via a module <script> import from esm.run so
// Rspack never bundles WebGPU/MLC artifacts into the main app.

import { FALLBACK_MODELS } from '../lib/modelCatalog.js';

const WEBLLM_MODELS = FALLBACK_MODELS.webllm || [];

// Inspect the browser Cache API for already-downloaded WebLLM model weights.
export async function detectCachedWebLlmModels() {
  if (typeof caches === 'undefined') {
    return [];
  }
  try {
    const cacheNames = await caches.keys();
    const cached = [];

    for (const cacheName of cacheNames) {
      if (!cacheName.includes('webllm') && !cacheName.includes('mlc')) {
        continue;
      }
      try {
        const cache = await caches.open(cacheName);
        const requests = await cache.keys();
        for (const request of requests) {
          const url = request.url || '';
          for (const model of WEBLLM_MODELS) {
            const stem = model.id.replace(/-q4f32_1-MLC$/i, '');
            const underscored = stem.replace(/-/g, '_');
            const shortStem = stem.split('-').slice(0, 3).join('-');
            if (url.includes(stem) || url.includes(underscored) || url.includes(shortStem)) {
              if (cached.indexOf(model.id) === -1) {
                cached.push(model.id);
              }
            }
          }
        }
      } catch (innerError) {
        // Ignore individual cache open errors
      }
    }
    return cached;
  } catch (error) {
    return [];
  }
}

export function isWebLlmModelCached(modelId, cachedModels) {
  if (!modelId || !Array.isArray(cachedModels) || cachedModels.length === 0) {
    return false;
  }
  return cachedModels.some(function(cached) {
    return cached === modelId || modelId.includes(cached) || cached.includes(modelId.split('-')[0]);
  });
}

// Run a chat completion directly in the browser using WebLLM (WebGPU).
export async function runWebLlmCompletion({ model, systemPrompt, prompt, onProgress }) {
  const isIPad = typeof navigator !== 'undefined' && (
    /iPad|iPhone|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
  const isLargeModel = model.includes('Mistral-7B') || model.includes('7B') || model.includes('Phi-3.5');

  if (!window.webllm) {
    if (onProgress) { onProgress('Loading WebLLM runtime…', 10); }
    const script = document.createElement('script');
    script.type = 'module';
    script.innerHTML = 'import * as webllm from "https://esm.run/@mlc-ai/web-llm"; window.webllm = webllm;';
    document.head.appendChild(script);
    await new Promise(function(resolve) { setTimeout(resolve, 2000); });
  }

  if (!window.webllm) {
    throw new Error('WebLLM could not be loaded. Check that your browser supports WebGPU, or switch to Cloud API / Ollama.');
  }

  const initProgressCallback = function(progress) {
    if (!onProgress || !progress || !progress.text) { return; }
    if (progress.text.includes('Loading model')) {
      onProgress('Loading model weights…', 20);
    } else if (progress.text.includes('Loading tokenizer')) {
      onProgress('Loading tokenizer…', 40);
    } else if (progress.text.includes('Compiling')) {
      onProgress('Compiling model for GPU…', 60);
    } else if (progress.text.includes('Initializing')) {
      onProgress('Initializing inference engine…', 80);
    } else {
      onProgress(progress.text, progress.progress ? Math.round(progress.progress * 100) : 50);
    }
  };

  if (onProgress) { onProgress('Initializing WebLLM engine…', 15); }

  let engineConfig;
  if (isIPad && isLargeModel) {
    engineConfig = { initProgressCallback, logLevel: 'INFO', contextWindowSize: 512, maxBatchSize: 1, maxGenLen: 256 };
  } else if (isIPad) {
    engineConfig = { initProgressCallback, logLevel: 'INFO', contextWindowSize: 1024, maxBatchSize: 1 };
  } else {
    engineConfig = { initProgressCallback };
  }

  if (isIPad && window.webllm.engine) {
    try {
      await window.webllm.engine.unload();
      delete window.webllm.engine;
      await new Promise(function(resolve) { setTimeout(resolve, 500); });
    } catch (e) { /* ignore cleanup error */ }
  }

  let engine;
  try {
    engine = await window.webllm.CreateMLCEngine(model, engineConfig);
    window.webllm.engine = engine;
  } catch (engineError) {
    if (engineError && engineError.message && engineError.message.includes('Cache')) {
      if (onProgress) { onProgress('Clearing stale WebLLM cache and retrying…', 30); }
      try {
        const cacheNames = await caches.keys();
        for (const name of cacheNames) {
          if (name.includes('webllm') || name.includes('mlc') || name.includes('wasm')) {
            await caches.delete(name);
          }
        }
      } catch (cacheErr) { /* ignore */ }
      engine = await window.webllm.CreateMLCEngine(model, engineConfig);
      window.webllm.engine = engine;
    } else if (isIPad && isLargeModel) {
      throw new Error('This model is too large for iPad memory. Try Llama 3.2 1B, Llama 3.2 3B, or Cloud API.');
    } else {
      throw engineError;
    }
  }

  if (onProgress) { onProgress('Generating response…', 90); }

  const effectiveSystem = systemPrompt || 'You are a helpful clinical documentation assistant.';
  const maxTokens = isIPad ? (isLargeModel ? 256 : 400) : 1000;

  const reply = await engine.chat.completions.create({
    messages: [
      { role: 'system', content: effectiveSystem },
      { role: 'user', content: prompt }
    ],
    temperature: 0.7,
    max_tokens: maxTokens
  });

  if (onProgress) { onProgress('Finalizing…', 100); }

  if (isIPad && engine.unload) {
    setTimeout(function() {
      try { engine.unload(); } catch (e) { /* ignore */ }
    }, 1000);
  }

  return reply.choices[0].message.content;
}
