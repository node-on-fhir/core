// tests/unit/server/lib/crlVerification.test.mjs
//
// A revocation list is used only when its signature verifies against the
// certificate authority that issued it. The lists here are built and signed
// in the test; nothing is a real key.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { generateKeyPairSync, createSign } from 'node:crypto';

const require = createRequire(import.meta.url);
const asn1js = require('asn1js');
const forge = require('node-forge');
const { readCrl, serialIsRevoked } = require('../../../../server/lib/crlVerification.js');

const NOW = new Date('2026-12-03T12:00:00Z');
const DAY = 86400000;
const SHA256_RSA = '1.2.840.113549.1.1.11';
const SHA1_RSA = '1.2.840.113549.1.1.5';

function authority(commonName) {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs1', format: 'pem' } });
  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.publicKeyFromPem(pair.publicKey);
  cert.serialNumber = '01';
  cert.validity.notBefore = new Date(NOW.getTime() - DAY);
  cert.validity.notAfter = new Date(NOW.getTime() + 365 * DAY);
  const name = [{ name: 'commonName', value: commonName }];
  cert.setSubject(name);
  cert.setIssuer(name);
  cert.setExtensions([{ name: 'basicConstraints', cA: true, critical: true }]);
  cert.sign(forge.pki.privateKeyFromPem(pair.privateKey), forge.md.sha256.create());
  return { privateKeyPem: pair.privateKey, certificatePem: forge.pki.certificateToPem(cert) };
}

function algorithm(oid) {
  return new asn1js.Sequence({ value: [new asn1js.ObjectIdentifier({ value: oid }), new asn1js.Null()] });
}

// Build and sign a CRL by hand (RFC 5280 section 5.1).
function buildCrl(options) {
  const oid = options.oid || SHA256_RSA;
  const fields = [
    new asn1js.Integer({ value: 1 }),
    algorithm(oid),
    new asn1js.Sequence({ value: [new asn1js.Set({ value: [new asn1js.Sequence({ value: [new asn1js.ObjectIdentifier({ value: '2.5.4.3' }), new asn1js.Utf8String({ value: options.issuerName || 'Test CA' })] })] })] }),
    new asn1js.UTCTime({ valueDate: options.thisUpdate || new Date(NOW.getTime() - DAY) })
  ];
  if (options.nextUpdate !== null) {
    fields.push(new asn1js.UTCTime({ valueDate: options.nextUpdate || new Date(NOW.getTime() + 7 * DAY) }));
  }
  if (options.revoked && options.revoked.length > 0) {
    fields.push(new asn1js.Sequence({
      value: options.revoked.map(function(serialHex) {
        return new asn1js.Sequence({ value: [new asn1js.Integer({ valueHex: Uint8Array.from(Buffer.from(serialHex, 'hex')).buffer }), new asn1js.UTCTime({ valueDate: new Date(NOW.getTime() - DAY) })] });
      })
    }));
  }
  const tbs = new asn1js.Sequence({ value: fields });
  const tbsDer = Buffer.from(tbs.toBER(false));
  const signature = options.signature || createSign(oid === SHA1_RSA ? 'sha1' : 'sha256').update(tbsDer).sign(options.signerKeyPem);
  // Re-parse the TBS so the outer structure embeds exactly the signed bytes.
  const crl = new asn1js.Sequence({ value: [asn1js.fromBER(Uint8Array.from(tbsDer).buffer).result, algorithm(options.outerOid || oid), new asn1js.BitString({ valueHex: Uint8Array.from(signature).buffer })] });
  return Buffer.from(crl.toBER(false));
}

const ca = authority('Test CA');
const otherCa = authority('Other CA');

test('a list signed by the issuing CA is verified and its serial numbers are returned', function() {
  const der = buildCrl({ signerKeyPem: ca.privateKeyPem, revoked: ['0a1b2c', '7f'] });
  const result = readCrl(der, [ca.certificatePem], NOW);
  assert.equal(result.verified, true, result.reason);
  assert.deepEqual(result.revokedSerialNumbers, ['0a1b2c', '7f']);
  assert.equal(result.stale, false);
  assert.ok(result.thisUpdate instanceof Date);
  assert.ok(result.nextUpdate instanceof Date);
});

test('an empty list verifies and revokes nothing', function() {
  const result = readCrl(buildCrl({ signerKeyPem: ca.privateKeyPem }), [ca.certificatePem], NOW);
  assert.equal(result.verified, true, result.reason);
  assert.deepEqual(result.revokedSerialNumbers, []);
});

test('the issuer may be any one of several candidates', function() {
  const der = buildCrl({ signerKeyPem: ca.privateKeyPem, revoked: ['05'] });
  assert.equal(readCrl(der, [otherCa.certificatePem, ca.certificatePem], NOW).verified, true);
});

test('a list signed by someone else is refused', function() {
  const der = buildCrl({ signerKeyPem: otherCa.privateKeyPem, revoked: [] });
  const result = readCrl(der, [ca.certificatePem], NOW);
  assert.equal(result.verified, false);
  assert.equal(result.revokedSerialNumbers, undefined);
  assert.match(result.reason, /signature does not verify/);
});

test('a list altered after signing is refused (a revoked entry removed)', function() {
  const signed = buildCrl({ signerKeyPem: ca.privateKeyPem, revoked: ['0a1b2c'] });
  const altered = Buffer.from(signed);
  const at = altered.indexOf(Buffer.from('0a1b2c', 'hex'));
  assert.notEqual(at, -1);
  altered[at + 2] = 0x2d;
  assert.equal(readCrl(altered, [ca.certificatePem], NOW).verified, false);
});

test('a garbage signature is refused', function() {
  const der = buildCrl({ signerKeyPem: ca.privateKeyPem, signature: Buffer.alloc(256, 7) });
  assert.equal(readCrl(der, [ca.certificatePem], NOW).verified, false);
});

test('SHA-1 signed lists and mismatched algorithm fields are refused', function() {
  const sha1 = buildCrl({ signerKeyPem: ca.privateKeyPem, oid: SHA1_RSA });
  const result = readCrl(sha1, [ca.certificatePem], NOW);
  assert.equal(result.verified, false);
  assert.match(result.reason, /unsupported signature algorithm/);
  const mismatch = buildCrl({ signerKeyPem: ca.privateKeyPem, outerOid: '1.2.840.113549.1.1.12' });
  assert.equal(readCrl(mismatch, [ca.certificatePem], NOW).verified, false);
});

test('a list past its nextUpdate is verified but flagged stale', function() {
  const der = buildCrl({ signerKeyPem: ca.privateKeyPem, thisUpdate: new Date(NOW.getTime() - 30 * DAY), nextUpdate: new Date(NOW.getTime() - DAY) });
  const result = readCrl(der, [ca.certificatePem], NOW);
  assert.equal(result.verified, true, result.reason);
  assert.equal(result.stale, true);
  const noNext = readCrl(buildCrl({ signerKeyPem: ca.privateKeyPem, nextUpdate: null }), [ca.certificatePem], NOW);
  assert.equal(noNext.verified, true, noNext.reason);
  assert.equal(noNext.stale, false);
});

test('missing or unreadable input is refused', function() {
  const der = buildCrl({ signerKeyPem: ca.privateKeyPem });
  assert.equal(readCrl(der, [], NOW).verified, false);
  assert.equal(readCrl(der, ['not a pem'], NOW).verified, false);
  assert.equal(readCrl(der, undefined, NOW).verified, false);
  assert.equal(readCrl(Buffer.from('this is not a CRL'), [ca.certificatePem], NOW).verified, false);
  assert.equal(readCrl(Buffer.alloc(0), [ca.certificatePem], NOW).verified, false);
  assert.equal(readCrl('a string', [ca.certificatePem], NOW).verified, false);
  assert.equal(readCrl(Buffer.concat([der, Buffer.from('trailing')]), [ca.certificatePem], NOW).verified, false);
});

test('serialIsRevoked ignores case and leading zeros', function() {
  assert.equal(serialIsRevoked('0A1B2C', ['0a1b2c']), true);
  assert.equal(serialIsRevoked('a1b2c', ['000a1b2c']), true);
  assert.equal(serialIsRevoked('00a1b2c0', ['0a1b2c']), false);
  assert.equal(serialIsRevoked('7f', ['0a1b2c']), false);
  assert.equal(serialIsRevoked('', ['']), false);
  assert.equal(serialIsRevoked(undefined, ['7f']), false);
  assert.equal(serialIsRevoked('7f', undefined), false);
});
