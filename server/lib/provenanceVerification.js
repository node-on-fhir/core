// server/lib/provenanceVerification.js
//
// Inbound Provenance: decide whether a Provenance resource carries a signature
// this server trusts, and whether the signed payload may be stored.
//
// A Provenance's signature[0].data is a compact JWS over the record it vouches
// for: RS256, or an ML-DSA parameter set (RFC 9964) when the signer's
// `provenance` flow is switched to one (signProvenanceToken below makes
// either). Before this module the server only DECODED that token and
// inserted the payload into whichever collection its resourceType named. Now:
//   - the signature must verify against a trusted public key, and
//   - the payload must be one of the directory resource types below.
// Trusted keys are this server's own public key (settings.private.x509.publicKey),
// its own ML-DSA provenance key, and the keys listed in
// settings.private.fhir.provenanceTrustedPublicKeys: PEM public keys (RS256)
// or public AKP JWKs (ML-DSA). Each key verifies only its own algorithm family.
// With no trusted key configured, nothing verifies (fail closed).
//
// CommonJS: loaded by the Meteor server bundle and by `node --test`
// (tests/unit/server/lib/provenanceVerification.test.mjs).

const jwt = require('jsonwebtoken');
const tokenSigner = require('./TokenSigner.js');

const PROVENANCE_ALGORITHMS = ['RS256'];

// Resource types a signed Provenance payload may create. These are the
// directory resources this server exchanges with signed provenance; nothing
// else (and no non-FHIR collection) can be written through this path.
const PROVENANCE_PAYLOAD_TYPES = [
  'Organization',
  'Practitioner',
  'PractitionerRole',
  'Location',
  'Endpoint',
  'HealthcareService',
  'OrganizationAffiliation',
  'InsurancePlan',
  'Network'
];

function isPem(value) {
  return typeof value === 'string' && value.includes('-----BEGIN');
}

function isPublicAkpJwk(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value) &&
    value.kty === 'AKP' && tokenSigner.ML_DSA_ALGORITHMS.includes(value.alg) &&
    typeof value.pub === 'string' && value.priv === undefined;
}

// settingsPrivate is Meteor.settings.private (or a look-alike in tests).
// ownMlDsaPublicJwk is the public JWK of this server's ML-DSA provenance key,
// when it has one. Returns PEM strings and public AKP JWKs.
function trustedProvenanceKeys(settingsPrivate, ownMlDsaPublicJwk) {
  const keys = [];
  const jwkIds = [];
  function addJwk(jwk) {
    const id = jwk.alg + '|' + jwk.pub;
    if (!jwkIds.includes(id)) {
      jwkIds.push(id);
      keys.push(jwk);
    }
  }
  const own = settingsPrivate && settingsPrivate.x509 && settingsPrivate.x509.publicKey;
  if (isPem(own)) {
    keys.push(own);
  }
  const configured = settingsPrivate && settingsPrivate.fhir && settingsPrivate.fhir.provenanceTrustedPublicKeys;
  if (Array.isArray(configured)) {
    configured.forEach(function(key) {
      if (isPem(key) && !keys.includes(key)) {
        keys.push(key);
      } else if (isPublicAkpJwk(key)) {
        addJwk(key);
      }
    });
  }
  if (isPublicAkpJwk(ownMlDsaPublicJwk)) {
    addJwk(ownMlDsaPublicJwk);
  }
  return keys;
}

// Returns { verified: true, payload } or { verified: false, reason }.
function verifyProvenanceSignature(provenance, trustedKeys) {
  if (!provenance || typeof provenance !== 'object' || Array.isArray(provenance)) {
    return { verified: false, reason: 'not a Provenance resource' };
  }
  if (provenance.resourceType !== 'Provenance') {
    return { verified: false, reason: 'resourceType is not Provenance' };
  }
  const signature = Array.isArray(provenance.signature) ? provenance.signature[0] : null;
  const token = signature && signature.data;
  if (typeof token !== 'string' || token.split('.').length !== 3) {
    return { verified: false, reason: 'no signature data' };
  }
  if (!Array.isArray(trustedKeys) || trustedKeys.length === 0) {
    return { verified: false, reason: 'no trusted Provenance key is configured' };
  }
  for (const key of trustedKeys) {
    try {
      let payload;
      if (isPem(key)) {
        payload = tokenSigner.verifyJwt(token, key, { algorithms: PROVENANCE_ALGORITHMS });
      } else if (isPublicAkpJwk(key)) {
        // An ML-DSA key verifies only its own parameter set. Trust comes from
        // the key list and the signature, not from the kid the token names.
        const header = tokenSigner.decodeJwt(token, { complete: true }).header;
        if (header.alg !== key.alg) {
          continue;
        }
        const candidate = Object.assign({}, key);
        if (header.kid !== undefined) {
          candidate.kid = header.kid;
        } else {
          delete candidate.kid;
        }
        payload = tokenSigner.verifyJwtWithJwks(token, { keys: [candidate] }, { algorithms: [key.alg] });
      } else {
        continue;
      }
      if (typeof payload === 'string') {
        try { payload = JSON.parse(payload); } catch (error) { /* stays a string, rejected below */ }
      }
      return { verified: true, payload: payload };
    } catch (error) {
      // try the next trusted key
    }
  }
  return { verified: false, reason: 'signature does not verify against a trusted key' };
}

// The compact JWS for a Provenance's signature[0].data, over `record`.
// input: { record, algorithm, rsaPrivateKeyPem, mlDsaKey }
// RS256 (the default) signs with the RSA key exactly as before; an ML-DSA
// algorithm signs with the provenance ML-DSA key and names its kid. Throws
// when the request cannot be met; never signs with another algorithm.
function signProvenanceToken(input) {
  const algorithm = input && input.algorithm;
  const body = JSON.stringify(input && input.record);
  if (typeof body !== 'string') {
    throw new Error('nothing to sign');
  }
  if (tokenSigner.ML_DSA_ALGORITHMS.includes(algorithm)) {
    const key = input.mlDsaKey;
    if (!key || !key.privateKey) {
      throw new Error('no ML-DSA key is available for Provenance signatures');
    }
    if (key.algorithm !== algorithm) {
      throw new Error('the Provenance key is ' + key.algorithm + ', not ' + algorithm);
    }
    return tokenSigner.signJwt(body, key.privateKey, { algorithm: algorithm, keyid: key.kid });
  }
  if (algorithm === 'RS256') {
    if (!input.rsaPrivateKeyPem) {
      throw new Error('no RSA key is available for Provenance signatures');
    }
    return tokenSigner.signJwt(body, input.rsaPrivateKeyPem, { algorithm: 'RS256' });
  }
  throw new Error('unsupported Provenance signature algorithm: ' + String(algorithm));
}

// The resource type a verified payload may be stored as, or null.
function payloadInsertTarget(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return null;
  }
  if (typeof payload.resourceType !== 'string' || !PROVENANCE_PAYLOAD_TYPES.includes(payload.resourceType)) {
    return null;
  }
  if (typeof payload.id !== 'string' || payload.id.length === 0) {
    return null;
  }
  return payload.resourceType;
}

module.exports = {
  PROVENANCE_ALGORITHMS,
  PROVENANCE_PAYLOAD_TYPES,
  trustedProvenanceKeys,
  signProvenanceToken,
  verifyProvenanceSignature,
  payloadInsertTarget
};
