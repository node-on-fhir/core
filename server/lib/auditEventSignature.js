// server/lib/auditEventSignature.js
//
// The tamper-evidence signature on an AuditEvent, over the event's canonical
// subset (a JSON string the audit package builds). Two forms, told apart by
// their shape, so events signed either way keep verifying side by side:
//
//   RS256 (the default, unchanged)
//       signature = base64( RSA-SHA256( canonical ) )
//       key id    = SHA-256 of the RSA key's SPKI, hex
//   ML-DSA-44 / 65 / 87 (when the auditEvent flow is switched)
//       signature = compact JWS made by the token module, whose payload is
//                   the canonical string and whose header names the
//                   algorithm and the key's RFC 9964 thumbprint
//       key id    = that thumbprint
//
// Verifying an ML-DSA signature checks the JWS against a known ML-DSA public
// key AND that its payload is exactly this event's canonical subset, so a
// valid signature cannot be moved from one event to another.
//
// Pure and CommonJS (tests/unit/server/lib/auditEventSignature.test.mjs).

const crypto = require('crypto');
const tokenSigner = require('./TokenSigner.js');

// 'ml-dsa-jws' for a compact JWS whose header names an ML-DSA algorithm,
// otherwise 'rsa-sha256' (the original base64 signature).
function signatureFormat(signature) {
  if (typeof signature === 'string' && signature.split('.').length === 3) {
    try {
      const header = JSON.parse(Buffer.from(signature.split('.')[0], 'base64url').toString('utf8'));
      if (header && tokenSigner.ML_DSA_ALGORITHMS.includes(header.alg)) {
        return 'ml-dsa-jws';
      }
    } catch (headerError) {
      // not a JWS
    }
  }
  return 'rsa-sha256';
}

// input: { canonical, algorithm, rsaPrivateKeyPem, rsaKeyId, mlDsaKey }
// Returns { signature, keyId, algorithm }. Throws when the request cannot be
// met; it never signs with something other than what was asked for.
function signCanonical(input) {
  const canonical = input && input.canonical;
  if (typeof canonical !== 'string' || canonical.length === 0) {
    throw new Error('nothing to sign');
  }
  const algorithm = input.algorithm;

  if (tokenSigner.ML_DSA_ALGORITHMS.includes(algorithm)) {
    const key = input.mlDsaKey;
    if (!key || !key.privateKey) {
      throw new Error('no ML-DSA key is available for AuditEvent signatures');
    }
    if (key.algorithm !== algorithm) {
      throw new Error('the AuditEvent key is ' + key.algorithm + ', not ' + algorithm);
    }
    const signature = tokenSigner.signJwt(canonical, key.privateKey, { algorithm: algorithm, keyid: key.kid });
    return { signature: signature, keyId: key.kid, algorithm: algorithm };
  }

  if (algorithm === 'RS256') {
    if (!input.rsaPrivateKeyPem || !input.rsaKeyId) {
      throw new Error('no RSA key is available for AuditEvent signatures');
    }
    const signature = crypto.sign('sha256', Buffer.from(canonical, 'utf8'), crypto.createPrivateKey(input.rsaPrivateKeyPem)).toString('base64');
    return { signature: signature, keyId: input.rsaKeyId, algorithm: 'RS256' };
  }

  throw new Error('unsupported AuditEvent signature algorithm: ' + String(algorithm));
}

// input: {
//   canonical            this event's canonical subset
//   signature, keyId     as stored on the event
//   resolveRsaPublicKey  function(keyId) -> RSA public KeyObject (throws when unknown)
//   mlDsaPublicJwks      the ML-DSA public keys this server accepts for audit
//                        signatures: the current one and any retired ones
// }
// Returns true or false. Never throws.
function verifyCanonical(input) {
  try {
    const canonical = input && input.canonical;
    const signature = input && input.signature;
    const keyId = input && input.keyId;
    if (typeof canonical !== 'string' || typeof signature !== 'string' || typeof keyId !== 'string' || !signature || !keyId) {
      return false;
    }

    if (signatureFormat(signature) === 'ml-dsa-jws') {
      const header = tokenSigner.decodeJwt(signature, { complete: true }).header;
      if (header.kid !== keyId) {
        return false;
      }
      const known = (Array.isArray(input.mlDsaPublicJwks) ? input.mlDsaPublicJwks : []).filter(function(jwk) { return jwk && jwk.kid === keyId; });
      if (known.length === 0) {
        return false;
      }
      // Throws unless the JWS verifies against the known key.
      tokenSigner.verifyJwtWithJwks(signature, { keys: known }, { algorithms: tokenSigner.ML_DSA_ALGORITHMS });
      // The signed bytes must be exactly this event's canonical subset.
      return Buffer.from(signature.split('.')[1], 'base64url').toString('utf8') === canonical;
    }

    if (typeof input.resolveRsaPublicKey !== 'function') {
      return false;
    }
    return crypto.verify('sha256', Buffer.from(canonical, 'utf8'), input.resolveRsaPublicKey(keyId), Buffer.from(signature, 'base64')) === true;
  } catch (error) {
    return false;
  }
}

module.exports = { signatureFormat, signCanonical, verifyCanonical };
