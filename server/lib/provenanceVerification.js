// server/lib/provenanceVerification.js
//
// Inbound Provenance: decide whether a Provenance resource carries a signature
// this server trusts, and whether the signed payload may be stored.
//
// A Provenance's signature[0].data is a compact JWS (RS256) over the record it
// vouches for. Before this module the server only DECODED that token and
// inserted the payload into whichever collection its resourceType named. Now:
//   - the signature must verify against a trusted public key, and
//   - the payload must be one of the directory resource types below.
// Trusted keys are this server's own public key (settings.private.x509.publicKey)
// plus any PEM public keys listed in settings.private.fhir.provenanceTrustedPublicKeys.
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

// settingsPrivate is Meteor.settings.private (or a look-alike in tests).
function trustedProvenanceKeys(settingsPrivate) {
  const keys = [];
  const own = settingsPrivate && settingsPrivate.x509 && settingsPrivate.x509.publicKey;
  if (isPem(own)) {
    keys.push(own);
  }
  const configured = settingsPrivate && settingsPrivate.fhir && settingsPrivate.fhir.provenanceTrustedPublicKeys;
  if (Array.isArray(configured)) {
    configured.forEach(function(key) {
      if (isPem(key) && !keys.includes(key)) {
        keys.push(key);
      }
    });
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
      let payload = tokenSigner.verifyJwt(token, key, { algorithms: PROVENANCE_ALGORITHMS });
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
  verifyProvenanceSignature,
  payloadInsertTarget
};
