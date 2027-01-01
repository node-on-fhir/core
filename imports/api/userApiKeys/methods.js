// imports/api/userApiKeys/methods.js
//
// Per-user saved API keys (LLM providers + arbitrary third-party services).
// Stored on the user document under the top-level `apiKeys` field:
//   apiKeys: [{ _id, provider, label, value, createdAt, updatedAt }]
//
// SECURITY: `apiKeys` is intentionally NOT in the accounts.currentUser
// publication field list (imports/accounts/server/startup.js) — values never
// reach the client via subscription. `list` returns masked values only; the
// full value is handed out solely through `reveal`/`getForProvider`, both
// owner-scoped. Values are stored plaintext in Mongo (same posture as
// settings-file keys); at-rest encryption is a possible follow-up.
//
// `check` asks the key's service whether it still accepts the key (one free,
// read-only request per imports/lib/apiKeyChecks.js). It runs only when asked,
// reports a state and nothing else, and stores nothing.
//
// Other server code reaches this store through Meteor.UserApiKeys (set at the
// bottom of this file). Workflow packages load before imports/api, so they
// must read Meteor.UserApiKeys when they are called, not when they load.

import { Meteor } from 'meteor/meteor';
import { Random } from 'meteor/random';
import { fetch } from 'meteor/fetch';
import { get } from 'lodash';

import { CHECK_STATES, isCheckableProvider, buildKeyCheckRequest, stateForOutcome } from '/imports/lib/apiKeyChecks.js';

const log = (Meteor.Logger ? Meteor.Logger.for('userApiKeys') : console);

// Known providers get one slot each (upsert by provider); everything else
// is a 'custom' line item (label + value, any number of them).
// The ids match KNOWN_PROVIDERS in imports/ui/profile/cards/ApiKeysCard.jsx: a
// provider the card offers but this list lacks is saved as a nameless custom
// entry and duplicated on every save.
export const KNOWN_API_PROVIDERS = {
  anthropic: 'Anthropic (Claude)',
  openai: 'OpenAI (ChatGPT)',
  google: 'Google (Gemini)',
  xai: 'xAI (Grok)',
  googleMaps: 'Google Maps Platform',
  umls: 'NLM UMLS / VSAC'
};

function maskValue(value) {
  const str = String(value || '');
  if (str.length <= 8) { return '••••'; }
  return str.slice(0, 5) + '••••' + str.slice(-4);
}

// Same header-safety rule the pdf-parser enforces: single line, printable
// ASCII — anything else was a bad paste, not a key.
function assertKeyValue(value) {
  const cleaned = String(value || '').trim();
  if (!cleaned) {
    throw new Meteor.Error('invalid-key', 'API key value is empty');
  }
  if (cleaned.length > 4096 || !/^[\x21-\x7E]+$/.test(cleaned)) {
    throw new Meteor.Error('invalid-key',
      'API keys are a single line of printable characters with no spaces — check what was pasted');
  }
  return cleaned;
}

async function getUserApiKeys(userId) {
  const user = await Meteor.users.findOneAsync({ _id: userId }, { fields: { apiKeys: 1 } });
  return get(user, 'apiKeys', []);
}

// Server-side read of one provider's saved key for another server module
// (e.g. image generation). Never return this to a client.
export async function getApiKeyForProvider(userId, provider) {
  if (!userId || !provider) { return ''; }
  const keys = await getUserApiKeys(userId);
  const entry = keys.find(function(candidate) { return candidate.provider === provider; });
  return String(get(entry, 'value', ''));
}

Meteor.ServerMethods.define('userApiKeys.list', {
  allow: 'authenticated',
  description: 'List the current user\'s saved API keys with masked values.',
  requireAuth: true,
  schemaObject: { type: 'object', properties: {} }
}, async function(params, context) {
  const keys = await getUserApiKeys(context.userId);
  return keys.map(function(entry) {
    return {
      keyId: entry._id,
      provider: entry.provider,
      label: entry.label,
      maskedValue: maskValue(entry.value),
      updatedAt: entry.updatedAt
    };
  });
});

Meteor.ServerMethods.define('userApiKeys.save', {
  allow: 'authenticated',
  description: 'Save (upsert) an API key on the current user\'s profile. Known providers keep one slot each; custom entries upsert by keyId.',
  requireAuth: true,
  // The params carry the key itself: keep them out of the rpc debug log.
  sensitive: true,
  schemaObject: {
    type: 'object',
    properties: {
      provider: { type: 'string' },
      label: { type: 'string' },
      value: { type: 'string' },
      keyId: { type: 'string' }
    },
    required: ['provider', 'value']
  }
}, async function(params, context) {
  const provider = get(params, 'provider', 'custom');
  const value = assertKeyValue(get(params, 'value'));
  const isKnown = Boolean(KNOWN_API_PROVIDERS[provider]);
  const label = String(get(params, 'label') || KNOWN_API_PROVIDERS[provider] || 'API key').trim().slice(0, 120);
  const now = new Date();

  const keys = await getUserApiKeys(context.userId);
  const requestedKeyId = get(params, 'keyId');
  const existing = keys.find(function(entry) {
    if (requestedKeyId) { return entry._id === requestedKeyId; }
    return isKnown && entry.provider === provider;
  });

  let keyId;
  if (existing) {
    keyId = existing._id;
    await Meteor.users.updateAsync(
      { _id: context.userId, 'apiKeys._id': keyId },
      { $set: { 'apiKeys.$.value': value, 'apiKeys.$.label': label, 'apiKeys.$.provider': provider, 'apiKeys.$.updatedAt': now } }
    );
  } else {
    keyId = Random.id();
    await Meteor.users.updateAsync(
      { _id: context.userId },
      { $push: { apiKeys: { _id: keyId, provider: provider, label: label, value: value, createdAt: now, updatedAt: now } } }
    );
  }

  log.info && log.info('API key saved', { userId: context.userId, provider: provider, keyId: keyId, updated: Boolean(existing) });
  return { keyId: keyId, updated: Boolean(existing) };
});

Meteor.ServerMethods.define('userApiKeys.remove', {
  allow: 'authenticated',
  description: 'Remove a saved API key from the current user\'s profile.',
  requireAuth: true,
  schemaObject: {
    type: 'object',
    properties: { keyId: { type: 'string' } },
    required: ['keyId']
  }
}, async function(params, context) {
  const keyId = get(params, 'keyId');
  const removed = await Meteor.users.updateAsync(
    { _id: context.userId },
    { $pull: { apiKeys: { _id: keyId } } }
  );
  log.info && log.info('API key removed', { userId: context.userId, keyId: keyId });
  return { removed: removed > 0 };
});

Meteor.ServerMethods.define('userApiKeys.reveal', {
  allow: 'authenticated',
  description: 'Return the full value of one of the current user\'s saved API keys.',
  requireAuth: true,
  schemaObject: {
    type: 'object',
    properties: { keyId: { type: 'string' } },
    required: ['keyId']
  }
}, async function(params, context) {
  const keyId = get(params, 'keyId');
  const keys = await getUserApiKeys(context.userId);
  const entry = keys.find(function(candidate) { return candidate._id === keyId; });
  if (!entry) {
    throw new Meteor.Error('not-found', 'No saved API key with that id');
  }
  return { keyId: entry._id, provider: entry.provider, label: entry.label, value: entry.value };
});

Meteor.ServerMethods.define('userApiKeys.getForProvider', {
  allow: 'authenticated',
  description: 'Return the current user\'s saved key for a known provider (e.g. anthropic, openai, xai), or null.',
  requireAuth: true,
  schemaObject: {
    type: 'object',
    properties: { provider: { type: 'string' } },
    required: ['provider']
  }
}, async function(params, context) {
  const provider = get(params, 'provider');
  const keys = await getUserApiKeys(context.userId);
  const entry = keys.find(function(candidate) { return candidate.provider === provider; });
  if (!entry) { return null; }
  return { keyId: entry._id, provider: entry.provider, label: entry.label, value: entry.value };
});

// ---------------------------------------------------------------------------
// Checking a saved key against its service
// ---------------------------------------------------------------------------

const CHECK_TIMEOUT_MS = 8 * 1000;
const CHECK_COOLDOWN_MS = 10 * 1000;

// Checkers contributed by other packages, by provider id. A registered
// checker replaces the built-in check for that provider.
const registeredCheckers = {};

// When each account last checked each provider (or custom key), in memory
// only: '<userId>:<provider or keyId>' -> time in ms.
const lastCheckedAt = new Map();

// Register a check for a provider the built-in list does not cover, or
// replace a built-in one. fn({ provider, key }) resolves to one of
// CHECK_STATES; anything else, or a throw, is reported as 'unreachable'.
export function registerKeyChecker(provider, fn) {
  if (typeof provider !== 'string' || !provider || typeof fn !== 'function') {
    throw new Error('registerKeyChecker(provider, fn) needs a provider id and a function');
  }
  registeredCheckers[provider] = fn;
  log.info && log.info('API key checker registered', { provider: provider });
}

// One request to the provider; resolves to a state. Never throws, and never
// reads the response body.
async function runBuiltInCheck(provider, key) {
  const request = buildKeyCheckRequest(provider, key);
  if (!request) {
    return 'unsupported';
  }
  const controller = new AbortController();
  const timer = setTimeout(function() { controller.abort(); }, CHECK_TIMEOUT_MS);
  try {
    const response = await fetch(request.url, {
      method: request.method,
      headers: request.headers,
      // A redirect is not an answer about the key, and following one could
      // carry the key to another host.
      redirect: 'manual',
      signal: controller.signal
    });
    return stateForOutcome(provider, { status: response.status });
  } catch (error) {
    // Timeout or network failure: no answer. The message may name a host but
    // never the key, which only travels in headers.
    log.warn && log.warn('API key check got no answer', { provider: provider, error: get(error, 'name', 'Error') });
    return stateForOutcome(provider, { error: error });
  } finally {
    clearTimeout(timer);
  }
}

async function runCheck(provider, key) {
  const custom = registeredCheckers[provider];
  if (!custom) {
    return runBuiltInCheck(provider, key);
  }
  try {
    const state = await custom({ provider: provider, key: key });
    if (CHECK_STATES.indexOf(state) === -1) {
      log.warn && log.warn('API key checker returned an unknown state', { provider: provider });
      return 'unreachable';
    }
    return state;
  } catch (error) {
    log.warn && log.warn('API key checker threw', { provider: provider, error: get(error, 'name', 'Error') });
    return 'unreachable';
  }
}

Meteor.ServerMethods.define('userApiKeys.check', {
  allow: 'authenticated',
  description: 'Ask the service behind one of the current user\'s saved API keys whether it still accepts the key. Returns a state only.',
  requireAuth: true,
  schemaObject: {
    type: 'object',
    properties: {
      keyId: { type: 'string' },
      provider: { type: 'string' }
    }
  }
}, async function(params, context) {
  const keyId = get(params, 'keyId');
  const requestedProvider = get(params, 'provider');
  if (!keyId && !requestedProvider) {
    throw new Meteor.Error('invalid-params', 'Name the key to check, by keyId or provider');
  }

  // Only ever one of the caller's own keys.
  const keys = await getUserApiKeys(context.userId);
  const entry = keys.find(function(candidate) {
    return keyId ? candidate._id === keyId : candidate.provider === requestedProvider;
  });
  if (!entry) {
    throw new Meteor.Error('not-found', 'No saved API key with that id');
  }

  const provider = entry.provider;
  const checkedAt = new Date();
  const checkable = Boolean(registeredCheckers[provider]) || isCheckableProvider(provider);
  if (!checkable) {
    log.debug && log.debug('API key check: no check for this provider', { userId: context.userId, provider: provider });
    return { keyId: entry._id, provider: provider, state: 'unsupported', checkedAt: checkedAt };
  }

  // One check per account and provider every few seconds, so the button
  // cannot be used to hammer a service. Custom rows count one by one.
  const cooldownKey = context.userId + ':' + (provider === 'custom' ? entry._id : provider);
  const previous = lastCheckedAt.get(cooldownKey) || 0;
  const waitMs = previous + CHECK_COOLDOWN_MS - checkedAt.getTime();
  if (waitMs > 0) {
    throw new Meteor.Error('too-soon',
      'This key was checked a moment ago. Try again in ' + Math.ceil(waitMs / 1000) + ' seconds.');
  }
  lastCheckedAt.set(cooldownKey, checkedAt.getTime());

  const state = await runCheck(provider, String(get(entry, 'value', '')));
  log.info && log.info('API key checked', { userId: context.userId, provider: provider, state: state });
  return { keyId: entry._id, provider: provider, state: state, checkedAt: checkedAt };
});

// Host helper for other server code (workflow packages included), in the
// manner of Meteor.ImageGeneration and Meteor.MethodAccess. Read it at call
// time or in Meteor.startup(): packages load before this file does.
if (Meteor.isServer) {
  Meteor.UserApiKeys = {
    getApiKeyForProvider: getApiKeyForProvider,
    registerKeyChecker: registerKeyChecker
  };
}
