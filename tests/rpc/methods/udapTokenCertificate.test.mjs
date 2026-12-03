// tests/rpc/methods/udapTokenCertificate.test.mjs
//
// Token endpoint, authorization_code grant, client_assertion with an x5c
// header (the UDAP form). The assertion used to be verified against whatever
// certificate its own header carried, so anyone holding an authorization code
// could authenticate as the client with a certificate they made themselves,
// even for a client registered with its own keys (private_key_jwt + jwks).
// The certificate must now be the one the client registered with, or chain to
// a trust anchor and name the registered client.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { BASE_URL } from '../lib/rpcClient.mjs';
import { approveAtPicker } from '../lib/oauthCode.mjs';

const require = createRequire(import.meta.url);
const forge = require('node-forge');
const jwt = require('jsonwebtoken');

const REDIRECT_URI = 'https://rpc-test.example/cb';
const ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';

function selfSignedX5c(commonName, uri) {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs1', format: 'pem' } });
  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.publicKeyFromPem(pair.publicKey);
  cert.serialNumber = randomUUID().replace(/-/g, '').slice(0, 16);
  cert.validity.notBefore = new Date(Date.now() - 86400000);
  cert.validity.notAfter = new Date(Date.now() + 30 * 86400000);
  const subject = [{ name: 'commonName', value: commonName }];
  cert.setSubject(subject);
  cert.setIssuer(subject);
  cert.setExtensions([{ name: 'subjectAltName', altNames: [{ type: 6, value: uri }] }]);
  cert.sign(forge.pki.privateKeyFromPem(pair.privateKey), forge.md.sha256.create());
  return { privateKeyPem: pair.privateKey, x5c: forge.util.encode64(forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes()) };
}

test('an x5c client_assertion with a made-up certificate does not authenticate a registered client', async function(t) {
  // A client registered with its own key set.
  const clientKey = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const kid = 'rpc-test-key-' + randomUUID();
  const registration = await fetch(BASE_URL + '/oauth/registration', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'rpc-test-udap-token-client',
      redirect_uris: [REDIRECT_URI],
      grant_types: ['authorization_code'],
      response_types: ['code'],
      token_endpoint_auth_method: 'private_key_jwt',
      jwks: { keys: [Object.assign(clientKey.publicKey.export({ format: 'jwk' }), { kid: kid, alg: 'RS384', use: 'sig' })] }
    })
  });
  assert.equal(registration.status, 201);
  const client = await registration.json();
  const code = await approveAtPicker(client.client_id, REDIRECT_URI);
  assert.ok(code);

  async function exchange(assertion) {
    const response = await fetch(BASE_URL + '/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code: code, redirect_uri: REDIRECT_URI, client_assertion_type: ASSERTION_TYPE, client_assertion: assertion })
    });
    const json = await response.json().catch(function() { return {}; });
    return { status: response.status, json: json };
  }

  await t.test('self-signed certificate in x5c, assertion signed with its key: refused, no token', async function() {
    const forged = selfSignedX5c(client.client_id, 'https://attacker.example/udap');
    const now = Math.floor(Date.now() / 1000);
    const assertion = jwt.sign(
      { iss: client.client_id, sub: client.client_id, aud: BASE_URL + '/oauth/token', jti: randomUUID(), iat: now, exp: now + 120 },
      forged.privateKeyPem,
      { algorithm: 'RS256', header: { x5c: [forged.x5c] } }
    );
    const result = await exchange(assertion);
    assert.equal(result.json.access_token, undefined, 'a token was issued to a made-up certificate');
    assert.ok(result.status === 400 || result.status === 401, 'got ' + result.status);
  });

  await t.test('the client\'s real key still works afterwards (nothing was consumed)', async function() {
    const now = Math.floor(Date.now() / 1000);
    const assertion = jwt.sign(
      { iss: client.client_id, sub: client.client_id, aud: BASE_URL + '/oauth/token', jti: randomUUID(), iat: now, exp: now + 120 },
      clientKey.privateKey.export({ type: 'pkcs8', format: 'pem' }),
      { algorithm: 'RS384', keyid: kid }
    );
    const result = await exchange(assertion);
    assert.equal(result.status, 200);
    assert.equal(typeof result.json.access_token, 'string');
  });
});
