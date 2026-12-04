// tests/rpc/methods/udapRegistrationTrust.test.mjs
//
// UDAP dynamic client registration: the software statement is signed with a
// key whose certificate travels in the x5c header. That certificate must
// chain to a trust anchor this server is configured with. A certificate the
// caller made up (self-signed, or issued by a "CA" the caller also made up
// and sent along) must not register a client.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { BASE_URL } from '../lib/rpcClient.mjs';

const require = createRequire(import.meta.url);
const forge = require('node-forge');
const jwt = require('jsonwebtoken');

const DAY = 86400000;

function keyPair() {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs1', format: 'pem' } });
  return { pem: pair.privateKey, publicKey: forge.pki.publicKeyFromPem(pair.publicKey), privateKey: forge.pki.privateKeyFromPem(pair.privateKey) };
}

function certificate(commonName, subjectKeys, issuer, options) {
  const cert = forge.pki.createCertificate();
  cert.publicKey = subjectKeys.publicKey;
  cert.serialNumber = randomUUID().replace(/-/g, '').slice(0, 16);
  cert.validity.notBefore = new Date(Date.now() - DAY);
  cert.validity.notAfter = new Date(Date.now() + 30 * DAY);
  const subject = [{ name: 'commonName', value: commonName }];
  cert.setSubject(subject);
  cert.setIssuer(issuer ? issuer.subject : subject);
  const extensions = [];
  if (options && options.ca) { extensions.push({ name: 'basicConstraints', cA: true, critical: true }); }
  if (options && options.uri) { extensions.push({ name: 'subjectAltName', altNames: [{ type: 6, value: options.uri }] }); }
  cert.setExtensions(extensions);
  cert.sign(issuer ? issuer.keys.privateKey : subjectKeys.privateKey, forge.md.sha256.create());
  return { subject: subject, keys: subjectKeys, x5c: forge.util.encode64(forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes()) };
}

function softwareStatement(clientUri, signingKeyPem, x5c) {
  const now = Math.floor(Date.now() / 1000);
  return jwt.sign({
    iss: clientUri,
    sub: clientUri,
    aud: BASE_URL + '/oauth/registration',
    iat: now - 5,
    exp: now + 240,
    jti: randomUUID(),
    client_name: 'rpc-test-udap-untrusted-client',
    redirect_uris: ['https://rpc-test.example/cb'],
    contacts: ['mailto:rpc-test@example.org'],
    logo_uri: 'https://rpc-test.example/logo.png',
    grant_types: ['authorization_code'],
    response_types: ['code'],
    token_endpoint_auth_method: 'private_key_jwt',
    scope: 'system/Patient.read'
  }, signingKeyPem, { algorithm: 'RS256', header: { x5c: x5c } });
}

async function register(statement) {
  const response = await fetch(BASE_URL + '/oauth/registration', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ software_statement: statement, certifications: [], udap: '1' })
  });
  const json = await response.json().catch(function() { return {}; });
  return { status: response.status, json: json };
}

function assertNotRegistered(result) {
  assert.ok(result.status >= 400 && result.status < 500, 'expected a refusal, got ' + result.status + ' ' + JSON.stringify(result.json).slice(0, 200));
  assert.equal(result.json.client_id, undefined);
  assert.equal(result.json.verified, undefined);
}

test('UDAP registration refuses a certificate that does not chain to a trust anchor', async function(t) {
  await t.test('self-signed client certificate', async function() {
    const clientUri = 'https://rpc-test-udap-' + randomUUID() + '.example/udap';
    const keys = keyPair();
    const selfSigned = certificate(clientUri, keys, null, { uri: clientUri });
    const result = await register(softwareStatement(clientUri, keys.pem, [selfSigned.x5c]));
    assertNotRegistered(result);
    assert.equal(result.json.error, 'unapproved_software_statement');
    assert.equal(result.json.description, 'untrusted client certificate');
  });

  await t.test('certificate issued by a made-up CA that is sent along in x5c', async function() {
    const clientUri = 'https://rpc-test-udap-' + randomUUID() + '.example/udap';
    const caKeys = keyPair();
    const fakeCa = certificate('rpc-test made-up CA', caKeys, null, { ca: true });
    const keys = keyPair();
    const leaf = certificate(clientUri, keys, fakeCa, { uri: clientUri });
    const result = await register(softwareStatement(clientUri, keys.pem, [leaf.x5c, fakeCa.x5c]));
    assertNotRegistered(result);
    assert.equal(result.json.description, 'untrusted client certificate');
  });

  await t.test('sending the same made-up CA twice does not make it trusted', async function() {
    const clientUri = 'https://rpc-test-udap-' + randomUUID() + '.example/udap';
    const caKeys = keyPair();
    const fakeCa = certificate('rpc-test made-up CA 2', caKeys, null, { ca: true });
    const keys = keyPair();
    const leaf = certificate(clientUri, keys, fakeCa, { uri: clientUri });
    await register(softwareStatement(clientUri, keys.pem, [leaf.x5c, fakeCa.x5c]));
    const second = await register(softwareStatement(clientUri, keys.pem, [leaf.x5c]));
    assertNotRegistered(second);
  });
});
