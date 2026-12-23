// tests/rpc/methods/oauthClientsPublication.test.mjs
//
// The "OAuthClients" publication, over a real DDP connection:
//   - signed out: nothing
//   - signed in without admin/sysadmin: launcher fields only
//   - admin: the registration record, never a secret, token or code
// Needs a running server and a global WebSocket (Node 22+); skipped otherwise.

import test from 'node:test';
import assert from 'node:assert/strict';
import { rpcCall, BASE_URL } from '../lib/rpcClient.mjs';

const WS_URL = BASE_URL.replace(/^http/, 'ws') + '/websocket';
const FORBIDDEN = /(secret|token|assertion|^authorization_code$|^code$|code_verifier|code_challenge$|^state$|^nonce$|launch_context)/i;
// Dates and settings whose names mention a token but hold no secret. The two
// refresh_token_*_at fields are the refresh-token clocks (security sweep M-2).
const TOKEN_METADATA = new Set(['token_endpoint_auth_method', 'access_token_created_at', 'refresh_token_issued_at', 'refresh_token_started_at']);
const LAUNCHER_FIELDS = new Set(['client_id', 'client_name', 'description', 'launch_type', 'launch_uri', 'redirect_uris', 'logo_uri']);

// Minimal DDP client: connect, optionally resume a login, subscribe to one
// publication, resolve with the documents once the server says "ready".
function subscribeOnce(publication, loginToken) {
  return new Promise(function(resolve, reject) {
    const socket = new WebSocket(WS_URL);
    const docs = new Map();
    const timer = setTimeout(function() { socket.close(); reject(new Error('DDP timeout')); }, 15000);
    function send(message) { socket.send(JSON.stringify(message)); }
    function finish(error) {
      clearTimeout(timer);
      socket.close();
      if (error) { reject(error); } else { resolve(Array.from(docs.values())); }
    }
    socket.addEventListener('open', function() { send({ msg: 'connect', version: '1', support: ['1'] }); });
    socket.addEventListener('error', function() { finish(new Error('DDP socket error')); });
    socket.addEventListener('message', function(event) {
      const message = JSON.parse(event.data);
      if (message.msg === 'ping') { send({ msg: 'pong', id: message.id }); return; }
      if (message.msg === 'connected') {
        if (loginToken) {
          send({ msg: 'method', id: 'login', method: 'login', params: [{ resume: loginToken }] });
        } else {
          send({ msg: 'sub', id: 'sub1', name: publication, params: [] });
        }
        return;
      }
      if (message.msg === 'result' && message.id === 'login') {
        if (message.error) { finish(new Error('login failed: ' + message.error.reason)); return; }
        send({ msg: 'sub', id: 'sub1', name: publication, params: [] });
        return;
      }
      if (message.msg === 'added' && message.collection === 'OAuthClients') {
        docs.set(message.id, Object.assign({ _id: message.id }, message.fields));
        return;
      }
      if (message.msg === 'ready' && message.subs.includes('sub1')) { finish(); return; }
      if (message.msg === 'nosub' && message.id === 'sub1') { finish(message.error ? new Error('nosub: ' + message.error.reason) : undefined); }
    });
  });
}

// A new registration can take a moment to reach the publication: subscribe
// again until it is there (or give up after about 15 seconds).
async function subscribeUntilPresent(publication, loginToken, clientId) {
  let docs = [];
  for (let attempt = 0; attempt < 15; attempt++) {
    docs = await subscribeOnce(publication, loginToken);
    if (docs.some(function(doc) { return doc.client_id === clientId; })) { return docs; }
    await new Promise(function(resolve) { setTimeout(resolve, 1000); });
  }
  return docs;
}

function forbiddenFields(doc) {
  return Object.keys(doc).filter(function(key) { return FORBIDDEN.test(key) && !TOKEN_METADATA.has(key); });
}

test('OAuthClients publication', { skip: typeof WebSocket === 'undefined' ? 'needs a global WebSocket (Node 22+)' : false }, async function(t) {
  const user = await rpcCall('rpcTest.mintLoginToken', { username: 'rpc-smoke-signing-user', roles: ['user'] });
  const admin = await rpcCall('rpcTest.mintLoginToken', { username: 'rpc-smoke-signing-admin', roles: ['admin'] });

  // A confidential client, so the stored record holds a client_secret. There
  // is no way to delete a registration from a test, so one fixture client is
  // registered once per database and reused; only a fresh registration tells
  // the test the secret's value.
  const CLIENT_NAME = 'rpc-test-publication-client';
  const existing = (await subscribeOnce('OAuthClients', admin.token)).find(function(doc) {
    return doc.client_name === CLIENT_NAME && typeof doc.client_id === 'string';
  });
  let registered = existing ? { client_id: existing.client_id, client_secret: null } : null;
  if (!registered) {
    const response = await fetch(BASE_URL + '/oauth/registration', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: CLIENT_NAME,
        redirect_uris: ['https://rpc-test.example/cb'],
        grant_types: ['authorization_code'],
        response_types: ['code'],
        token_endpoint_auth_method: 'client_secret_basic'
      })
    });
    assert.equal(response.status, 201);
    registered = await response.json();
    assert.ok(registered.client_secret, 'the registration must have issued a secret for this test to mean anything');
  }
  function containsSecret(doc) {
    return registered.client_secret ? JSON.stringify(doc).includes(registered.client_secret) : false;
  }

  await t.test('signed out: no documents', async function() {
    const docs = await subscribeOnce('OAuthClients', null);
    assert.equal(docs.length, 0);
  });

  await t.test('signed-in user: launcher fields only', async function() {
    const docs = await subscribeUntilPresent('OAuthClients', user.token, registered.client_id);
    const mine = docs.find(function(doc) { return doc.client_id === registered.client_id; });
    assert.ok(mine, 'a signed-in user can see the client to launch it');
    for (const doc of docs) {
      const extra = Object.keys(doc).filter(function(key) { return key !== '_id' && !LAUNCHER_FIELDS.has(key); });
      assert.deepEqual(extra, [], 'unexpected fields for a non-admin: ' + extra.join(', '));
      assert.equal(containsSecret(doc), false);
    }
  });

  await t.test('admin: the record without secrets, tokens or codes', async function() {
    const docs = await subscribeUntilPresent('OAuthClients', admin.token, registered.client_id);
    const mine = docs.find(function(doc) { return doc.client_id === registered.client_id; });
    assert.ok(mine, 'an admin sees the registered client');
    assert.equal(mine.client_name, CLIENT_NAME);
    assert.equal(mine.token_endpoint_auth_method, 'client_secret_basic');
    for (const doc of docs) {
      assert.deepEqual(forbiddenFields(doc), [], 'secret-bearing fields published for ' + doc._id);
      assert.equal(containsSecret(doc), false);
    }
  });
});
