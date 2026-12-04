// server/lib/clientAssertionSigning.js
//
// Signs the client assertion (RFC 7523) this server presents when it is the
// client of another FHIR server. server/lib/clientAssertionTargets.js decides
// WHETHER an assertion is signed for a target; this decides HOW.
//
// A target signs with RS256 unless its settings.public.smartOnFhir entry sets
// `client_assertion_signing_alg` to an ML-DSA parameter set (RFC 9964). An
// ML-DSA assertion is signed with the server's `clientAssertion` ML-DSA key
// and names that key's kid. If the key is missing or of another parameter
// set, nothing is signed: there is no fallback to RSA.
//
// Pure and CommonJS: loaded by the Meteor server bundle and by `node --test`
// (tests/unit/server/lib/clientAssertionSigning.test.mjs).

const tokenSigner = require('./TokenSigner.js');

const CLIENT_ASSERTION_ALGORITHM_SETTING = 'client_assertion_signing_alg';
const DEFAULT_CLIENT_ASSERTION_ALGORITHM = 'RS256';

function supportedAlgorithms() {
  return [DEFAULT_CLIENT_ASSERTION_ALGORITHM].concat(tokenSigner.ML_DSA_ALGORITHMS);
}

// The algorithm a configured target asks for: { algorithm } or { problem }.
function assertionAlgorithmFor(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return { problem: 'the target is not a settings entry' };
  }
  const requested = entry[CLIENT_ASSERTION_ALGORITHM_SETTING];
  if (requested === undefined) {
    return { algorithm: DEFAULT_CLIENT_ASSERTION_ALGORITHM };
  }
  if (typeof requested === 'string' && supportedAlgorithms().includes(requested)) {
    return { algorithm: requested };
  }
  return { problem: CLIENT_ASSERTION_ALGORITHM_SETTING + ' must be one of ' + supportedAlgorithms().join(', ') };
}

// input: { clientId, audience, expiresIn (seconds), jti, algorithm,
//          rsaPrivateKeyPem, rsaKeyId, mlDsaKey, callerSuppliedKey }
// mlDsaKey is the server's `clientAssertion` key: { algorithm, kid, privateKey }.
// Returns { jwt, payload, header }. Throws when the request cannot be met.
function buildClientAssertion(input) {
  const algorithm = input && input.algorithm;
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iss: input.clientId,
    sub: input.clientId,
    aud: input.audience,
    exp: now + input.expiresIn,
    iat: now,
    jti: input.jti
  };

  if (tokenSigner.ML_DSA_ALGORITHMS.includes(algorithm)) {
    if (input.callerSuppliedKey) {
      throw new Error('a caller-supplied key cannot be used for an ' + algorithm + ' target');
    }
    const key = input.mlDsaKey;
    if (!key || !key.privateKey) {
      throw new Error('no ML-DSA key is available for client assertions (settings.private.mlDsa.keys.clientAssertion)');
    }
    if (key.algorithm !== algorithm) {
      throw new Error('the client assertion key is ' + key.algorithm + ', not ' + algorithm);
    }
    const header = { typ: 'JWT', alg: algorithm, kid: key.kid };
    const jwt = tokenSigner.signJwt(payload, key.privateKey, { algorithm: algorithm, keyid: key.kid, header: { typ: 'JWT' } });
    return { jwt: jwt, payload: payload, header: header };
  }

  if (algorithm === DEFAULT_CLIENT_ASSERTION_ALGORITHM) {
    if (typeof input.rsaPrivateKeyPem !== 'string' || input.rsaPrivateKeyPem.trim().length === 0) {
      throw new Error('no RSA key is available for client assertions');
    }
    const header = { typ: 'JWT', alg: 'RS256', kid: input.rsaKeyId };
    const jwt = tokenSigner.signJwt(payload, input.rsaPrivateKeyPem.trim(), { algorithm: 'RS256', header: header });
    return { jwt: jwt, payload: payload, header: header };
  }

  throw new Error('unsupported client assertion algorithm: ' + String(algorithm));
}

module.exports = {
  CLIENT_ASSERTION_ALGORITHM_SETTING,
  DEFAULT_CLIENT_ASSERTION_ALGORITHM,
  assertionAlgorithmFor,
  buildClientAssertion
};
