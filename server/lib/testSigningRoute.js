// server/lib/testSigningRoute.js
//
// Gate for POST /generateAndSignJwt, a test utility that signs a JWT with the
// server key. The route answers 404 unless an operator has set the
// environment variable below, and never in production. When enabled, the
// caller must still be a signed-in admin or sysadmin (the role check is the
// udapCore.signJwt method's own).
//
// Pure and CommonJS: loaded by the Meteor server bundle and by `node --test`
// (tests/unit/server/lib/testSigningRoute.test.mjs).

const TEST_SIGNING_ROUTE_ENV = 'HONEYCOMB_TEST_SIGNING_ROUTE';

// Enabled only by the exact string "true", and never when NODE_ENV is
// production.
function isTestSigningRouteEnabled(env) {
  if (!env || typeof env !== 'object') {
    return false;
  }
  if (env.NODE_ENV === 'production') {
    return false;
  }
  return env[TEST_SIGNING_ROUTE_ENV] === 'true';
}

// HTTP status for a failed signing call. `userId` is the caller the request
// resolved to (null when unauthenticated).
function statusForSigningError(error, userId) {
  const code = error && error.error;
  if (code === 'not-authorized') {
    return userId ? 403 : 401;
  }
  if (code === 'validation-failed') {
    return 400;
  }
  if (code === 'feature-disabled') {
    return 503;
  }
  return 500;
}

module.exports = {
  TEST_SIGNING_ROUTE_ENV,
  isTestSigningRouteEnabled,
  statusForSigningError
};
