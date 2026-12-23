// server/lib/tokenClientAuthentication.js
//
// Client authentication for the authorization_code grant at POST /oauth/token.
// Decides, BEFORE any token is generated or stored, whether the caller is the
// client the authorization code was issued to:
//
//   - the request must name a client (Basic header, client_id in the body, or
//     the iss/sub of a client_assertion); naming none is refused;
//   - that client must be the one the code belongs to;
//   - a confidential client registered for client_secret_basic or
//     client_secret_post must present its secret, compared in constant time;
//   - a client registered for private_key_jwt must present a client_assertion
//     (its signature is verified by the endpoint before tokens are stored);
//   - a public client (token_endpoint_auth_method "none") needs only its id;
//     PKCE is what protects its code.
//
// The refresh_token grant applies the same rules to the client the refresh
// token belongs to (security sweep 2026-12-22, M-2), with one difference: a
// public client does not have to name itself, because the refresh token
// already identifies it. A confidential client must authenticate.
//
// Pure and CommonJS (tests/unit/server/lib/tokenClientAuthentication.test.mjs).

const crypto = require('crypto');
const storedSecrets = require('./storedSecrets.js');

// Constant-time string comparison. Both sides are copied into zero-padded
// buffers of one length, so the byte comparison always runs over the same
// number of bytes; values of different lengths are unequal.
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') {
    return false;
  }
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  const length = Math.max(left.length, right.length, 1);
  const paddedLeft = Buffer.alloc(length);
  const paddedRight = Buffer.alloc(length);
  left.copy(paddedLeft);
  right.copy(paddedRight);
  const sameBytes = crypto.timingSafeEqual(paddedLeft, paddedRight);
  return sameBytes && left.length === right.length;
}

// "Basic base64(id:secret)" -> { clientId, clientSecret }, or null.
function parseBasicCredentials(authorizationHeader) {
  if (typeof authorizationHeader !== 'string' || !authorizationHeader.startsWith('Basic ')) {
    return null;
  }
  let decoded;
  try {
    decoded = Buffer.from(authorizationHeader.substring(6).trim(), 'base64').toString('utf8');
  } catch (error) {
    return null;
  }
  const separator = decoded.indexOf(':');
  if (separator === -1) {
    return decoded ? { clientId: decoded, clientSecret: '' } : null;
  }
  const clientId = decoded.slice(0, separator);
  if (!clientId) {
    return null;
  }
  return { clientId: clientId, clientSecret: decoded.slice(separator + 1) };
}

// How the registered client is expected to authenticate at the token endpoint.
// A registration that names no method defaults to client_secret_basic
// (RFC 7591), which is also when this server generates a secret for it.
function registeredAuthMethod(client) {
  const method = client && client.token_endpoint_auth_method;
  if (typeof method === 'string' && method.length > 0) {
    return method;
  }
  return storedSecrets.hasValue(client, 'client_secret') ? 'client_secret_basic' : 'none';
}

// A client that registered keys (jwks or jwks_uri) and named no method may
// authenticate with a client_assertion, even though the server also issued it
// a secret by default. An explicitly registered method is always enforced.
function mayUseAssertionByDefault(client) {
  const named = client && typeof client.token_endpoint_auth_method === 'string' && client.token_endpoint_auth_method.length > 0;
  if (named) {
    return false;
  }
  const hasKeys = Boolean(client && ((client.jwks && typeof client.jwks === 'object') || (typeof client.jwks_uri === 'string' && client.jwks_uri.length > 0)));
  return hasKeys;
}

function refuse(description) {
  return { ok: false, status: 401, error: 'invalid_client', description: description };
}

// input: {
//   client              the OAuthClients record the authorization code belongs to
//   basic               parseBasicCredentials(...) result, or null
//   bodyClientId        client_id from the request body
//   bodyClientSecret    client_secret from the request body
//   hasClientAssertion  a client_assertion was posted
//   assertionClientId   iss (or sub) of the decoded assertion, when it has one
// }
function authenticateCodeGrantClient(input) {
  return authenticateGrantClient(input, {
    mustNameClient: true,
    mismatchDescription: 'Client ID does not match the authorization code'
  });
}

// The client a refresh token was issued to. Same input as above, where
// `client` is the record found by the presented refresh token.
function authenticateRefreshClient(input) {
  return authenticateGrantClient(input, {
    mustNameClient: false,
    mismatchDescription: 'Client ID does not match the refresh token'
  });
}

function authenticateGrantClient(input, rules) {
  const client = input && input.client;
  if (!client || typeof client !== 'object') {
    return refuse('Unknown client');
  }
  const basic = input.basic || null;
  const bodyClientId = typeof input.bodyClientId === 'string' && input.bodyClientId ? input.bodyClientId : null;
  const bodyClientSecret = typeof input.bodyClientSecret === 'string' ? input.bodyClientSecret : null;
  const hasClientAssertion = input.hasClientAssertion === true;
  const assertionClientId = typeof input.assertionClientId === 'string' && input.assertionClientId ? input.assertionClientId : null;

  const presentedIds = [basic && basic.clientId, bodyClientId, assertionClientId].filter(Boolean);

  // A malformed assertion (no iss/sub) is rejected by the endpoint's own
  // assertion checks with its specific error; nothing is stored on that path.
  if (rules.mustNameClient && presentedIds.length === 0 && !hasClientAssertion) {
    return refuse('Client authentication is required: send client_id, HTTP Basic credentials or a client_assertion');
  }

  const ownIds = [client._id, client.client_id].filter(function(id) { return typeof id === 'string' && id.length > 0; });
  for (const presented of presentedIds) {
    if (!ownIds.includes(presented)) {
      return refuse(rules.mismatchDescription);
    }
  }

  const method = registeredAuthMethod(client);

  if (hasClientAssertion) {
    if ((method === 'client_secret_basic' || method === 'client_secret_post') && !mayUseAssertionByDefault(client)) {
      return refuse('This client is registered for ' + method + ', not for a client_assertion');
    }
    return { ok: true, via: 'client_assertion', assertionVerificationRequired: true };
  }

  if (method === 'private_key_jwt') {
    return refuse('This client must authenticate with a client_assertion');
  }

  if (method === 'client_secret_basic' || method === 'client_secret_post') {
    const presentedSecret = basic && basic.clientSecret ? basic.clientSecret : bodyClientSecret;
    if (!presentedSecret) {
      return refuse('Client secret is required for this client');
    }
    // The record holds the secret's hash, or the secret itself on a record
    // written before hashing (server/lib/storedSecrets.js).
    if (!storedSecrets.hasValue(client, 'client_secret')) {
      return refuse('This client has no secret on record');
    }
    if (!storedSecrets.matches(client, 'client_secret', presentedSecret).match) {
      return refuse('Client secret is not valid');
    }
    return { ok: true, via: 'client_secret' };
  }

  if (method === 'none') {
    return { ok: true, via: 'public' };
  }

  return refuse('Unsupported token_endpoint_auth_method for this client');
}

module.exports = {
  safeEqual,
  parseBasicCredentials,
  registeredAuthMethod,
  authenticateCodeGrantClient,
  authenticateRefreshClient
};
