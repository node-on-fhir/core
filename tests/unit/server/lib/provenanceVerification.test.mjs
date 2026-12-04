// tests/unit/server/lib/provenanceVerification.test.mjs
//
// Inbound Provenance is acted on only when its signature verifies against a
// trusted key, and its payload only when it is a directory resource.
// Keys are generated for the test run; nothing here is a real key.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { generateKeyPairSync } from 'node:crypto';

const require = createRequire(import.meta.url);
const jwt = require('jsonwebtoken');
const {
  PROVENANCE_PAYLOAD_TYPES,
  trustedProvenanceKeys,
  verifyProvenanceSignature,
  payloadInsertTarget
} = require('../../../../server/lib/provenanceVerification.js');

function keyPair() {
  return generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  });
}

const server = keyPair();
const partner = keyPair();
const attacker = keyPair();

const ORGANIZATION = { resourceType: 'Organization', id: 'org-1', name: 'Example Clinic' };

function provenanceFor(record, privateKey, options) {
  // Same shape the server's own signer produces: a JSON string payload.
  const token = jwt.sign(JSON.stringify(record), privateKey, options || { algorithm: 'RS256' });
  return { resourceType: 'Provenance', target: [{ reference: record.id }], signature: [{ data: token }] };
}

test('trustedProvenanceKeys', async function(t) {
  await t.test('own key plus configured keys, without duplicates', function() {
    const keys = trustedProvenanceKeys({
      x509: { publicKey: server.publicKey },
      fhir: { provenanceTrustedPublicKeys: [partner.publicKey, server.publicKey, 'not a pem', 7] }
    });
    assert.deepEqual(keys, [server.publicKey, partner.publicKey]);
  });

  await t.test('nothing configured means no keys', function() {
    assert.deepEqual(trustedProvenanceKeys(undefined), []);
    assert.deepEqual(trustedProvenanceKeys({}), []);
    assert.deepEqual(trustedProvenanceKeys({ x509: { publicKey: '' }, fhir: { provenanceTrustedPublicKeys: 'x' } }), []);
  });
});

test('verifyProvenanceSignature', async function(t) {
  const trusted = [server.publicKey, partner.publicKey];

  await t.test('signed by this server verifies and returns the payload', function() {
    const result = verifyProvenanceSignature(provenanceFor(ORGANIZATION, server.privateKey), trusted);
    assert.equal(result.verified, true);
    assert.deepEqual(result.payload, ORGANIZATION);
  });

  await t.test('signed by a configured partner verifies', function() {
    assert.equal(verifyProvenanceSignature(provenanceFor(ORGANIZATION, partner.privateKey), trusted).verified, true);
  });

  await t.test('signed by an unknown key is refused', function() {
    const result = verifyProvenanceSignature(provenanceFor(ORGANIZATION, attacker.privateKey), trusted);
    assert.equal(result.verified, false);
    assert.equal(result.payload, undefined);
  });

  await t.test('a tampered payload is refused', function() {
    const provenance = provenanceFor(ORGANIZATION, server.privateKey);
    const parts = provenance.signature[0].data.split('.');
    parts[1] = Buffer.from(JSON.stringify({ resourceType: 'Organization', id: 'org-1', name: 'Evil Clinic' })).toString('base64url');
    provenance.signature[0].data = parts.join('.');
    assert.equal(verifyProvenanceSignature(provenance, trusted).verified, false);
  });

  await t.test('an unsigned token (alg none) is refused', function() {
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const body = Buffer.from(JSON.stringify(ORGANIZATION)).toString('base64url');
    const provenance = { resourceType: 'Provenance', signature: [{ data: header + '.' + body + '.' }] };
    assert.equal(verifyProvenanceSignature(provenance, trusted).verified, false);
  });

  await t.test('an HS256 token keyed with the public key is refused', function() {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const body = Buffer.from(JSON.stringify(ORGANIZATION)).toString('base64url');
    const crypto = require('node:crypto');
    const mac = crypto.createHmac('sha256', server.publicKey).update(header + '.' + body).digest('base64url');
    const provenance = { resourceType: 'Provenance', signature: [{ data: header + '.' + body + '.' + mac }] };
    assert.equal(verifyProvenanceSignature(provenance, trusted).verified, false);
  });

  await t.test('no trusted key fails closed', function() {
    const provenance = provenanceFor(ORGANIZATION, server.privateKey);
    assert.equal(verifyProvenanceSignature(provenance, []).verified, false);
    assert.equal(verifyProvenanceSignature(provenance, undefined).verified, false);
  });

  await t.test('missing or malformed input is refused', function() {
    assert.equal(verifyProvenanceSignature(undefined, trusted).verified, false);
    assert.equal(verifyProvenanceSignature([], trusted).verified, false);
    assert.equal(verifyProvenanceSignature({ resourceType: 'Patient' }, trusted).verified, false);
    assert.equal(verifyProvenanceSignature({ resourceType: 'Provenance' }, trusted).verified, false);
    assert.equal(verifyProvenanceSignature({ resourceType: 'Provenance', signature: [{ data: 'not-a-jwt' }] }, trusted).verified, false);
    assert.equal(verifyProvenanceSignature({ resourceType: 'Provenance', signature: [{ data: { $ne: null } }] }, trusted).verified, false);
  });
});

test('payloadInsertTarget', async function(t) {
  await t.test('directory resources are accepted', function() {
    assert.equal(payloadInsertTarget(ORGANIZATION), 'Organization');
    for (const type of PROVENANCE_PAYLOAD_TYPES) {
      assert.equal(payloadInsertTarget({ resourceType: type, id: 'x' }), type);
    }
  });

  await t.test('other collections are refused even when signed', function() {
    for (const type of ['OAuthClient', 'User', 'Patient', 'Provenance', 'AuditEvent', 'ServerConfiguration', '__proto__', 'constructor']) {
      assert.equal(payloadInsertTarget({ resourceType: type, id: 'x' }), null, type);
    }
  });

  await t.test('a payload without a usable id or type is refused', function() {
    assert.equal(payloadInsertTarget({ resourceType: 'Organization' }), null);
    assert.equal(payloadInsertTarget({ resourceType: 'Organization', id: { $ne: null } }), null);
    assert.equal(payloadInsertTarget({ id: 'x' }), null);
    assert.equal(payloadInsertTarget('{"resourceType":"Organization","id":"x"}'), null);
    assert.equal(payloadInsertTarget([ORGANIZATION]), null);
    assert.equal(payloadInsertTarget(null), null);
  });
});
