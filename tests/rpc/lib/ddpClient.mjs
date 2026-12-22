// tests/rpc/lib/ddpClient.mjs
//
// Minimal DDP test client over a raw WebSocket: call one method, or subscribe
// to one publication, optionally as a signed-in user. Pure node, no npm
// dependencies. Needs a global WebSocket (Node 22+); callers skip otherwise.
//
// The JSON-RPC endpoint only reaches methods in the ServerMethods registry, so
// anything registered straight onto DDP (Meteor.methods, ValidatedMethod,
// Meteor.publish) can only be tested through here.

import { BASE_URL } from './rpcClient.mjs';

const WS_URL = BASE_URL.replace(/^http/, 'ws') + '/websocket';
const TIMEOUT_MS = 15000;

export const hasWebSocket = typeof WebSocket !== 'undefined';

// Open a connection, resume a login when a token is given, then hand the
// socket to `run`. `run` gets send() and finish(error, value) and returns a
// handler for each further message.
function withConnection(loginToken, run) {
  return new Promise(function(resolve, reject) {
    const socket = new WebSocket(WS_URL);
    let onMessage = null;
    const timer = setTimeout(function() { socket.close(); reject(new Error('DDP timeout')); }, TIMEOUT_MS);
    function send(message) { socket.send(JSON.stringify(message)); }
    function finish(error, value) {
      clearTimeout(timer);
      socket.close();
      if (error) { reject(error); } else { resolve(value); }
    }
    function start() { onMessage = run(send, finish); }
    socket.addEventListener('open', function() { send({ msg: 'connect', version: '1', support: ['1'] }); });
    socket.addEventListener('error', function() { finish(new Error('DDP socket error')); });
    socket.addEventListener('message', function(event) {
      const message = JSON.parse(event.data);
      if (message.msg === 'ping') { send({ msg: 'pong', id: message.id }); return; }
      if (message.msg === 'connected') {
        if (loginToken) {
          send({ msg: 'method', id: 'login', method: 'login', params: [{ resume: loginToken }] });
        } else {
          start();
        }
        return;
      }
      if (message.msg === 'result' && message.id === 'login') {
        if (message.error) { finish(new Error('login failed: ' + message.error.reason)); return; }
        start();
        return;
      }
      if (onMessage) { onMessage(message); }
    });
  });
}

// Call one method. Resolves with { result } or { error }; never throws on a
// method-level error, so tests can assert on the refusal.
//   options.loginToken — resume this login first (omit to call signed out)
export function ddpCall(method, params, options = {}) {
  return withConnection(options.loginToken || null, function(send, finish) {
    send({ msg: 'method', id: 'call1', method: method, params: Array.isArray(params) ? params : [params] });
    return function(message) {
      if (message.msg === 'result' && message.id === 'call1') {
        finish(null, message.error ? { error: message.error } : { result: message.result });
      }
    };
  });
}

// Subscribe to one publication and resolve with what it sent before "ready":
// { docs: [{ _id, collection, ...fields }], error }. A publication that
// refuses (nosub with an error) resolves with that error and no documents.
//   options.loginToken — resume this login first (omit to subscribe signed out)
export function ddpSubscribe(publication, params, options = {}) {
  return withConnection(options.loginToken || null, function(send, finish) {
    const docs = new Map();
    send({ msg: 'sub', id: 'sub1', name: publication, params: Array.isArray(params) ? params : [] });
    return function(message) {
      if (message.msg === 'added') {
        docs.set(message.collection + '/' + message.id, Object.assign({ _id: message.id, collection: message.collection }, message.fields));
        return;
      }
      if (message.msg === 'ready' && message.subs.includes('sub1')) {
        finish(null, { docs: Array.from(docs.values()), error: null });
        return;
      }
      if (message.msg === 'nosub' && message.id === 'sub1') {
        finish(null, { docs: Array.from(docs.values()), error: message.error || null });
      }
    };
  });
}
