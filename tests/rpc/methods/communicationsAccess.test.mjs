// tests/rpc/methods/communicationsAccess.test.mjs
//
// Who may read and write Communication records through the communications.*
// methods (security sweep 2026-12-22, finding C-1), against a booted
// dev/TEST_RUN server:
//   - signed out, over DDP: every method refuses
//   - a patient account: its own patient's messages only
//   - a clinician: any patient's messages
// Uses rpcTest.accessControlFixture for two accounts linked to two throwaway
// patients. Self-cleaning; the fixed-name test accounts are reused across runs.
//
//   node --test tests/rpc/methods/communicationsAccess.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { rpcCall, rpcEnvelope } from '../lib/rpcClient.mjs';
import { ddpCall, hasWebSocket } from '../lib/ddpClient.mjs';

const BODY = 'access-test message body';

test('communications.* access control', async function(t) {
  const owner = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-comm-owner', roles: ['user', 'patient'] });
  const stranger = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-comm-stranger', roles: ['user', 'patient'] });
  const clinician = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-comm-clinician', roles: ['healthcare practitioner'] });
  const ownerOptions = { token: owner.token };
  const strangerOptions = { token: stranger.token };
  const clinicianOptions = { token: clinician.token };

  const ownerPatientId = (await rpcCall('rpcTest.accessControlFixture', { action: 'linkNewPatient' }, ownerOptions)).patientId;
  const strangerPatientId = (await rpcCall('rpcTest.accessControlFixture', { action: 'linkNewPatient' }, strangerOptions)).patientId;
  const created = [];

  async function seed(communication) {
    const seeded = await rpcCall('rpcTest.accessControlFixture', { action: 'seedCommunication', communication }, ownerOptions);
    created.push(seeded.communicationId);
    return seeded.communicationId;
  }
  async function stored(communicationId) {
    return (await rpcCall('rpcTest.accessControlFixture', { action: 'readCommunication', communicationId }, ownerOptions)).communication;
  }
  function ownerMessage() {
    return {
      status: 'completed',
      subject: { reference: 'Patient/' + ownerPatientId },
      sender: { reference: 'Practitioner/access-test-someone-else' },
      payload: [{ contentString: BODY }]
    };
  }

  const ownerCommunicationId = await seed(ownerMessage());

  t.after(async function() {
    await rpcEnvelope('rpcTest.accessControlFixture', {
      action: 'cleanup', patientIds: [ownerPatientId, strangerPatientId], communicationIds: created
    }, ownerOptions);
  });

  await t.test('signed out over DDP: every method refuses', { skip: hasWebSocket ? false : 'needs a global WebSocket (Node 22+)' }, async function() {
    const calls = [
      ['communications.get', { _id: ownerCommunicationId }],
      ['communications.search', { query: {}, options: {} }],
      ['communications.search', {}],
      ['communications.update', { _id: ownerCommunicationId, update: { status: 'stopped' } }],
      ['communications.insert', { document: { status: 'completed', subject: { reference: 'Patient/' + ownerPatientId } } }],
      ['communications.insert', { status: 'completed', subject: { reference: 'Patient/' + ownerPatientId } }],
      ['communications.removeById', { _id: ownerCommunicationId }]
    ];
    for (const [method, params] of calls) {
      const outcome = await ddpCall(method, params);
      assert.ok(outcome.error, method + ' must refuse a signed-out caller, got ' + JSON.stringify(outcome.result));
      assert.equal(JSON.stringify(outcome).includes(BODY), false, method + ' leaked a message body');
    }
    const after = await stored(ownerCommunicationId);
    assert.ok(after, 'the record must survive the signed-out calls');
    assert.equal(after.status, 'completed');
  });

  await t.test('another patient account cannot read, change or remove the message', async function() {
    const read = await rpcEnvelope('communications.get', { _id: ownerCommunicationId }, strangerOptions);
    assert.ok(read.error, 'get must refuse');
    const update = await rpcEnvelope('communications.update', { _id: ownerCommunicationId, update: { status: 'stopped' } }, strangerOptions);
    assert.ok(update.error, 'update must refuse');
    const remove = await rpcEnvelope('communications.removeById', { _id: ownerCommunicationId }, strangerOptions);
    assert.ok(remove.error, 'removeById must refuse');
    const after = await stored(ownerCommunicationId);
    assert.ok(after, 'the record must still exist');
    assert.equal(after.status, 'completed');
  });

  await t.test('another patient account cannot file a message on this patient by naming itself sender', async function() {
    const insert = await rpcEnvelope('communications.insert', {
      document: {
        status: 'completed',
        subject: { reference: 'Patient/' + ownerPatientId },
        sender: { reference: 'Practitioner/' + stranger.userId },
        payload: [{ contentString: 'planted' }]
      }
    }, strangerOptions);
    assert.ok(insert.error, 'insert must refuse');
  });

  await t.test('another patient account cannot move its own message onto this patient', async function() {
    const inserted = await rpcCall('communications.insert', {
      document: { status: 'completed', subject: { reference: 'Patient/' + strangerPatientId }, payload: [{ contentString: 'mine' }] }
    }, strangerOptions);
    created.push(inserted);
    const update = await rpcEnvelope('communications.update', {
      _id: inserted, update: { subject: { reference: 'Patient/' + ownerPatientId } }
    }, strangerOptions);
    assert.ok(update.error, 'update must refuse to re-point the subject');
    const after = await rpcCall('communications.get', { _id: inserted }, strangerOptions);
    assert.equal(after.subject.reference, 'Patient/' + strangerPatientId);
  });

  await t.test('search and the find* methods return only the caller\'s messages', async function() {
    const mine = await rpcCall('communications.search', {}, ownerOptions);
    assert.ok(mine.some(function(doc) { return doc._id === ownerCommunicationId; }), 'the owner finds its message');

    const theirs = await rpcCall('communications.search', {}, strangerOptions);
    assert.equal(theirs.some(function(doc) { return doc._id === ownerCommunicationId; }), false);
    const targeted = await rpcCall('communications.search', { subject: 'Patient/' + ownerPatientId }, strangerOptions);
    assert.deepEqual(targeted, []);

    // A Mongo selector or options object from the client must not be honoured.
    const injected = await rpcEnvelope('communications.search', { query: { $where: 'true' }, options: { limit: 0 } }, strangerOptions);
    assert.equal(JSON.stringify(injected).includes(BODY), false, 'a client selector must not widen the search');

    const bySubject = await rpcEnvelope('communications.findBySubject', { subjectReference: 'Patient/' + ownerPatientId }, strangerOptions);
    assert.equal(JSON.stringify(bySubject).includes(BODY), false);
    const ownBySubject = await rpcCall('communications.findBySubject', { subjectReference: 'Patient/' + ownerPatientId }, ownerOptions);
    assert.ok(ownBySubject.some(function(doc) { return doc._id === ownerCommunicationId; }), 'findBySubject works for the owner');
  });

  await t.test('countByStatus counts only the caller\'s messages', async function() {
    const before = await rpcCall('communications.countByStatus', { status: 'completed' }, strangerOptions);
    const ownerBefore = await rpcCall('communications.countByStatus', { status: 'completed' }, ownerOptions);
    await seed(ownerMessage());
    assert.equal(await rpcCall('communications.countByStatus', { status: 'completed' }, strangerOptions), before);
    assert.equal(await rpcCall('communications.countByStatus', { status: 'completed' }, ownerOptions), ownerBefore + 1);
  });

  await t.test('the Chief Medical Officer setting is not readable by a patient account', async function() {
    const read = await rpcEnvelope('communications.testChiefMedicalOfficerSettings', {}, strangerOptions);
    assert.ok(read.error, 'must refuse');
  });

  await t.test('the patient\'s own account can read, add to and edit its messages', async function() {
    const read = await rpcCall('communications.get', { _id: ownerCommunicationId }, ownerOptions);
    assert.equal(read.payload[0].contentString, BODY);

    const inserted = await rpcCall('communications.insert', {
      document: {
        _id: ownerCommunicationId + '-clientchosen',
        status: 'in-progress',
        subject: { reference: 'Patient/' + ownerPatientId },
        payload: [{ contentString: 'from the owner' }],
        notAFhirField: 'dropped'
      }
    }, ownerOptions);
    created.push(inserted);
    assert.notEqual(inserted, ownerCommunicationId + '-clientchosen', 'a client-chosen _id is ignored');
    const insertedDoc = await rpcCall('communications.get', { _id: inserted }, ownerOptions);
    assert.equal(insertedDoc.resourceType, 'Communication');
    assert.equal('notAFhirField' in insertedDoc, false, 'unknown fields are not stored');

    await rpcCall('communications.update', { _id: inserted, update: { status: 'completed' } }, ownerOptions);
    assert.equal((await rpcCall('communications.get', { _id: inserted }, ownerOptions)).status, 'completed');

    await rpcCall('communications.removeById', { _id: inserted }, ownerOptions);
    const gone = await rpcEnvelope('communications.get', { _id: inserted }, ownerOptions);
    assert.ok(gone.error, 'the removed message is gone');
  });

  await t.test('a clinician can read and edit any patient\'s message', async function() {
    const read = await rpcCall('communications.get', { _id: ownerCommunicationId }, clinicianOptions);
    assert.equal(read.payload[0].contentString, BODY);
    await rpcCall('communications.update', { _id: ownerCommunicationId, update: { status: 'on-hold' } }, clinicianOptions);
    assert.equal((await stored(ownerCommunicationId)).status, 'on-hold');
    const found = await rpcCall('communications.search', { subject: 'Patient/' + ownerPatientId }, clinicianOptions);
    assert.ok(found.some(function(doc) { return doc._id === ownerCommunicationId; }));
  });
});
