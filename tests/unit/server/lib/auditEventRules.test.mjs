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
