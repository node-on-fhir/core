// tests/rpc/methods/auditEventsClientWrites.test.mjs
//
// The audit trail is written by the server only. Over a real DDP connection,
// the collection's client-write methods (/AuditEvents/insert, update, remove
// and their Async forms) are refused for a signed-out caller and for a
// signed-in admin alike.
// Needs a running server and a global WebSocket (Node 22+); skipped otherwise.

import test from 'node:test';
import assert from 'node:assert/strict';
import { rpcCall, BASE_URL } from '../lib/rpcClient.mjs';

const WS_URL = BASE_URL.replace(/^http/, 'ws') + '/websocket';
const PROBE_ID = 'rpc-test-audit-client-write';

// Minimal DDP client: connect, optionally resume a login, call each method in
// turn, resolve with one { method, error, result } per call.
function callMethods(calls, loginToken) {
  return new Promise(function(resolve, reject) {
    const socket = new WebSocket(WS_URL);
    const outcomes = [];
    const timer = setTimeout(function() { socket.close(); reject(new Error('DDP timeout')); }, 15000);
    function send(message) { socket.send(JSON.stringify(message)); }
    function finish(error) {
      clearTimeout(timer);
      socket.close();
      if (error) { reject(error); } else { resolve(outcomes); }
    }
    function next() {
      if (outcomes.length === calls.length) { finish(); return; }
      const call = calls[outcomes.length];
      send({ msg: 'method', id: 'call' + outcomes.length, method: call.method, params: call.params });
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
          next();
        }
        return;
      }
      if (message.msg !== 'result') { return; }
      if (message.id === 'login') {
        if (message.error) { finish(new Error('login failed: ' + message.error.reason)); return; }
        next();
        return;
      }
      outcomes.push({ method: calls[outcomes.length].method, error: message.error, result: message.result });
      next();
    });
  });
}

function clientWriteCalls() {
  const doc = { _id: PROBE_ID, id: PROBE_ID, resourceType: 'AuditEvent', outcomeDesc: 'written by a client' };
  const calls = [];
  for (const suffix of ['', 'Async']) {
    calls.push({ method: '/AuditEvents/insert' + suffix, params: [doc] });
    calls.push({ method: '/AuditEvents/update' + suffix, params: [{ _id: PROBE_ID }, { $set: { outcomeDesc: 'edited by a client' } }] });
    calls.push({ method: '/AuditEvents/remove' + suffix, params: [{ _id: PROBE_ID }] });
  }
  return calls;
}

function assertAllRefused(outcomes) {
  assert.equal(outcomes.length, 6);
  for (const outcome of outcomes) {
    assert.ok(outcome.error, outcome.method + ' must be refused');
    assert.ok([403, 404].includes(outcome.error.error), outcome.method + ' refused with 403 or 404, got ' + outcome.error.error);
  }
}

test('AuditEvents refuses client writes', { skip: typeof WebSocket === 'undefined' ? 'needs a global WebSocket (Node 22+)' : false }, async function(t) {
  await t.test('signed out', async function() {
    assertAllRefused(await callMethods(clientWriteCalls(), null));
  });

  await t.test('signed in as admin', async function() {
    const admin = await rpcCall('rpcTest.mintLoginToken', { username: 'rpc-smoke-signing-admin', roles: ['admin'] });
    assertAllRefused(await callMethods(clientWriteCalls(), admin.token));
  });
});
