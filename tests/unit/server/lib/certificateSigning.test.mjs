// tests/unit/server/lib/certificateSigning.test.mjs
//
// Certificates this server generates are signed with SHA-256, never forge's
// SHA-1 default.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { generateKeyPairSync, X509Certificate } from 'node:crypto';

const require = createRequire(import.meta.url);
const forge = require('node-forge');
const { SIGNATURE_ALGORITHM_OID, signCertificateSha256 } = require('../../../../server/lib/certificateSigning.js');

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

function unsignedCertificate() {
  const pair = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' }
  });
  const privateKey = forge.pki.privateKeyFromPem(pair.privateKey);
  const certificate = forge.pki.createCertificate();
  certificate.publicKey = forge.pki.publicKeyFromPem(pair.publicKey);
  certificate.serialNumber = '01';
  certificate.validity.notBefore = new Date();
  certificate.validity.notAfter = new Date(Date.now() + 86400000);
  const attributes = [{ name: 'commonName', value: 'example.org' }];
  certificate.setSubject(attributes);
  certificate.setIssuer(attributes);
  return { certificate, privateKey, publicKeyPem: pair.publicKey };
}

test('signCertificateSha256 signs with sha256WithRSAEncryption', function() {
  const { certificate, privateKey, publicKeyPem } = unsignedCertificate();
  signCertificateSha256(certificate, privateKey);

  assert.equal(SIGNATURE_ALGORITHM_OID, '1.2.840.113549.1.1.11');
  assert.equal(certificate.siginfo.algorithmOid, SIGNATURE_ALGORITHM_OID);
  assert.equal(certificate.signatureOid, SIGNATURE_ALGORITHM_OID);

  // An independent parser agrees, and the signature verifies.
  const parsed = new X509Certificate(forge.pki.certificateToPem(certificate));
  assert.equal(parsed.verify(parsed.publicKey), true);
  assert.equal(parsed.publicKey.export({ type: 'spki', format: 'pem' }).trim(), publicKeyPem.trim());
});

test('forge on its own would have used SHA-1 (the reason this helper exists)', function() {
  const { certificate, privateKey } = unsignedCertificate();
  certificate.sign(privateKey);
  assert.equal(certificate.siginfo.algorithmOid, forge.pki.oids.sha1WithRSAEncryption);
});

test('missing arguments are refused', function() {
  const { certificate, privateKey } = unsignedCertificate();
  assert.throws(function() { signCertificateSha256(null, privateKey); });
  assert.throws(function() { signCertificateSha256(certificate, undefined); });
});

test('no certificate in server code is signed with the one-argument (SHA-1) form', function() {
  const files = ['imports/lib/UdapMethods.js', 'npmPackages/provider-directory/server/methods.js', 'imports/ui/GettingStartedPage.jsx', 'imports/ui-vault-server/ServerConfigurationPage.jsx', 'imports/ui-vault-server/UdapRegistrationPage.jsx'];
  const offenders = [];
  for (const file of files) {
    const lines = fs.readFileSync(path.join(repoRoot, file), 'utf8').split('\n');
    lines.forEach(function(line, index) {
      if (line.trim().startsWith('//')) { return; }
      if (/\bcert(ificate)?\.sign\(\s*[A-Za-z_.]+\s*\)/.test(line)) {
        offenders.push(file + ':' + (index + 1));
      }
    });
  }
  assert.deepEqual(offenders, []);
});
