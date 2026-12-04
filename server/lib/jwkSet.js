// server/lib/jwkSet.js
//
// The JWK Set this server publishes at /.well-known/jwks.json: the classic
// keys it already published (the RSA signing key, or keys configured under
// settings.private.jwk.keys), followed by the public ML-DSA keys (RFC 9964,
// kty "AKP") of every loaded ML-DSA signing key.
//
// Whatever is passed in, no private member is published: the private
// parameters of RSA / EC / OKP / AKP keys are removed, and a symmetric key,
// which has no public part at all, is dropped.
//
// Pure and CommonJS (tests/unit/server/lib/jwkSet.test.mjs).

// Private parameters by JWK key type (RFC 7518 section 6; RFC 8037; RFC 9964).
const PRIVATE_JWK_MEMBERS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'k', 'priv'];

function publicOnly(jwk) {
  if (!jwk || typeof jwk !== 'object' || Array.isArray(jwk) || typeof jwk.kty !== 'string') {
    return null;
  }
  if (jwk.kty === 'oct') {
    return null;
  }
  const copy = {};
  Object.keys(jwk).forEach(function(member) {
    if (!PRIVATE_JWK_MEMBERS.includes(member)) {
      copy[member] = jwk[member];
    }
  });
  return copy;
}

// input: { classicKeys: [jwk], mlDsaPublicJwks: [jwk] }
function buildJwkSet(input) {
  const keys = [];
  const seenKids = new Set();
  const add = function(jwk) {
    const published = publicOnly(jwk);
    if (!published) {
      return;
    }
    if (typeof published.kid === 'string') {
      if (seenKids.has(published.kid)) {
        return;
      }
      seenKids.add(published.kid);
    }
    keys.push(published);
  };
  ((input && Array.isArray(input.classicKeys)) ? input.classicKeys : []).forEach(add);
  ((input && Array.isArray(input.mlDsaPublicJwks)) ? input.mlDsaPublicJwks : []).forEach(add);
  return { keys: keys };
}

module.exports = { PRIVATE_JWK_MEMBERS, buildJwkSet };
