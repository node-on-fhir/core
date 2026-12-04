// server/lib/authorizeRules.js
//
// What GET/POST /oauth/authorize may do with a request. The endpoint is
// reached by a plain browser navigation, which carries no login, so it never
// issues an authorization code on its own say-so:
//
//   - a code is issued directly only for an EHR launch: the request's `launch`
//     value must be the launch token a signed-in user created for this client
//     (oauth.createEhrLaunchContext), no more than ten minutes ago. The
//     patient and encounter come from that stored launch, never from the
//     request;
//   - every other request is sent to the patient-picker page, where the user
//     signs in, picks the patient and approves the scopes;
//   - the browser is only ever redirected to a redirect_uri registered for the
//     client. An error that cannot be sent there is answered directly.
//
// Pure and CommonJS (tests/unit/server/lib/authorizeRules.test.mjs).

const { safeEqual } = require('./tokenClientAuthentication.js');

const LAUNCH_LIFETIME_SECONDS = 600;

function toTime(value) {
  if (value instanceof Date) {
    return value.getTime();
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const time = new Date(value).getTime();
    return Number.isNaN(time) ? null : time;
  }
  return null;
}

function nonEmpty(value) {
  return typeof value === 'string' && value.length > 0;
}

function reject(status, error, description) {
  return { action: 'reject', status: status, body: { error: error, error_description: description } };
}

function errorRedirect(redirectUri, error, description, state) {
  const url = new URL(redirectUri);
  url.searchParams.set('error', error);
  url.searchParams.set('error_description', description);
  url.searchParams.set('state', nonEmpty(state) ? state : 'unspecified');
  return { action: 'redirect-error', location: url.toString(), error: error };
}

// The redirect_uri to use, or null when the request's is not registered.
function resolveRedirectUri(client, requestedRedirectUri) {
  const registered = Array.isArray(client && client.redirect_uris)
    ? client.redirect_uris.filter(nonEmpty)
    : [];
  if (nonEmpty(requestedRedirectUri)) {
    return registered.includes(requestedRedirectUri) ? requestedRedirectUri : null;
  }
  if (requestedRedirectUri !== undefined && requestedRedirectUri !== null && requestedRedirectUri !== '') {
    return null;
  }
  return registered.length > 0 ? registered[0] : null;
}

function launchIsValid(client, launch, now) {
  if (!nonEmpty(launch) || !nonEmpty(client.launch_context)) {
    return false;
  }
  if (!safeEqual(launch, client.launch_context)) {
    return false;
  }
  const createdAt = toTime(client.launch_context_created_at);
  if (createdAt === null) {
    return false;
  }
  const age = now - createdAt;
  return age >= -60 * 1000 && age <= LAUNCH_LIFETIME_SECONDS * 1000;
}

// input: { client, redirectUri, state, responseType, aud, expectedAud,
//          additionalAudiences, launch, now }
// expectedAud is this server's own FHIR base URL. additionalAudiences is the
// operator's list of other base URLs the same server answers on (for example a
// hosting alias); a presented aud must equal one of them exactly.
function decideAuthorization(input) {
  const client = input && input.client;
  if (!client || typeof client !== 'object') {
    return reject(401, 'invalid_client', 'No client record found matching that client_id');
  }
  const now = toTime(input.now) === null ? Date.now() : toTime(input.now);

  const redirectUri = resolveRedirectUri(client, input.redirectUri);
  if (!redirectUri) {
    // Never redirect to an address the client did not register.
    return reject(412, 'invalid_request', 'Provided redirect did not match registered redirects');
  }
  try {
    new URL(redirectUri);
  } catch (error) {
    return reject(400, 'invalid_request', 'The registered redirect_uri is not a valid URL');
  }

  if (!nonEmpty(input.state)) {
    return errorRedirect(redirectUri, 'invalid_request', 'state is required', input.state);
  }
  if (input.responseType !== 'code') {
    return errorRedirect(redirectUri, nonEmpty(input.responseType) ? 'unsupported_response_type' : 'invalid_request', 'response_type must be code', input.state);
  }
  if (input.aud !== undefined && input.aud !== null && input.aud !== '') {
    const presented = typeof input.aud === 'string' ? input.aud.replace(/\/$/, '') : null;
    const accepted = [input.expectedAud].concat(Array.isArray(input.additionalAudiences) ? input.additionalAudiences : [])
      .filter(function(url) { return typeof url === 'string' && url.trim().length > 0; })
      .map(function(url) { return url.trim().replace(/\/$/, ''); });
    if (!presented || !accepted.includes(presented)) {
      return errorRedirect(redirectUri, 'invalid_request', 'Invalid aud parameter - must match FHIR server base URL', input.state);
    }
  }

  if (input.launch !== undefined && input.launch !== null && input.launch !== '') {
    if (!launchIsValid(client, input.launch, now)) {
      return errorRedirect(redirectUri, 'access_denied', 'launch is not valid or has expired; start the launch again from the EHR', input.state);
    }
    return { action: 'issue', redirectUri: redirectUri };
  }

  return { action: 'picker', redirectUri: redirectUri };
}

module.exports = {
  LAUNCH_LIFETIME_SECONDS,
  resolveRedirectUri,
  launchIsValid,
  decideAuthorization
};
