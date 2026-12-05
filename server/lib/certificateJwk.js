// server/lib/certificateJwk.js
//
// The public JWK of an X.509 certificate's RSA key, for display on the
// server-configuration and UDAP registration pages. Only public members are
// returned (RFC 7518 section 6.3.1: n and e, base64url, no padding).
//
// Pure and CommonJS (tests/unit/server/lib/certificateJwk.test.mjs).

const { X509Certificate } = require('crypto');

// Settings files sometimes carry the PEM with literal "\r\n" sequences.
function normalizePem(pem) {
  return pem.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n').replace(/\r\n?/g, '\n').trim();
}

// Returns { kty, use, kid, alg, n, e }. Throws when the PEM is not a
// certificate or its key is not RSA.
function rsaJwkFromCertificatePem(certificatePem, kid) {
  if (typeof certificatePem !== 'string' || certificatePem.trim().length === 0) {
    throw new Error('no certificate was given');
  }
  const publicKey = new X509Certificate(normalizePem(certificatePem)).publicKey;
  if (publicKey.asymmetricKeyType !== 'rsa') {
    throw new Error('the certificate key is ' + publicKey.asymmetricKeyType + ', not RSA');
  }
  const exported = publicKey.export({ format: 'jwk' });
  return { kty: 'RSA', use: 'sig', kid: kid, alg: 'RS256', n: exported.n, e: exported.e };
}

module.exports = { rsaJwkFromCertificatePem };
