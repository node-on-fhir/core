// server/lib/clientAssertionClaims.js
//
// Claim checks for a client_assertion in the client_credentials grant
// (RFC 7523 section 3, SMART Backend Services), applied AFTER the signature
// has been verified (server/lib/verifyClientAssertion.js):
//
//   - iss and sub are the client's id;
//   - aud names this server's token endpoint;
//   - exp is present, in the future, and no more than five minutes away; when
//     iat is present, exp - iat is no more than five minutes;
//   - jti is present (the endpoint refuses a jti it has already seen; the
//     helpers below build that record);
//   - the granted scope is the requested scope cut down to what the client is
//     registered for.
//
// Pure and CommonJS (tests/unit/server/lib/clientAssertionClaims.test.mjs).

const MAX_ASSERTION_LIFETIME_SECONDS = 300;
const CLOCK_SKEW_SECONDS = 30;
const DEFAULT_SYSTEM_SCOPE = 'system/*.read';

function refuse(error, description) {
  return { ok: false, status: error === 'invalid_scope' ? 400 : 401, error: error, description: description };
}

function stripTrailingSlash(url) {
  return typeof url === 'string' ? url.replace(/\/+$/, '') : url;
}

// input: { payload, clientIds, expectedAudiences, nowSeconds }
function validateAssertionClaims(input) {
  const payload = input && input.payload;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return refuse('invalid_client', 'client_assertion has no claims');
  }
  const clientIds = (input.clientIds || []).filter(function(id) { return typeof id === 'string' && id.length > 0; });
  const now = typeof input.nowSeconds === 'number' ? input.nowSeconds : Math.floor(Date.now() / 1000);

  if (typeof payload.iss !== 'string' || payload.iss !== payload.sub || !clientIds.includes(payload.iss)) {
    return refuse('invalid_client', 'iss and sub must both be the client id');
  }

  const expected = (input.expectedAudiences || []).map(stripTrailingSlash).filter(function(url) { return typeof url === 'string' && url.length > 0; });
  const presented = (Array.isArray(payload.aud) ? payload.aud : [payload.aud]).filter(function(aud) { return typeof aud === 'string'; }).map(stripTrailingSlash);
  if (expected.length === 0 || !presented.some(function(aud) { return expected.includes(aud); })) {
    return refuse('invalid_client', 'aud must be this server\'s token endpoint');
  }

  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) {
    return refuse('invalid_client', 'exp is required');
  }
  if (payload.exp <= now - CLOCK_SKEW_SECONDS) {
    return refuse('invalid_client', 'client_assertion has expired');
  }
  if (payload.exp - now > MAX_ASSERTION_LIFETIME_SECONDS + CLOCK_SKEW_SECONDS) {
    return refuse('invalid_client', 'exp must be no more than five minutes in the future');
  }
  if (payload.iat !== undefined) {
    if (typeof payload.iat !== 'number' || !Number.isFinite(payload.iat)) {
      return refuse('invalid_client', 'iat is not a number');
    }
    if (payload.exp - payload.iat > MAX_ASSERTION_LIFETIME_SECONDS) {
      return refuse('invalid_client', 'client_assertion lifetime (exp - iat) must be no more than five minutes');
    }
    if (payload.iat - now > CLOCK_SKEW_SECONDS) {
      return refuse('invalid_client', 'iat is in the future');
    }
  }

  if (typeof payload.jti !== 'string' || payload.jti.length === 0 || payload.jti.length > 256) {
    return refuse('invalid_client', 'jti is required');
  }

  return { ok: true, jti: payload.jti, exp: payload.exp };
}

// ---- scopes ---------------------------------------------------------------

const V1_PERMISSIONS = { read: 'rs', write: 'cud', '*': 'cruds' };

// "system/Patient.rs?category=x" -> { context, resource, permissions:Set, query }
// Returns null for a scope that is not a FHIR resource scope (openid, ...).
function parseResourceScope(scope) {
  const match = /^(patient|user|system)\/([A-Za-z]+|\*)\.([a-z*]+)(\?.*)?$/.exec(scope);
  if (!match) {
    return null;
  }
  const letters = Object.hasOwn(V1_PERMISSIONS, match[3]) ? V1_PERMISSIONS[match[3]] : match[3];
  if (!/^[cruds]+$/.test(letters)) {
    return null;
  }
  return { context: match[1], resource: match[2], permissions: new Set(letters.split('')), query: match[4] || '' };
}

// Does one registered scope allow one requested scope?
function scopeCovers(registered, requested) {
  if (registered === requested) {
    return true;
  }
  const allowed = parseResourceScope(registered);
  const wanted = parseResourceScope(requested);
  if (!allowed || !wanted) {
    return false;
  }
  if (allowed.context !== wanted.context) {
    return false;
  }
  if (allowed.resource !== '*' && allowed.resource !== wanted.resource) {
    return false;
  }
  for (const permission of wanted.permissions) {
    if (!allowed.permissions.has(permission)) {
      return false;
    }
  }
  // A registered scope limited by a query only covers the same limit.
  if (allowed.query && allowed.query !== wanted.query) {
    return false;
  }
  return true;
}

function splitScopes(scope) {
  return typeof scope === 'string' ? scope.trim().split(/\s+/).filter(Boolean) : [];
}

// The scope to grant: each requested scope that the registration covers. With
// no request, the registered scope itself. Returns { ok, scope } or a refusal.
function grantScopes(requestedScope, registeredScope) {
  const registered = splitScopes(registeredScope);
  const effectiveRegistered = registered.length > 0 ? registered : [DEFAULT_SYSTEM_SCOPE];
  const requested = splitScopes(requestedScope);
  if (requested.length === 0) {
    return { ok: true, scope: effectiveRegistered.join(' ') };
  }
  const granted = requested.filter(function(wanted) {
    return effectiveRegistered.some(function(allowed) { return scopeCovers(allowed, wanted); });
  });
  if (granted.length === 0) {
    return refuse('invalid_scope', 'None of the requested scopes are registered for this client');
  }
  return { ok: true, scope: Array.from(new Set(granted)).join(' ') };
}

// ---- jti replay -----------------------------------------------------------

// Mongo pieces for "record this jti unless it is already recorded" on the
// client's own document. The update matches (and so modifies one document)
// only when the jti has not been seen; entries past their exp are dropped by
// a separate prune.
function jtiReplayGuard(clientMongoId, jti, expSeconds, nowSeconds) {
  return {
    prune: {
      selector: { _id: clientMongoId },
      modifier: { $pull: { used_assertion_jtis: { exp: { $lt: nowSeconds - CLOCK_SKEW_SECONDS } } } }
    },
    record: {
      selector: { _id: clientMongoId, 'used_assertion_jtis.jti': { $ne: jti } },
      modifier: { $push: { used_assertion_jtis: { jti: jti, exp: expSeconds } } }
    }
  };
}

module.exports = {
  MAX_ASSERTION_LIFETIME_SECONDS,
  CLOCK_SKEW_SECONDS,
  DEFAULT_SYSTEM_SCOPE,
  validateAssertionClaims,
  parseResourceScope,
  scopeCovers,
  grantScopes,
  jtiReplayGuard
};
