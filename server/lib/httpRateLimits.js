// server/lib/httpRateLimits.js
//
// Rate limits for the HTTP endpoints that are not server methods: the OAuth
// endpoints and the FHIR API (security sweep 2026-12-22, M-4). Pure CommonJS;
// the counting itself is imports/lib/rpcRateLimiter.js.
//
// Before this, the OAuth endpoints had no limit at all, and the FHIR API had
// one budget shared by every caller, so one busy client could lock everyone
// out. Every limit here is per client address.

const rpcRateLimiter = require('../../imports/lib/rpcRateLimiter.js');

const MINUTE = 60 * 1000;

// Calls per address per interval, for each OAuth route.
const OAUTH_DEFAULTS = {
  token: { calls: 120, intervalMs: MINUTE },
  registration: { calls: 30, intervalMs: MINUTE },
  authorize: { calls: 120, intervalMs: MINUTE },
  introspect: { calls: 300, intervalMs: MINUTE },
  revoke: { calls: 120, intervalMs: MINUTE },
  identity: { calls: 120, intervalMs: MINUTE }
};

// The limit for one OAuth route, from settings.private.fhir.oauthRateLimits
// (settings.private.oauth is taken: it lists the sign-in providers):
//   false                     every OAuth limit off
//   { token: false }          that route's limit off
//   { token: { calls, intervalMs } }   that route's limit
// Anything missing or unusable falls back to the default. Returns
// { calls, intervalMs }, or null when the route is not limited.
function oauthLimitFor(route, privateSettings) {
  if (!Object.prototype.hasOwnProperty.call(OAUTH_DEFAULTS, route)) {
    return null;
  }
  const configured = privateSettings && privateSettings.fhir ? privateSettings.fhir.oauthRateLimits : undefined;
  if (configured === false) {
    return null;
  }
  const value = (configured && typeof configured === 'object') ? configured[route] : undefined;
  if (value === false || value === 0) {
    return null;
  }
  if (value && typeof value === 'object') {
    const calls = Number(value.calls);
    const intervalMs = Number(value.intervalMs);
    if (calls > 0 && intervalMs > 0) {
      return { calls: calls, intervalMs: intervalMs };
    }
  }
  return OAUTH_DEFAULTS[route];
}

const NAMED_INTERVALS = { second: 1000, sec: 1000, minute: MINUTE, min: MINUTE, hour: 60 * MINUTE, hr: 60 * MINUTE, day: 24 * 60 * MINUTE };

// The FHIR API limit, from the settings it has always used:
// settings.private.fhir.rateLimit { tokensPerInterval, interval }, where
// interval is 'second', 'minute', 'hour', 'day' or a number of milliseconds.
// Default 1000 an hour, now counted per address.
function fhirLimit(privateSettings) {
  const configured = (privateSettings && privateSettings.fhir && privateSettings.fhir.rateLimit) || {};
  const calls = Number(configured.tokensPerInterval) > 0 ? Number(configured.tokensPerInterval) : 1000;
  let intervalMs = 60 * MINUTE;
  if (typeof configured.interval === 'number' && configured.interval > 0) {
    intervalMs = configured.interval;
  } else if (typeof configured.interval === 'string' && NAMED_INTERVALS[configured.interval]) {
    intervalMs = NAMED_INTERVALS[configured.interval];
  }
  return { calls: calls, intervalMs: intervalMs };
}

// A limiter whose take(scope, address, limit) charges one call to that
// address in that scope. No limit, or no usable one, always allows.
function createAddressLimiter(options) {
  const counter = rpcRateLimiter.createRateLimiter(options);
  return {
    take: function(scope, address, limit) {
      if (!limit) {
        return true;
      }
      const who = (typeof address === 'string' && address) ? address : 'unknown';
      return counter.take(scope + ':' + who, limit.calls, limit.intervalMs);
    },
    size: counter.size
  };
}

module.exports = { OAUTH_DEFAULTS, oauthLimitFor, fhirLimit, createAddressLimiter };
