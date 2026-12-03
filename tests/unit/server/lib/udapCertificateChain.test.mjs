// tests/unit/server/lib/udapCertificateChain.test.mjs
//
// UDAP client certificate chains: anchors from settings (the bundled test CA
// only outside production), a per-validation trust store, chain verification
// and the subjectAltName / iss match. All keys and certificates here are
// generated for the test run, except the two public EMR Direct TEST CA
// certificates that ship in private/udap_testing_certs.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { generateKeyPairSync } from 'node:crypto';

const require = createRequire(import.meta.url);
const forge = require('node-forge');
const { resolveTrustAnchors, certificateFromX5cEntry, subjectAltNameUris, validateClientChain } = require('../../../../server/lib/udapCertificateChain.js');

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const NOW = new Date();
const DAY = 86400000;

function keys() {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs1', format: 'pem' } });
  return { publicKey: forge.pki.publicKeyFromPem(pair.publicKey), privateKey: forge.pki.privateKeyFromPem(pair.privateKey) };
}

let serial = 1;
function issue(options) {
  const subjectKeys = options.keys || keys();
  const certificate = forge.pki.createCertificate();
  certificate.publicKey = subjectKeys.publicKey;
  certificate.serialNumber = (serial++).toString(16).padStart(2, '0');
  certificate.validity.notBefore = options.notBefore || new Date(NOW.getTime() - DAY);
  certificate.validity.notAfter = options.notAfter || new Date(NOW.getTime() + 30 * DAY);
  const subject = [{ name: 'commonName', value: options.commonName }];
  certificate.setSubject(subject);
  certificate.setIssuer(options.issuer ? options.issuer.certificate.subject.attributes : subject);
  const extensions = [];
  if (options.ca) {
    extensions.push({ name: 'basicConstraints', cA: true, critical: true });
    extensions.push({ name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true });
  }
  if (options.uris) {
    extensions.push({ name: 'subjectAltName', altNames: options.uris.map(function(uri) { return { type: 6, value: uri }; }) });
  }
  certificate.setExtensions(extensions);
  certificate.sign(options.issuer ? options.issuer.keys.privateKey : subjectKeys.privateKey, forge.md.sha256.create());
  // `certificate` is what the server would hold: parsed from the encoded
  // bytes, as certificates arrive from x5c or from a fetch. `built` (with its
  // subject name) is kept for issuing children.
  const pem = forge.pki.certificateToPem(certificate);
  return { certificate: forge.pki.certificateFromPem(pem), built: certificate, keys: subjectKeys, pem: pem };
}
function x5cEntry(issued) {
  return forge.util.encode64(forge.asn1.toDer(forge.pki.certificateToAsn1(issued.certificate)).getBytes());
}

const CLIENT_URI = 'https://client.example.org/udap';
const root = issue({ commonName: 'Test Root CA', ca: true });
const intermediate = issue({ commonName: 'Test Sub CA', ca: true, issuer: root });
const leaf = issue({ commonName: CLIENT_URI, issuer: intermediate, uris: [CLIENT_URI, 'https://client.example.org/other'] });
const otherRoot = issue({ commonName: 'Unrelated Root CA', ca: true });
const selfSigned = issue({ commonName: CLIENT_URI, uris: [CLIENT_URI] });

test('resolveTrustAnchors', async function(t) {
  const bundled = '-----BEGIN CERTIFICATE-----\nBUNDLED\n-----END CERTIFICATE-----';

  await t.test('configured anchors are used, in any environment', function() {
    assert.deepEqual(resolveTrustAnchors({ configuredPems: [root.pem], bundledTestCaPem: bundled, isProduction: true }), { anchors: [root.pem], source: 'settings' });
    assert.deepEqual(resolveTrustAnchors({ configuredPems: [root.pem, 'junk', 7], bundledTestCaPem: bundled, isProduction: false }), { anchors: [root.pem], source: 'settings' });
  });

  await t.test('outside production, an empty list falls back to the bundled test CA', function() {
    assert.deepEqual(resolveTrustAnchors({ configuredPems: [], bundledTestCaPem: bundled, isProduction: false }), { anchors: [bundled], source: 'bundled-test-ca' });
    assert.equal(resolveTrustAnchors({ bundledTestCaPem: bundled }).source, 'bundled-test-ca');
  });

  await t.test('in production, an empty list means no anchors', function() {
    assert.deepEqual(resolveTrustAnchors({ configuredPems: [], bundledTestCaPem: bundled, isProduction: true }), { anchors: [], source: 'none' });
    assert.deepEqual(resolveTrustAnchors({ configuredPems: 'not-a-list', bundledTestCaPem: bundled, isProduction: true }), { anchors: [], source: 'none' });
  });

  await t.test('nothing at all means no anchors', function() {
    assert.deepEqual(resolveTrustAnchors(undefined), { anchors: [], source: 'none' });
  });
});

test('a chain to a configured anchor is accepted', async function(t) {
  await t.test('intermediate carried in x5c', function() {
    const result = validateClientChain({ x5c: [x5cEntry(leaf), x5cEntry(intermediate)], anchors: [root.pem], iss: CLIENT_URI, now: NOW });
    assert.equal(result.valid, true, result.reason);
    assert.deepEqual(result.subjectAltNameUris, [CLIENT_URI, 'https://client.example.org/other']);
  });

  await t.test('intermediate fetched separately', function() {
    const result = validateClientChain({ x5c: [x5cEntry(leaf)], intermediates: [intermediate.certificate], anchors: [root.pem], iss: CLIENT_URI, now: NOW });
    assert.equal(result.valid, true, result.reason);
  });

  await t.test('leaf already parsed, PEM x5c entries, anchor repeated in the chain', function() {
    assert.equal(validateClientChain({ leaf: leaf.certificate, intermediates: [intermediate.certificate, root.certificate], anchors: [root.pem], iss: CLIENT_URI, now: NOW }).valid, true);
    assert.equal(validateClientChain({ x5c: [leaf.pem, intermediate.pem], anchors: [root.pem], iss: CLIENT_URI, now: NOW }).valid, true);
  });

  await t.test('the intermediate itself may be the configured anchor', function() {
    assert.equal(validateClientChain({ x5c: [x5cEntry(leaf)], anchors: [intermediate.pem], iss: CLIENT_URI, now: NOW }).valid, true);
  });
});

test('untrusted chains are refused', async function(t) {
  await t.test('a self-signed client certificate', function() {
    const result = validateClientChain({ x5c: [x5cEntry(selfSigned)], anchors: [root.pem], iss: CLIENT_URI, now: NOW });
    assert.equal(result.valid, false);
    assert.match(result.reason, /trust anchor/);
  });

  await t.test('a self-signed certificate that brings its own "CA" along', function() {
    const fakeLeaf = issue({ commonName: CLIENT_URI, issuer: otherRoot, uris: [CLIENT_URI] });
    assert.equal(validateClientChain({ x5c: [x5cEntry(fakeLeaf), x5cEntry(otherRoot)], anchors: [root.pem], iss: CLIENT_URI, now: NOW }).valid, false);
    assert.equal(validateClientChain({ x5c: [x5cEntry(fakeLeaf)], intermediates: [otherRoot.certificate], anchors: [root.pem], iss: CLIENT_URI, now: NOW }).valid, false);
  });

  await t.test('a missing intermediate', function() {
    assert.equal(validateClientChain({ x5c: [x5cEntry(leaf)], anchors: [root.pem], iss: CLIENT_URI, now: NOW }).valid, false);
  });

  await t.test('an expired or not-yet-valid leaf', function() {
    const expired = issue({ commonName: CLIENT_URI, issuer: intermediate, uris: [CLIENT_URI], notBefore: new Date(NOW.getTime() - 10 * DAY), notAfter: new Date(NOW.getTime() - DAY) });
    const future = issue({ commonName: CLIENT_URI, issuer: intermediate, uris: [CLIENT_URI], notBefore: new Date(NOW.getTime() + DAY), notAfter: new Date(NOW.getTime() + 10 * DAY) });
    assert.equal(validateClientChain({ x5c: [x5cEntry(expired), x5cEntry(intermediate)], anchors: [root.pem], iss: CLIENT_URI, now: NOW }).valid, false);
    assert.equal(validateClientChain({ x5c: [x5cEntry(future), x5cEntry(intermediate)], anchors: [root.pem], iss: CLIENT_URI, now: NOW }).valid, false);
  });

  await t.test('a leaf signed by a certificate that is not a CA', function() {
    const notACa = issue({ commonName: 'Just a client', issuer: intermediate });
    const child = issue({ commonName: CLIENT_URI, issuer: notACa, uris: [CLIENT_URI] });
    assert.equal(validateClientChain({ x5c: [x5cEntry(child), x5cEntry(notACa), x5cEntry(intermediate)], anchors: [root.pem], iss: CLIENT_URI, now: NOW }).valid, false);
  });

  await t.test('a trust anchor presented as the client certificate', function() {
    assert.equal(validateClientChain({ x5c: [x5cEntry(root)], anchors: [root.pem], iss: 'Test Root CA', now: NOW }).valid, false);
  });

  await t.test('no anchors: everything is refused (production with nothing configured)', function() {
    const result = validateClientChain({ x5c: [x5cEntry(leaf), x5cEntry(intermediate)], anchors: [], iss: CLIENT_URI, now: NOW });
    assert.equal(result.valid, false);
    assert.match(result.reason, /no trust anchors/);
  });

  await t.test('unparseable input', function() {
    assert.equal(validateClientChain({ x5c: ['not base64 der'], anchors: [root.pem], iss: CLIENT_URI }).valid, false);
    assert.equal(validateClientChain({ x5c: [], anchors: [root.pem], iss: CLIENT_URI }).valid, false);
    assert.equal(validateClientChain({ x5c: [{ $ne: null }], anchors: [root.pem], iss: CLIENT_URI }).valid, false);
    assert.equal(validateClientChain({ x5c: [x5cEntry(leaf)], anchors: ['-----BEGIN CERTIFICATE-----\nnope\n-----END CERTIFICATE-----'], iss: CLIENT_URI }).valid, false);
  });
});

test('one request cannot add trust for the next', function() {
  // Validate a chain that carries an unrelated root, then a certificate
  // issued by that root: it must still be refused.
  const strayLeaf = issue({ commonName: 'https://stray.example/udap', issuer: otherRoot, uris: ['https://stray.example/udap'] });
  validateClientChain({ x5c: [x5cEntry(leaf), x5cEntry(intermediate), x5cEntry(otherRoot)], anchors: [root.pem], iss: CLIENT_URI, now: NOW });
  validateClientChain({ x5c: [x5cEntry(strayLeaf), x5cEntry(otherRoot)], anchors: [root.pem], iss: 'https://stray.example/udap', now: NOW });
  assert.equal(validateClientChain({ x5c: [x5cEntry(strayLeaf)], anchors: [root.pem], iss: 'https://stray.example/udap', now: NOW }).valid, false);
});

test('iss must be one of the subjectAltName URIs', function() {
  const chain = { x5c: [x5cEntry(leaf), x5cEntry(intermediate)], anchors: [root.pem], now: NOW };
  assert.equal(validateClientChain(Object.assign({ iss: 'https://client.example.org/other' }, chain)).valid, true);
  assert.equal(validateClientChain(Object.assign({ iss: 'https://someone-else.example/udap' }, chain)).valid, false);
  assert.equal(validateClientChain(Object.assign({ iss: CLIENT_URI + '/' }, chain)).valid, false);
  assert.equal(validateClientChain(Object.assign({ iss: undefined }, chain)).valid, false);
  // a certificate with no URI names is left to the caller's other checks
  const noSan = issue({ commonName: 'legacy-client', issuer: intermediate });
  assert.equal(validateClientChain({ x5c: [x5cEntry(noSan), x5cEntry(intermediate)], anchors: [root.pem], iss: 'legacy-client', now: NOW }).valid, true);
});

test('helpers', function() {
  assert.deepEqual(subjectAltNameUris(leaf.certificate), [CLIENT_URI, 'https://client.example.org/other']);
  assert.deepEqual(subjectAltNameUris(root.certificate), []);
  assert.equal(certificateFromX5cEntry(x5cEntry(leaf)).serialNumber, leaf.certificate.serialNumber);
  assert.throws(function() { certificateFromX5cEntry(''); });
});

test('the bundled EMR Direct test certificates: the client sub-CA chains to the test CA', function() {
  const testCa = fs.readFileSync(path.join(repoRoot, 'private/udap_testing_certs/EMRDirectTestCA.crt'), 'utf8');
  // The sub-CA file is DER, the CA file is PEM.
  const subCaDer = fs.readFileSync(path.join(repoRoot, 'private/udap_testing_certs/EMRDirectTestClientSubCA.crt'));
  const subCa = forge.pki.certificateFromAsn1(forge.asn1.fromDer(subCaDer.toString('binary')));
  const caStore = forge.pki.createCaStore([testCa]);
  // Checked at a date inside the sub-CA's validity so the test does not start
  // failing when the certificate expires.
  const insideValidity = new Date(subCa.validity.notBefore.getTime() + DAY);
  assert.equal(forge.pki.verifyCertificateChain(caStore, [subCa], { validityCheckDate: insideValidity }), true);
  // and it is NOT trusted against an unrelated anchor
  assert.throws(function() { forge.pki.verifyCertificateChain(forge.pki.createCaStore([root.pem]), [subCa], { validityCheckDate: insideValidity }); });
});
