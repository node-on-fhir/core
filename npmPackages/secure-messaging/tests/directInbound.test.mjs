// npmPackages/secure-messaging/tests/directInbound.test.mjs
//
// Unit tests for the inbound Direct route rules (CareCommons security
// assessment 2026-12-23, L-cluster). Pure ESM subject:
//   node --experimental-detect-module --test npmPackages/secure-messaging/tests/directInbound.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeDomain, senderDomain, isTrustedSender, decideInbound, parseRawMessage, parseDispositionNotification
} from '../lib/directInbound.js';

const TRUSTED = ['direct.example.org', '.securehie.org'];

test('a sender on, or under, an allowlisted domain is trusted', function() {
  assert.equal(isTrustedSender('dr.smith@direct.example.org', TRUSTED), true);
  assert.equal(isTrustedSender('Dr Smith <dr.smith@clinic.direct.example.org>', TRUSTED), true);
  assert.equal(isTrustedSender('a@SecureHIE.org', TRUSTED), true);
});

test('the old substring check is not enough', function() {
  assert.equal(isTrustedSender('attacker@evil.example?x=.direct.example.org', TRUSTED), false);
  assert.equal(isTrustedSender('attacker@direct.example.org.evil.example', TRUSTED), false);
  assert.equal(isTrustedSender('x.direct.example.org@evil.example', TRUSTED), false);
  assert.equal(isTrustedSender('attacker@notdirect.example.org', TRUSTED), false);
  assert.equal(isTrustedSender('attacker@evildirect.example.org', TRUSTED), false);
  assert.equal(isTrustedSender('"a@direct.example.org" <attacker@evil.example>', TRUSTED), false);
  assert.equal(isTrustedSender('a@direct.example.org, b@evil.example', TRUSTED), false);
  assert.equal(isTrustedSender('a@b@direct.example.org', TRUSTED), false);
});

test('nothing is trusted without an allowlist, and junk is never trusted', function() {
  assert.equal(isTrustedSender('dr.smith@hospital.direct.org', []), false);
  assert.equal(isTrustedSender('dr.smith@hospital.direct.org', undefined), false);
  assert.equal(isTrustedSender(undefined, TRUSTED), false);
  assert.equal(isTrustedSender({ $ne: null }, TRUSTED), false);
  assert.equal(isTrustedSender('', TRUSTED), false);
  assert.equal(isTrustedSender('a@org', ['org']), false);
});

test('senderDomain and normalizeDomain', function() {
  assert.equal(senderDomain('A <a@Direct.Example.Org>'), 'direct.example.org');
  assert.equal(senderDomain('no-at-sign'), null);
  assert.equal(normalizeDomain('*.Direct.Example.org'), 'direct.example.org');
  assert.equal(normalizeDomain('not a domain'), null);
  assert.equal(normalizeDomain(42), null);
});

test('the routes are off by default and fail closed', function() {
  assert.equal(decideInbound(undefined, true).status, 404);
  assert.equal(decideInbound({}, true).status, 404);
  assert.equal(decideInbound({ enabled: 'true', inboundSecret: 'x'.repeat(32) }, true).status, 404);
  assert.equal(decideInbound({ enabled: true }, true).status, 503);
  assert.equal(decideInbound({ enabled: true, inboundSecret: 'short' }, true).status, 503);
  assert.equal(decideInbound({ enabled: true, inboundSecret: 'x'.repeat(32) }, false).status, 401);
  assert.equal(decideInbound({ enabled: true, inboundSecret: 'x'.repeat(32) }, undefined).status, 401);
  assert.deepEqual(decideInbound({ enabled: true, inboundSecret: 'x'.repeat(32), trustedDomains: ['A.example.org', 7, 'bad domain'] }, true),
    { status: 200, trustedDomains: ['a.example.org'] });
});

test('raw message parsing tolerates malformed headers', function() {
  const parsed = parseRawMessage('From: a@direct.example.org\r\nSubject: Hello: world\r\ngarbage line\r\n__proto__: x\r\n\r\nbody line 1\nbody line 2');
  assert.equal(parsed.headers.from, 'a@direct.example.org');
  assert.equal(parsed.headers.subject, 'Hello: world');
  assert.equal(parsed.body, 'body line 1\nbody line 2');
  assert.equal({}.x, undefined);
  assert.deepEqual(parseRawMessage(undefined), { headers: {}, body: '' });
});

test('MDN parsing never yields an empty message id', function() {
  assert.deepEqual(parseDispositionNotification('Original-Message-ID: <abc@x>\nDisposition: automatic-action/MDN-sent-automatically; displayed'),
    { originalMessageId: '<abc@x>', disposition: 'displayed' });
  assert.equal(parseDispositionNotification('Original-Message-ID:   \nDisposition: processed').originalMessageId, null);
  assert.equal(parseDispositionNotification(undefined).originalMessageId, null);
});
