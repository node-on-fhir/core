// server/lib/certificateSigning.js
//
// Sign an X.509 certificate built with node-forge. forge's cert.sign(key)
// defaults to SHA-1, which no relying party should accept for a signature
// any more; certificates this server generates are signed with SHA-256.
//
// CommonJS: loaded by the Meteor server bundle and by `node --test`
// (tests/unit/server/lib/certificateSigning.test.mjs).

const forge = require('node-forge');

const SIGNATURE_ALGORITHM_OID = forge.pki.oids.sha256WithRSAEncryption;

// Signs `certificate` in place with `privateKey` (a forge private key) using
// SHA-256, and returns it.
function signCertificateSha256(certificate, privateKey) {
  if (!certificate || typeof certificate.sign !== 'function') {
    throw new Error('signCertificateSha256 needs a forge certificate');
  }
  if (!privateKey) {
    throw new Error('signCertificateSha256 needs a private key');
  }
  certificate.sign(privateKey, forge.md.sha256.create());
  return certificate;
}

module.exports = { SIGNATURE_ALGORITHM_OID, signCertificateSha256 };
