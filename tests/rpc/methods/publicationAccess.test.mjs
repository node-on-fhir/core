// tests/rpc/methods/publicationAccess.test.mjs
//
// What the PHI publications send to whom (security sweep 2026-12-22, finding
// C-2), over a real DDP connection to a booted dev/TEST_RUN server:
//   - a patient account receives only its own patient's records, whatever
//     arguments it subscribes with
//   - a clinician receives any patient's
//   - audit events go to administrators only
// Uses rpcTest.accessControlFixture for two accounts linked to two throwaway
// patients and records seeded for the first. Needs a global WebSocket
// (Node 22+); skipped otherwise. Self-cleaning.
//
//   node --test tests/rpc/methods/publicationAccess.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { rpcCall, rpcEnvelope } from '../lib/rpcClient.mjs';
import { ddpSubscribe, hasWebSocket } from '../lib/ddpClient.mjs';

test('PHI publications', { skip: hasWebSocket ? false : 'needs a global WebSocket (Node 22+)' }, async function(t) {
  const owner = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-pub-owner', roles: ['user', 'patient'] });
  const stranger = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-pub-stranger', roles: ['user', 'patient'] });
  const clinician = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-pub-clinician', roles: ['healthcare practitioner'] });
  const admin = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-pub-admin', roles: ['admin'] });
  const ownerOptions = { token: owner.token };

  const ownerPatientId = (await rpcCall('rpcTest.accessControlFixture', { action: 'linkNewPatient' }, ownerOptions)).patientId;
  const strangerPatientId = (await rpcCall('rpcTest.accessControlFixture', { action: 'linkNewPatient' }, { token: stranger.token })).patientId;
  const ownerReference = 'Patient/' + ownerPatientId;
  const recordIds = [];

  async function seed(collection, record) {
    const seeded = await rpcCall('rpcTest.accessControlFixture', { action: 'seedRecord', collection, record }, ownerOptions);
    recordIds.push(seeded.recordId);
    return seeded.recordId;
  }

  const conditionId = await seed('Conditions', { resourceType: 'Condition', subject: { reference: ownerReference }, code: { text: 'access-test condition' } });
  const serviceRequestId = await seed('ServiceRequests', {
    resourceType: 'ServiceRequest', status: 'active', intent: 'order', subject: { reference: ownerReference },
    requester: { reference: 'Practitioner/access-test-practitioner' },
    category: [{ coding: [{ code: 'intervention-approval' }] }], authoredOn: new Date().toISOString()
  });
  const taskId = await seed('Tasks', { resourceType: 'Task', status: 'requested', for: { reference: ownerReference }, owner: { reference: 'Practitioner/access-test-practitioner' } });
  const communicationId = await seed('Communications', {
    resourceType: 'Communication', status: 'completed', priority: 'urgent', subject: { reference: ownerReference },
    sender: { reference: 'Practitioner/access-test-practitioner' }, recipient: [{ reference: 'Practitioner/access-test-practitioner' }],
    partOf: [{ identifier: { value: 'access-test-conversation' } }], sent: new Date(), received: new Date()
  });
  const auditEventId = await seed('AuditEvents', {
    resourceType: 'AuditEvent', recorded: new Date(), entity: [{ what: { reference: ownerReference } }], outcomeDesc: 'access-test audit event'
  });
  const ownerRecordIds = [conditionId, serviceRequestId, taskId, communicationId, auditEventId];

  t.after(async function() {
    await rpcEnvelope('rpcTest.accessControlFixture', {
      action: 'cleanup', patientIds: [ownerPatientId, strangerPatientId], recordIds
    }, ownerOptions);
  });

  // Does anything this subscription sent belong to the first patient?
  function leaks(published) {
    return published.docs.filter(function(doc) {
      return doc._id === ownerPatientId || ownerRecordIds.includes(doc._id) || JSON.stringify(doc).includes(ownerPatientId);
    }).map(function(doc) { return doc.collection + '/' + doc._id; });
  }
  async function subscribeAs(account, publication, params) {
    return ddpSubscribe(publication, params, { loginToken: account ? account.token : null });
  }

  // Every way an unrelated patient account might ask for the first patient's data.
  const attempts = [
    ['conditions.all', []],
    ['conditions.byId', [conditionId]],
    ['conditions.byId', [{ $ne: null }]],
    ['conditions.byPatient', [ownerPatientId]],
    ['conditions.byPatient', [{ $ne: null }]],
    ['communications', [100]],
    ['communications', [0]],
    ['communications.bySubject', [ownerReference]],
    ['communications.bySender', ['Practitioner/access-test-practitioner']],
    ['communications.byRecipient', ['Practitioner/access-test-practitioner']],
    ['communications.conversation', ['access-test-conversation']],
    ['communications.byStatus', ['completed']],
    ['communication', [communicationId]],
    ['communications.recent', [50]],
    ['communications.recentAlerts', [null, 24]],
    ['communications.byPractitioner', ['access-test-practitioner']],
    ['serviceRequests', [100]],
    ['serviceRequests', [0]],
    ['serviceRequests.activeInterventions', [null, 20]],
    ['serviceRequests.byPatient', [ownerPatientId]],
    ['serviceRequests.byStatus', ['active']],
    ['serviceRequest', [serviceRequestId]],
    ['serviceRequests.approvalRequests', [null]],
    ['serviceRequests.byPractitioner', ['access-test-practitioner']],
    ['tasks.byPractitioner', ['access-test-practitioner']],
    ['auditEvents', [{}, {}]],
    ['auditEvents', [{ $where: 'true' }, { limit: 0 }]],
    ['auditEvents.recent', [50]],
    ['auditEvents.recent', [0]],
    ['patients.byId', [ownerPatientId]],
    ['patients.search', [{}, { limit: 0 }]],
    ['patients.search', [{ $where: 'true' }, {}]],
    ['patients.search', [{ $or: [{ _id: ownerPatientId }] }, {}]],
    ['patients.all', []],
    ['patients.forPractitioner', ['access-test-practitioner']],
    ['selectedPatient.Conditions', [ownerPatientId, {}]],
    ['selectedPatient.Conditions', [ownerPatientId, { limit: 0 }]],
    ['selectedPatient.Communications', [ownerPatientId, {}]],
    ['selectedPatient.AuditEvents', [ownerPatientId, {}]],
    ['selectedPatient.AuditEvents', [null, {}]],
    // autopublish.* takes the subscriber's own query and is a development and
    // test mode (this server runs with ENABLE_AUTOPUBLISH); production turns it
    // off (tests/unit/server/lib/publicationRules.test.mjs). What it must
    // still refuse everywhere is a query that runs code.
    ['autopublish.Conditions', [{ $where: 'true' }, {}]],
    ['autopublish.Patients', [{ $where: 'true' }, {}]]
  ];

  for (const [publication, params] of attempts) {
    await t.test('an unrelated patient account gets nothing of this patient\'s from ' + publication + ' ' + JSON.stringify(params), async function() {
      const published = await subscribeAs(stranger, publication, params);
      assert.deepEqual(leaks(published), []);
    });
  }

  await t.test('signed out: nothing', async function() {
    for (const [publication, params] of attempts) {
      const published = await subscribeAs(null, publication, params);
      assert.deepEqual(leaks(published), [], publication);
    }
  });

  await t.test('the patient\'s own account still receives its records', async function() {
    // (conditions.all is not listed: with autopublish on, as on this test
    // server, the name belongs to autopublish's own ".all" publication, which
    // sends nothing for a patient-scoped collection.)
    const expectations = [
      ['conditions.byId', [conditionId], conditionId],
      ['conditions.byPatient', [ownerPatientId], conditionId],
      ['communications.bySubject', [ownerReference], communicationId],
      ['communication', [communicationId], communicationId],
      ['serviceRequests.byPatient', [ownerPatientId], serviceRequestId],
      ['serviceRequest', [serviceRequestId], serviceRequestId],
      ['patients.byId', [ownerPatientId], ownerPatientId],
      ['selectedPatient.Conditions', [ownerPatientId, {}], conditionId]
    ];
    for (const [publication, params, expectedId] of expectations) {
      const published = await subscribeAs(owner, publication, params);
      assert.ok(published.docs.some(function(doc) { return doc._id === expectedId; }), publication + ' should send the owner its record');
      assert.equal(published.docs.some(function(doc) { return doc._id === strangerPatientId; }), false, publication);
    }
  });

  await t.test('a clinician receives any patient\'s records', async function() {
    const expectations = [
      ['conditions.byPatient', [ownerPatientId], conditionId],
      ['conditions.byId', [conditionId], conditionId],
      ['communications.bySubject', [ownerReference], communicationId],
      ['serviceRequests.byPatient', [ownerPatientId], serviceRequestId],
      ['patients.byId', [ownerPatientId], ownerPatientId],
      ['selectedPatient.Conditions', [ownerPatientId, {}], conditionId]
    ];
    for (const [publication, params, expectedId] of expectations) {
      const published = await subscribeAs(clinician, publication, params);
      assert.ok(published.docs.some(function(doc) { return doc._id === expectedId; }), publication + ' should send a clinician the record');
    }
  });

  await t.test('audit events go to administrators only', async function() {
    for (const account of [owner, clinician]) {
      for (const [publication, params] of [['auditEvents', [{}, {}]], ['auditEvents.recent', [50]], ['selectedPatient.AuditEvents', [ownerPatientId, {}]]]) {
        const published = await subscribeAs(account, publication, params);
        assert.equal(published.docs.some(function(doc) { return doc.collection === 'AuditEvents'; }), false, publication + ' sent audit events to a non-administrator');
      }
    }
    const forAdmin = await subscribeAs(admin, 'auditEvents.recent', [200]);
    assert.ok(forAdmin.docs.some(function(doc) { return doc._id === auditEventId; }), 'an administrator sees the audit trail');
    const injected = await subscribeAs(admin, 'auditEvents', [{ $where: 'true' }, { limit: 0 }]);
    assert.ok(injected.docs.length <= 100, 'the limit cannot be lifted, even by an administrator');
  });
});
