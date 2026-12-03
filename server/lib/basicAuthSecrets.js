// server/lib/basicAuthSecrets.js
//
// Secret checks for HTTP Basic credentials on the FHIR API
// (server/lib/FhirAuth.js):
//
//   - the "system" account works only when an operator has configured
//     settings.private.accessControl.systemSecret; there is no built-in
//     default, and placeholder values copied from documentation are refused;
//   - every comparison is constant-time.
//
// Pure and CommonJS (tests/unit/server/lib/basicAuthSecrets.test.mjs).

const { safeEqual } = require('./tokenClientAuthentication.js');

const MIN_SYSTEM_SECRET_LENGTH = 16;

// Values that appear in this repository's docs, examples and old defaults.
const PLACEHOLDER_SYSTEM_SECRETS = [
  'change-me-in-production',
  'your-super-secure-system-secret-here',
  'deprecated-use-jwt'
];

function isUsableSystemSecret(configured) {
  if (typeof configured !== 'string' || configured.length < MIN_SYSTEM_SECRET_LENGTH) {
    return false;
  }
  return !PLACEHOLDER_SYSTEM_SECRETS.includes(configured.trim().toLowerCase());
}

// True only when a real system secret is configured and the presented value
// equals it.
function systemSecretMatches(presented, configured) {
  if (!isUsableSystemSecret(configured)) {
    return false;
  }
  if (typeof presented !== 'string' || presented.length === 0) {
    return false;
  }
  return safeEqual(presented, configured);
}

// True only when the record holds a secret and the presented value equals it.
function storedSecretMatches(presented, stored) {
  if (typeof stored !== 'string' || stored.length === 0) {
    return false;
  }
  if (typeof presented !== 'string' || presented.length === 0) {
    return false;
  }
  return safeEqual(presented, stored);
}

module.exports = {
  MIN_SYSTEM_SECRET_LENGTH,
  PLACEHOLDER_SYSTEM_SECRETS,
  isUsableSystemSecret,
  systemSecretMatches,
  storedSecretMatches
};
