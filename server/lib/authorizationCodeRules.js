// server/lib/authorizationCodeRules.js
//
// Rules for redeeming an authorization code and a refresh token at
// POST /oauth/token (RFC 6749 sections 4.1.2, 4.1.3, 6 and 10.5):
//
//   - a code is valid for ten minutes from the moment it was issued;
//   - the redirect_uri in the token request must be the one the code was
//     issued for (or, when none was recorded, one of the client's registered
//     redirect URIs);
//   - a code is redeemed once (the endpoint clears it in the same write that
//     stores the tokens; FIELDS_CLEARED_ON_REDEMPTION lists what is cleared);
//   - that same write clears the mark of an earlier revocation: the code comes
//     from a new authorization by the user;
//   - a refresh token is refused once the authorization has been revoked or
//     has passed its expiry;
//   - a refresh token has a lifetime of its own (security sweep 2026-12-22,
//     M-2): an absolute limit counted from the authorization that first issued
//     one, and an idle limit counted from the last time one was issued.
//     Rotating the token restarts the idle clock, never the absolute one.
//
// Pure and CommonJS (tests/unit/server/lib/authorizationCodeRules.test.mjs).

const CODE_LIFETIME_SECONDS = 600;

// Refresh-token lifetimes, in days. ONC (g)(10) expects a refresh token to stay
// valid for at least three months, so neither default goes below 90.
const DEFAULT_REFRESH_ABSOLUTE_DAYS = 180;
const DEFAULT_REFRESH_IDLE_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

const FIELDS_CLEARED_ON_REDEMPTION = [
  'authorization_code',
  'authorization_code_hash',   // how the code is stored (storedSecrets.js)
  'authorization_code_issued_at',
  'authorization_code_redirect_uri',
  'code_challenge',
  'code_challenge_method',
  // A code only exists because a user has just authorized this client again,
  // so an earlier revocation no longer applies to the tokens it yields.
  // Revoking removed the old tokens; they do not come back.
  'revoked_at',
  'revoked_by'
];

// The mark of a revocation, cleared whenever a new grant issues tokens: a
// redeemed authorization code (above), or a client_credentials request the
// client has just authenticated with its key.
const REVOCATION_FIELDS = ['revoked_at', 'revoked_by'];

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

function invalidGrant(description) {
  return { ok: false, status: 400, error: 'invalid_grant', description: description };
}

// Fields to store beside a newly issued authorization code.
function codeIssueFields(now, redirectUri) {
  const fields = { authorization_code_issued_at: new Date(toTime(now) === null ? Date.now() : toTime(now)) };
  if (typeof redirectUri === 'string' && redirectUri.length > 0) {
    fields.authorization_code_redirect_uri = redirectUri;
  }
  return fields;
}

// input: { client, now, redirectUri } where client is the OAuthClients record
// found by the presented code and redirectUri is the token request's value.
function checkCodeRedemption(input) {
  const client = input && input.client;
  if (!client || typeof client !== 'object') {
    return invalidGrant('Authorization code is not valid');
  }
  const now = toTime(input.now) === null ? Date.now() : toTime(input.now);

  // A code with no issue time predates this rule and cannot be shown to be fresh.
  const issuedAt = toTime(client.authorization_code_issued_at);
  if (issuedAt === null) {
    return invalidGrant('Authorization code has expired');
  }
  if (now - issuedAt > CODE_LIFETIME_SECONDS * 1000 || issuedAt - now > 60 * 1000) {
    return invalidGrant('Authorization code has expired');
  }

  const requested = typeof input.redirectUri === 'string' && input.redirectUri.length > 0 ? input.redirectUri : null;
  const recorded = typeof client.authorization_code_redirect_uri === 'string' && client.authorization_code_redirect_uri.length > 0
    ? client.authorization_code_redirect_uri
    : null;

  if (recorded) {
    if (requested !== recorded) {
      return invalidGrant('redirect_uri does not match the authorization request');
    }
  } else if (requested) {
    if (!Array.isArray(client.redirect_uris) || !client.redirect_uris.includes(requested)) {
      return invalidGrant('redirect_uri is not registered for this client');
    }
  }

  return { ok: true };
}

function positiveDays(value, fallback) {
  return (typeof value === 'number' && Number.isFinite(value) && value > 0) ? value : fallback;
}

// Lifetimes from settings.private.fhir.refreshToken
// ({ absoluteLifetimeDays, idleLifetimeDays }); a missing or unusable value
// falls back to the default. Returns milliseconds.
function refreshLifetime(privateSettings) {
  const configured = (privateSettings && privateSettings.fhir && privateSettings.fhir.refreshToken) || {};
  return {
    absoluteMs: positiveDays(configured.absoluteLifetimeDays, DEFAULT_REFRESH_ABSOLUTE_DAYS) * DAY_MS,
    idleMs: positiveDays(configured.idleLifetimeDays, DEFAULT_REFRESH_IDLE_DAYS) * DAY_MS
  };
}

// When the refresh token on a record was issued, and when the authorization
// that first issued one began. A record written before these fields existed
// has neither; its access token was created in the same write as its refresh
// token, so that time stands in for both.
function refreshTimes(client) {
  const legacy = toTime(client && client.access_token_created_at);
  const issuedAt = toTime(client && client.refresh_token_issued_at);
  const startedAt = toTime(client && client.refresh_token_started_at);
  return {
    issuedAt: issuedAt === null ? legacy : issuedAt,
    startedAt: startedAt === null ? (issuedAt === null ? legacy : issuedAt) : startedAt
  };
}

// Fields to store beside a newly issued refresh token.
//   - from an authorization code: a new authorization, both clocks start now;
//   - from a refresh (pass the record being refreshed): the idle clock
//     restarts, the absolute clock keeps the start it had.
function refreshIssueFields(now, refreshedClient) {
  const time = toTime(now) === null ? Date.now() : toTime(now);
  const startedAt = refreshedClient ? refreshTimes(refreshedClient).startedAt : null;
  return {
    refresh_token_issued_at: new Date(time),
    refresh_token_started_at: new Date(startedAt === null ? time : startedAt)
  };
}

// input: { client, now, lifetime } where client is the record found by the
// refresh token and lifetime is refreshLifetime(...) (defaults when absent).
function checkRefresh(input) {
  const client = input && input.client;
  if (!client || typeof client !== 'object') {
    return invalidGrant('Invalid refresh token');
  }
  const now = toTime(input.now) === null ? Date.now() : toTime(input.now);
  if (client.revoked_at) {
    return invalidGrant('This authorization has been revoked');
  }
  if (client.authorization_expires_at !== undefined && client.authorization_expires_at !== null) {
    const expiresAt = toTime(client.authorization_expires_at);
    if (expiresAt === null || now >= expiresAt) {
      return invalidGrant('This authorization has expired');
    }
  }

  const lifetime = (input.lifetime && typeof input.lifetime === 'object') ? input.lifetime : refreshLifetime(null);
  const times = refreshTimes(client);
  // A refresh token with no time on record cannot be shown to be within its lifetime.
  if (times.issuedAt === null || times.startedAt === null) {
    return invalidGrant('This refresh token has expired');
  }
  if (now - times.startedAt >= lifetime.absoluteMs) {
    return invalidGrant('This refresh token has expired');
  }
  if (now - times.issuedAt >= lifetime.idleMs) {
    return invalidGrant('This refresh token has expired');
  }
  return { ok: true };
}

module.exports = {
  DEFAULT_REFRESH_ABSOLUTE_DAYS,
  DEFAULT_REFRESH_IDLE_DAYS,
  refreshLifetime,
  refreshIssueFields,
  CODE_LIFETIME_SECONDS,
  FIELDS_CLEARED_ON_REDEMPTION,
  REVOCATION_FIELDS,
  codeIssueFields,
  checkCodeRedemption,
  checkRefresh
};
