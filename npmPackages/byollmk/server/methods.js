// npmPackages/byollmk/server/methods.js
//
// Server RPCs for @node-on-fhir/byollmk:
//   - byollmk.savedKeyStatus : which cloud LLM providers have a saved key on
//                              the caller's profile (masked only, no secrets)
//   - byollmk.listModels     : live model discovery (with 15m server cache +
//                              curated fallback) across Anthropic, OpenAI,
//                              Google, xAI, and local Ollama
//   - byollmk.complete       : unified, patient-access-bound, audited LLM
//                              completion using saved or one-off keys
//
// Exposes Meteor.Byollmk for sibling server packages (IPS, pdf-parser, etc.).

import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';

import {
  CLOUD_PROVIDER_IDS,
  getCloudProviderMeta,
  destinationUrlForSelection
} from '../lib/modelCatalog.js';
import {
  listModelsForProvider,
  resolveApiKeyForUser,
  runLlmCompletion,
  runLlmCompletionWithMeta,
  requireSafeEndpoint,
  clearModelCacheForUser
} from './llmRunner.js';

const log = (Meteor.Logger ? Meteor.Logger.for('byollmk') : console);

// Guard against duplicate registration when loaded both directly via
// workflows/server-loader.js and imported by a consumer package like IPS.
if (!globalThis.__byollmkMethodsRegistered) {
  globalThis.__byollmkMethodsRegistered = true;

  function maskValue(value) {
    const str = String(value || '');
    if (!str) { return ''; }
    if (str.length <= 8) { return '••••'; }
    return str.slice(0, 5) + '••••' + str.slice(-4);
  }

  function barePatientId(value) {
    return typeof value === 'string' ? value.replace(/^urn:uuid:/, '').replace(/^Patient\//, '') : value;
  }

  function requireMethodAccess() {
    const access = Meteor.MethodAccess;
    if (!access) {
      throw new Meteor.Error('not-authorized', 'Access control is not available on this server.');
    }
    return access;
  }

  Meteor.ServerMethods.define('byollmk.savedKeyStatus', {
    description: 'Report which cloud LLM providers have a saved key on the caller\'s profile (masked values only).',
    allow: 'authenticated',
    requireAuth: true,
    schemaObject: { type: 'object', properties: {} }
  }, async function(params, context) {
    const user = await Meteor.users.findOneAsync({ _id: context.userId }, { fields: { apiKeys: 1 } });
    const keys = get(user, 'apiKeys', []);
    const status = {};
    CLOUD_PROVIDER_IDS.forEach(function(providerId) {
      const entry = keys.find(function(k) { return k && k.provider === providerId && k.value; });
      status[providerId] = entry
        ? { saved: true, keyId: entry._id, maskedValue: maskValue(entry.value) }
        : { saved: false, keyId: null, maskedValue: '' };
    });
    return status;
  });

  Meteor.ServerMethods.define('byollmk.listModels', {
    description: 'Fetch the live chat/text model list for a provider (Anthropic, OpenAI, Google, xAI, or local Ollama), with server-side caching and curated fallback.',
    allow: 'authenticated',
    requireAuth: true,
    sensitive: true,
    schemaObject: {
      type: 'object',
      properties: {
        provider: { type: 'string', enum: ['anthropic', 'openai', 'google', 'xai', 'ollama', 'local-ollama'] },
        apiKey: { type: 'string' },
        endpoint: { type: 'string' },
        forceRefresh: { type: 'boolean' }
      },
      required: ['provider']
    }
  }, async function(params, context) {
    const provider = get(params, 'provider');
    const apiKey = get(params, 'apiKey', '');
    const endpoint = get(params, 'endpoint', '');
    const forceRefresh = get(params, 'forceRefresh', false) === true;

    return await listModelsForProvider({
      userId: context.userId,
      provider: provider,
      apiKey: apiKey,
      endpoint: endpoint,
      forceRefresh: forceRefresh
    });
  });

  Meteor.ServerMethods.define('byollmk.complete', {
    description: 'Run a prompt against a cloud (BYOK), Ollama, or Azure LLM endpoint. Reads the caller\'s saved profile key server-side when no one-off key is supplied.',
    phi: true,
    allow: 'authenticated',
    requireAuth: true,
    sensitive: true,
    schemaObject: {
      type: 'object',
      properties: {
        provider: { type: 'string', enum: ['anthropic', 'openai', 'google', 'xai', 'ollama', 'local-ollama', 'azure', 'azure-openai'] },
        model: { type: 'string' },
        prompt: { type: 'string' },
        systemPrompt: { type: 'string' },
        patientId: { type: 'string' },
        apiKey: { type: 'string' },
        endpoint: { type: 'string' },
        maxTokens: { type: 'number' },
        temperature: { type: 'number' },
        purpose: { type: 'string' }
      },
      required: ['provider', 'model', 'prompt', 'patientId']
    }
  }, async function(params, context) {
    const access = requireMethodAccess();
    const patientId = barePatientId(get(params, 'patientId'));
    await access.requirePatientAccess(context, patientId);

    const provider = get(params, 'provider');
    const model = get(params, 'model');
    const endpoint = get(params, 'endpoint', '');
    const explicitKey = get(params, 'apiKey', '');
    const needsKey = provider !== 'ollama' && provider !== 'local-ollama';

    let resolvedKey = '';
    if (needsKey) {
      resolvedKey = await resolveApiKeyForUser(context.userId, provider, explicitKey);
      if (!resolvedKey) {
        const meta = getCloudProviderMeta(provider);
        throw new Meteor.Error('missing-api-key',
          'No ' + (meta ? meta.label : provider) + ' API key found. Save one in My Profile or enter a key to continue.');
      }
    }

    const mode = (provider === 'ollama' || provider === 'local-ollama') ? 'local-ollama' : 'byollmk';
    const rawDest = destinationUrlForSelection({ mode: mode, apiProvider: provider, model: model, endpoint: endpoint });
    const checkedDest = await requireSafeEndpoint(rawDest);

    log.info && log.info('Running BYOLLMK completion', {
      provider: provider,
      model: model,
      destination: checkedDest.origin,
      usedSavedKey: needsKey && !explicitKey
    });

    await access.audit(context, {
      method: 'byollmk.complete',
      action: 'execute',
      patientId: patientId,
      resourceType: 'Composition',
      destination: checkedDest.origin,
      description: 'Clinical prompt sent to an external language model (' + provider + ', ' + (needsKey && !explicitKey ? 'saved profile key' : 'caller-supplied key') + ')'
    });

    return await runLlmCompletion({
      provider: provider,
      model: model,
      apiKey: resolvedKey,
      endpoint: endpoint,
      systemPrompt: get(params, 'systemPrompt'),
      prompt: get(params, 'prompt'),
      maxTokens: get(params, 'maxTokens', 1000),
      temperature: get(params, 'temperature', 0.7)
    });
  });
}

if (Meteor.isServer) {
  Meteor.Byollmk = {
    complete: runLlmCompletion,
    completeWithMeta: runLlmCompletionWithMeta,
    listModels: listModelsForProvider,
    resolveApiKeyForUser: resolveApiKeyForUser,
    requireSafeEndpoint: requireSafeEndpoint,
    clearModelCacheForUser: clearModelCacheForUser
  };
}
