// tests/rpc/methods/auditEventsLog.test.mjs
//
// auditEvents.log (security sweep 2026-12-22, M-6), against a booted
// dev/TEST_RUN server. The method stays open to signed-out callers, but a
// caller cannot say who acted or set the fields the server owns. Before the
// fix, anyone could write an event attributed to any user id, and every extra
// field sent was copied onto the stored AuditEvent.
// Self-cleaning is not possible (the audit trail has no client delete), so
// each event carries a marker in outcomeDesc.
//
//   node --test tests/rpc/methods/auditEventsLog.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { rpcCall, rpcEnvelope } from '../lib/rpcClient.mjs';

const MARKER = 'rpc-test audit log ' + Date.now();
const FORGED = {
  agent: [{ who: { reference: 'User/forged-admin', display: 'forged-admin' }, requestor: true }],
  recorded: '1999-01-01T00:00:00.000Z',
  _id: 'rpc-test-forged-audit-id',
  id: 'rpc-test-forged-audit-id',
  source: { observer: { display: 'Forged source' } },
  type: { code: 'forged' },
  resourceType: 'Patient',
  patientId: 'rpc-test-patient',
  action: 'READ'
};

test('auditEvents.log', async function(t) {
  const reader = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-audit-admin', roles: ['admin'] });
  const readerOptions = { token: reader.token };
  const member = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-audit-member', roles: ['user', 'patient'] });
  const memberOptions = { token: member.token };

  async function stored(auditEventId) {
    return await rpcCall('auditEvents.findOne', { auditEventId: auditEventId }, readerOptions);
  }

  await t.test('signed out: recorded, attributed to nobody, forged fields dropped', async function() {
    const outcome = await rpcEnvelope('auditEvents.log', {
      eventType: 'rest', userId: 'forged-admin', recordId: 'Patient/rpc-test-patient', message: MARKER, additionalData: FORGED
    });
    assert.equal(outcome.error, undefined, JSON.stringify(outcome.error));
    assert.notEqual(outcome.result, FORGED._id);

    const event = await stored(outcome.result);
    assert.equal(event.resourceType, 'AuditEvent');
    assert.equal(event.agent.length, 1);
    assert.equal(event.agent[0].who.reference, undefined);
    assert.equal(event.agent[0].who.display, 'Anonymous');
    assert.equal(JSON.stringify(event).includes('forged'), false, 'nothing forged was stored');
    assert.equal(JSON.stringify(event).includes('Forged'), false, 'nothing forged was stored');
    assert.notEqual(event.recorded, FORGED.recorded);
    assert.equal(event.type.code, 'rest');
    assert.equal(event.patientId, 'rpc-test-patient', 'an allowed extra field is kept');
    assert.equal(event.action, 'R');
    assert.equal(event.outcomeDesc, MARKER);
  });

  await t.test('signed in: attributed to the caller, not the id sent', async function() {
    const outcome = await rpcEnvelope('auditEvents.log', {
      eventType: 'rest', userId: 'forged-admin', message: MARKER, additionalData: FORGED
    }, memberOptions);
    assert.equal(outcome.error, undefined, JSON.stringify(outcome.error));

    const event = await stored(outcome.result);
    assert.match(event.agent[0].who.reference, /^User\/.+/);
    assert.notEqual(event.agent[0].who.reference, 'User/forged-admin');
    assert.equal(JSON.stringify(event).includes('forged'), false, 'nothing forged was stored');
  });

  await t.test('reading, creating, editing and removing a stored event is for administrators', async function() {
    const logged = await rpcEnvelope('auditEvents.log', { eventType: 'rest', message: MARKER }, memberOptions);
    assert.equal(logged.error, undefined, JSON.stringify(logged.error));
    const calls = [
      ['auditEvents.findOne', { auditEventId: logged.result }],
      ['auditEvents.insert', { outcomeDesc: MARKER, agent: FORGED.agent }],
      ['auditEvents.update', { auditEventId: logged.result, auditEventData: { outcomeDesc: 'edited' } }],
      ['auditEvents.remove', { auditEventId: logged.result }]
    ];
    for (const [method, params] of calls) {
      for (const options of [undefined, memberOptions]) {
        const outcome = await rpcEnvelope(method, params, options);
        assert.ok(outcome.error, method + ' must be refused for ' + (options ? 'a member' : 'a signed-out caller'));
      }
    }
    assert.equal((await stored(logged.result)).outcomeDesc, MARKER, 'the event is unchanged');
  });

  await t.test('an event with no additional data is still recorded', async function() {
    const outcome = await rpcEnvelope('auditEvents.log', { eventType: 'rest', message: MARKER });
    assert.equal(outcome.error, undefined, JSON.stringify(outcome.error));
    assert.equal((await stored(outcome.result)).outcomeDesc, MARKER);
  });
});
