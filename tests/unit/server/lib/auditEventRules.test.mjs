// tests/unit/server/lib/auditEventRules.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rules = require('../../../../server/lib/auditEventRules.js');

test('a call over a connection is attributed to the signed-in caller, not the id it sends', function() {
  const actor = rules.resolveActor({ transport: 'ddp', contextUserId: 'alice', claimedUserId: 'admin' });
  assert.deepEqual(actor, { userId: 'alice', trusted: false, claimIgnored: true });
});

test('a signed-out call over a connection is attributed to nobody', function() {
  const actor = rules.resolveActor({ transport: 'http', contextUserId: null, claimedUserId: 'admin' });
  assert.equal(actor.userId, null);
  assert.equal(actor.claimIgnored, true);
});

test('sending your own id is not reported as an ignored claim', function() {
  const actor = rules.resolveActor({ transport: 'ddp', contextUserId: 'alice', claimedUserId: 'alice' });
  assert.equal(actor.userId, 'alice');
  assert.equal(actor.claimIgnored, false);
});

test('server code may name the user it reports on', function() {
  assert.equal(rules.resolveActor({ transport: 'server', claimedUserId: 'bob' }).userId, 'bob');
  assert.equal(rules.resolveActor({ transport: 'ddp', inProcess: true, claimedUserId: 'bob' }).userId, 'bob');
  assert.equal(rules.resolveActor({ transport: 'server', contextUserId: 'carol' }).userId, 'carol');
});

test('a non-string user id is never used', function() {
  assert.equal(rules.resolveActor({ transport: 'server', claimedUserId: { $ne: null } }).userId, null);
  assert.equal(rules.resolveActor({ transport: 'ddp', contextUserId: 42 }).userId, null);
});

test('extra fields: the known ones are kept, server-owned ones are dropped', function() {
  const result = rules.sanitizeAdditionalData({
    userName: 'Alice', patientId: 'p1', fhirResource: { resourceType: 'AuditEvent' },
    agent: [{ who: { display: 'admin' } }], recorded: '1999-01-01', _id: 'x', source: {}, type: {}, resourceType: 'Patient'
  });
  assert.deepEqual(Object.keys(result.fields).sort(), ['fhirResource', 'patientId', 'userName']);
  assert.deepEqual(result.dropped.sort(), ['_id', 'agent', 'recorded', 'resourceType', 'source', 'type']);
});

test('extra fields: entity and action are left to the caller of the helper', function() {
  const result = rules.sanitizeAdditionalData({ entity: [{}], action: 'READ' });
  assert.deepEqual(result.fields, {});
  assert.deepEqual(result.dropped, []);
});

test('extra fields: outcome must be a FHIR outcome code', function() {
  assert.equal(rules.sanitizeAdditionalData({ outcome: 8 }).fields.outcome, '8');
  assert.deepEqual(rules.sanitizeAdditionalData({ outcome: 'fine' }).dropped, ['outcome']);
});

test('extra fields: non-objects and oversized payloads keep nothing', function() {
  assert.deepEqual(rules.sanitizeAdditionalData('x').fields, {});
  assert.deepEqual(rules.sanitizeAdditionalData(['x']).fields, {});
  const big = rules.sanitizeAdditionalData({ fhirResource: { text: 'a'.repeat(rules.MAX_EXTRA_BYTES) } });
  assert.equal(big.tooLarge, true);
  assert.deepEqual(big.fields, {});
  const circular = {}; circular.self = circular;
  assert.deepEqual(rules.sanitizeAdditionalData({ fhirResource: circular }).fields, {});
});

test('action verbs and codes map to FHIR action codes', function() {
  assert.equal(rules.normalizeAction('read'), 'R');
  assert.equal(rules.normalizeAction('D'), 'D');
  assert.equal(rules.normalizeAction('launch'), 'E');
  assert.equal(rules.normalizeAction(undefined), undefined);
});

test('entities: only plain objects, at most 20', function() {
  assert.equal(rules.sanitizeEntities('x'), undefined);
  assert.equal(rules.sanitizeEntities([]), undefined);
  assert.equal(rules.sanitizeEntities([null, 'x', [1]]), undefined);
  assert.equal(rules.sanitizeEntities(new Array(30).fill({ what: {} })).length, 20);
});

test('security audit events are off unless settings.private.modules.AuditEvents is set', function() {
  assert.equal(rules.securityAuditEnabled(undefined), false);
  assert.equal(rules.securityAuditEnabled({ private: {} }), false);
  assert.equal(rules.securityAuditEnabled({ private: { modules: {} } }), false);
  assert.equal(rules.securityAuditEnabled({ private: { modules: { AuditEvents: false } } }), false);
  assert.equal(rules.securityAuditEnabled({ private: { modules: { AuditEvents: true } } }), true);
  assert.equal(rules.securityAuditEnabled({ private: { modules: { AuditEvents: {} } } }), true);
  assert.equal(rules.securityAuditEnabled({ private: { modules: { AuditEvents: { enabled: false } } } }), false);
  assert.equal(rules.securityAuditEnabled({ public: { modules: { AuditEvents: true } } }), false);
});

test('security audit event: a refreshed token, attributed to the client', function() {
  const now = new Date('2026-12-23T10:00:00Z');
  const event = rules.buildSecurityAuditEvent({
    event: 'token-refreshed', success: true, clientId: 'client-1', patientId: 'p1', address: '203.0.113.9', grant: 'refresh_token', now: now
  });
  assert.equal(event.resourceType, 'AuditEvent');
  assert.equal(event.recorded, '2026-12-23T10:00:00.000Z');
  assert.equal(event.outcome, '0');
  assert.equal(event.type.code, '110114');
  assert.deepEqual(event.subtype.map(function(coding) { return coding.code; }), ['token-refreshed', 'refresh_token']);
  assert.equal(event.agent[0].who.identifier.value, 'client-1');
  assert.deepEqual(event.agent[0].network, { address: '203.0.113.9', type: '2' });
  assert.equal(event.entity.length, 2);
  assert.equal(event.entity[1].what.reference, 'Patient/p1');
});

test('security audit event: a failure, a user, and no client', function() {
  const event = rules.buildSecurityAuditEvent({ event: 'request-authentication-failed', success: false, userId: 'u1', credential: 'bearer', description: 'Bearer token not recognized' });
  assert.equal(event.outcome, '4');
  assert.equal(event.agent[0].who.reference, 'User/u1');
  assert.equal(event.outcomeDesc, 'Bearer token not recognized');
  assert.equal(event.entity, undefined);
  assert.equal(event.subtype[1].code, 'bearer');
});

test('security audit event: nobody identified is Anonymous; an unknown event is not built', function() {
  assert.equal(rules.buildSecurityAuditEvent({ event: 'token-refused', success: false }).agent[0].who.display, 'Anonymous');
  assert.equal(rules.buildSecurityAuditEvent({ event: 'made-up', success: true }), null);
  assert.equal(rules.buildSecurityAuditEvent(undefined), null);
});

test('security audit event: long and non-string values are bounded', function() {
  const event = rules.buildSecurityAuditEvent({ event: 'token-issued', success: true, clientId: 'c'.repeat(5000), userId: { $ne: null }, description: 'd'.repeat(5000) });
  assert.equal(event.agent[0].who.identifier.value.length, 200);
  assert.equal(event.outcomeDesc.length, 500);
});

test('successful request authentications can be left out', function() {
  assert.equal(rules.recordsAuthenticationSuccess({ private: { modules: { AuditEvents: true } } }), true);
  assert.equal(rules.recordsAuthenticationSuccess({ private: { modules: { AuditEvents: { recordAuthenticationSuccess: false } } } }), false);
  assert.equal(rules.recordsAuthenticationSuccess({ private: { modules: {} } }), false);
});

