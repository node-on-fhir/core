// server/lib/clientAssertionTargets.js
//
// Which outbound client assertions the server will sign with its own key.
//
// udapCore.generateClientAssertionJwt is called before login (SmartAuthManager
// uses it during the SMART token exchange), so it cannot require a signed-in
// user. Instead the server signs only for targets the operator configured:
// the requested client id and audience must both match one entry of
// settings.public.smartOnFhir. See docs/SIGNING-CONFIGURATION.md.
//
// Pure and CommonJS: loaded by the Meteor server bundle and by `node --test`
// (tests/unit/server/lib/clientAssertionTargets.test.mjs).

const MAX_ASSERTION_LIFETIME_SECONDS = 300;

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

// The token endpoint an entry resolves to, in the same order the client uses
// (TokenExchangeStrategy.getTokenEndpoint in imports/lib/SmartAuthManager.js):
// token_endpoint, then tokenUri, then one derived from fhirServiceUrl.
function tokenEndpointFor(entry) {
  if (!entry || typeof entry !== 'object') {
    return null;
  }
  if (nonEmptyString(entry.token_endpoint)) {
    return entry.token_endpoint;
  }
  if (nonEmptyString(entry.tokenUri)) {
    return entry.tokenUri;
  }
  if (nonEmptyString(entry.fhirServiceUrl)) {
    return entry.fhirServiceUrl.replace('/api/FHIR/R4', '/oauth2/token');
  }
  return null;
}

// https only, except loopback hosts for local development.
function isAcceptableAudienceUrl(audience) {
  let url;
  try {
    url = new URL(audience);
  } catch (error) {
    return false;
  }
  if (url.username || url.password) {
    return false;
  }
  if (url.protocol === 'https:') {
    return true;
  }
  if (url.protocol === 'http:') {
    return url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  }
  return false;
}

// Returns { allowed: true, entry } or { allowed: false, reason }.
function findAssertionTarget(smartOnFhirSettings, clientId, audience) {
  if (!nonEmptyString(clientId) || !nonEmptyString(audience)) {
    return { allowed: false, reason: 'client id and audience are required' };
  }
  if (!Array.isArray(smartOnFhirSettings) || smartOnFhirSettings.length === 0) {
    return { allowed: false, reason: 'no targets are configured in settings.public.smartOnFhir' };
  }
  if (!isAcceptableAudienceUrl(audience)) {
    return { allowed: false, reason: 'audience must be an https URL' };
  }
  const sameClient = smartOnFhirSettings.filter(function(entry) {
    return Boolean(entry) && typeof entry === 'object' && nonEmptyString(entry.client_id) && entry.client_id === clientId;
  });
  if (sameClient.length === 0) {
    return { allowed: false, reason: 'client id is not a configured settings.public.smartOnFhir target' };
  }
  const match = sameClient.find(function(entry) {
    return tokenEndpointFor(entry) === audience;
  });
  if (!match) {
    return { allowed: false, reason: 'audience is not the token endpoint configured for this client id' };
  }
  return { allowed: true, entry: match };
}

// Lifetime in seconds for a signed assertion: the requested value when it is
// a positive number, never more than five minutes.
function clampAssertionLifetime(expiresIn) {
  if (typeof expiresIn !== 'number' || !Number.isFinite(expiresIn) || expiresIn <= 0) {
    return MAX_ASSERTION_LIFETIME_SECONDS;
  }
  return Math.min(Math.floor(expiresIn) || 1, MAX_ASSERTION_LIFETIME_SECONDS);
}

module.exports = {
  MAX_ASSERTION_LIFETIME_SECONDS,
  tokenEndpointFor,
  isAcceptableAudienceUrl,
  findAssertionTarget,
  clampAssertionLifetime
};
