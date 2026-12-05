// tests/unit/server/lib/certificateJwk.test.mjs
//
// The JWK shown for the server certificate is that certificate's RSA public
// key, in base64url, and nothing private.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createPublicKey, X509Certificate } from 'node:crypto';

const require = createRequire(import.meta.url);
const forge = require('node-forge');
const { rsaJwkFromCertificatePem } = require('../../../../server/lib/certificateJwk.js');

function selfSigned(keys) {
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = '01';
  cert.validity.notBefore = new Date(Date.now() - 60000);
  cert.validity.notAfter = new Date(Date.now() + 3600000);
  const subject = [{ name: 'commonName', value: 'certificate-jwk.test' }];
  cert.setSubject(subject);
  cert.setIssuer(subject);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  return forge.pki.certificateToPem(cert);
}

const keys = forge.pki.rsa.generateKeyPair({ bits: 2048, e: 0x10001 });
const pem = selfSigned(keys);

test('the JWK is the certificate RSA public key', function() {
  const jwk = rsaJwkFromCertificatePem(pem, 'key-1');
  assert.deepEqual(Object.keys(jwk).sort(), ['alg', 'e', 'kid', 'kty', 'n', 'use']);
  assert.equal(jwk.kty, 'RSA');
  assert.equal(jwk.alg, 'RS256');
  assert.equal(jwk.use, 'sig');
  assert.equal(jwk.kid, 'key-1');
  assert.equal(jwk.e, 'AQAB');
  assert.match(jwk.n, /^[A-Za-z0-9_-]+$/);
  // importing the JWK gives back the certificate's own key
  const fromJwk = createPublicKey({ key: { kty: jwk.kty, n: jwk.n, e: jwk.e }, format: 'jwk' });
  assert.ok(fromJwk.equals(new X509Certificate(pem).publicKey));
});

test('a PEM with escaped line breaks, as settings files carry it, is read', function() {
  const escaped = pem.trim().replace(/\r?\n/g, '\\r\\n');
  assert.equal(rsaJwkFromCertificatePem(escaped, 'k').n, rsaJwkFromCertificatePem(pem, 'k').n);
});

test('a missing or unreadable certificate throws', function() {
  assert.throws(function() { rsaJwkFromCertificatePem('', 'k'); }, /no certificate/);
  assert.throws(function() { rsaJwkFromCertificatePem(undefined, 'k'); }, /no certificate/);
  assert.throws(function() { rsaJwkFromCertificatePem('not a certificate', 'k'); });
});
