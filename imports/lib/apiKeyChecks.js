// imports/lib/apiKeyChecks.js
//
// Asking a service whether a saved API key still works, without spending
// anything: for each built-in provider, one read-only GET that needs a valid
// key, and how to read the answer. No model is called and no prompt is sent.
//
// Used by the userApiKeys.check method (imports/api/userApiKeys/methods.js)
// and by the API keys card for its labels. Zero imports: bare-checkout
// node --test safe (tests/unit/imports/lib/apiKeyChecks.test.mjs).
//
// States:
//   active        the service accepted the key
//   rejected      the service refused the key
//   limited       the key was recognised, but is rate-limited or out of quota
//   inconclusive  the service answered, in a way that neither accepts nor
//                 refuses the key (a billing error, a moved endpoint)
//   unreachable   no usable answer: network error, timeout, redirect, server
//                 error. Says nothing about the key.
//   unsupported   there is no server-side check for this provider
//
// Request sources, read 2026-12-31:
//   anthropic  GET /v1/models; 401 authentication_error for a bad key
//              (platform.claude.com/docs/en/api/models-list, /errors)
//   openai     GET /v1/models; 401 "Incorrect API key provided"
//              (developers.openai.com/api/reference/resources/models/methods/list)
//   xai        GET https://api.grok.com/v1/models; a bad key is 401 or 400
//              (docs.grok.com/developers/rest-api-reference/inference/models,
//              /developers/debugging)
//   google     GET v1beta/models from the API's discovery document; the
//              x-goog-api-key header is Google's documented way to send an API
//              key (docs.cloud.google.com/docs/authentication/api-keys-use).
//              What a bad key returns could not be read from Google's pages,
//              so only 401 and 403 count as a refusal here; anything else
//              short of success is reported as inconclusive.
//   umls       the value-set read npmPackages/provider-directory already uses
//              to verify a UMLS key (lib/umlsKey.mjs, NUCC_OID)

export const CHECK_STATES = ['active', 'rejected', 'limited', 'inconclusive', 'unreachable', 'unsupported'];

// What the card shows for each state.
export const CHECK_STATE_LABELS = {
  active: 'Active',
  rejected: 'Rejected',
  limited: 'Rate limited',
  inconclusive: "Couldn't tell",
  unreachable: 'No answer',
  unsupported: "Can't be checked"
};

const VSAC_CHECK_VALUE_SET = '2.16.840.1.114222.4.11.1066';   // NUCC provider taxonomy

function bearer(key) {
  return { Authorization: 'Bearer ' + key };
}

// base64 without Buffer or btoa assumptions beyond what Node 16+ and browsers have.
function basicAuth(user, secret) {
  return 'Basic ' + btoa(user + ':' + secret);
}

const PROVIDER_CHECKS = {
  anthropic: {
    url: 'https://api.anthropic.com/v1/models',
    headers: function(key) { return { 'x-api-key': key, 'anthropic-version': '2023-06-01' }; },
    rejected: [401, 403]
  },
  openai: {
    url: 'https://api.openai.com/v1/models',
    headers: bearer,
    rejected: [401, 403]
  },
  google: {
    url: 'https://generativelanguage.googleapis.com/v1beta/models',
    headers: function(key) { return { 'x-goog-api-key': key }; },
    rejected: [401, 403]
  },
  xai: {
    url: 'https://api.grok.com/v1/models',
    headers: bearer,
    // xAI documents 400 as "An incorrect API key was supplied".
    rejected: [400, 401, 403]
  },
  umls: {
    url: 'https://cts.nlm.nih.gov/fhir/ValueSet/' + VSAC_CHECK_VALUE_SET,
    headers: function(key) { return { Authorization: basicAuth('apikey', key), Accept: 'application/fhir+json' }; },
    rejected: [401, 403]
  }
};

export function isCheckableProvider(provider) {
  return typeof provider === 'string' && Object.prototype.hasOwnProperty.call(PROVIDER_CHECKS, provider);
}

// The request that checks a key: { method, url, headers }, or null when the
// provider has no check or there is no key. The key goes in a header, never
// in the address.
export function buildKeyCheckRequest(provider, key) {
  const value = typeof key === 'string' ? key.trim() : '';
  if (!isCheckableProvider(provider) || !value) {
    return null;
  }
  const check = PROVIDER_CHECKS[provider];
  return { method: 'GET', url: check.url, headers: check.headers(value) };
}

// What an outcome says about the key. `outcome` is { status: <number> } for an
// HTTP answer, or { error: <anything> } when there was none.
export function stateForOutcome(provider, outcome) {
  if (!isCheckableProvider(provider)) {
    return 'unsupported';
  }
  const status = outcome && typeof outcome.status === 'number' ? outcome.status : null;
  if (status === null) {
    return 'unreachable';
  }
  if (status >= 200 && status < 300) {
    return 'active';
  }
  if (PROVIDER_CHECKS[provider].rejected.indexOf(status) !== -1) {
    return 'rejected';
  }
  if (status === 429) {
    return 'limited';
  }
  if ((status >= 300 && status < 400) || status >= 500) {
    return 'unreachable';
  }
  return 'inconclusive';
}

export default { CHECK_STATES, CHECK_STATE_LABELS, isCheckableProvider, buildKeyCheckRequest, stateForOutcome };
