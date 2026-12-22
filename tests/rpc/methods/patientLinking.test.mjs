// tests/rpc/methods/patientLinking.test.mjs
//
// The ways an account could point itself at another patient's record
// (security sweep 2026-12-22, finding C-2 and its H-2 / H-8 dependencies),
// against a booted dev/TEST_RUN server. Every patient-scoped read trusts the
// account's linked patient, so these must hold:
//   - an account may link itself only to a record created for it
//   - two records may be linked only when the caller can reach both
//   - a patient account cannot make itself a practitioner
//   - the browser cannot write the account's patient link
// Uses rpcTest.accessControlFixture. Self-cleaning.
//
//   node --test tests/rpc/methods/patientLinking.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { rpcCall, rpcEnvelope } from '../lib/rpcClient.mjs';
import { ddpCall, hasWebSocket } from '../lib/ddpClient.mjs';

const needsSocket = { skip: hasWebSocket ? false : 'needs a global WebSocket (Node 22+)' };

test('account-to-patient linking', async function(t) {
  const owner = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-link-owner', roles: ['user', 'patient'] });
  const stranger = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-link-stranger', roles: ['user', 'patient'] });
  const clinician = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-link-clinician', roles: ['healthcare practitioner'] });
  const ownerOptions = { token: owner.token };
  const strangerOptions = { token: stranger.token };

  const ownerPatientId = (await rpcCall('rpcTest.accessControlFixture', { action: 'linkNewPatient' }, ownerOptions)).patientId;
  const strangerPatientId = (await rpcCall('rpcTest.accessControlFixture', { action: 'linkNewPatient' }, strangerOptions)).patientId;
  const createdPatients = [];
  // The fixed-name accounts are reused across runs: start from a known state.
  await rpcCall('rpcTest.accessControlFixture', { action: 'clearPractitionerLinks' }, strangerOptions);

  async function linkedPatientOf(options) {
    return (await rpcCall('rpcTest.accessControlFixture', { action: 'whoAmI' }, options)).patientId;
  }

  t.after(async function() {
    await rpcEnvelope('rpcTest.accessControlFixture', {
      action: 'cleanup', patientIds: [ownerPatientId, strangerPatientId].concat(createdPatients)
    }, ownerOptions);
  });

  await t.test('users.linkPatient: an account cannot link itself to another patient\'s record', needsSocket, async function() {
    const outcome = await ddpCall('users.linkPatient', [ownerPatientId], { loginToken: stranger.token });
    assert.ok(outcome.error, 'must refuse');
    assert.equal(await linkedPatientOf(strangerOptions), strangerPatientId, 'the account is still linked to its own record');
  });

  await t.test('users.linkPatient: naming the record in an import run does not make it yours', needsSocket, async function() {
    await rpcEnvelope('importRuns.start', { runData: { importType: 'fhir-bundle', origin: 'access-test', createdPatientIds: [ownerPatientId] } }, strangerOptions);
    const outcome = await ddpCall('users.linkPatient', [ownerPatientId], { loginToken: stranger.token });
    assert.ok(outcome.error, 'must refuse');
    assert.equal(await linkedPatientOf(strangerOptions), strangerPatientId);
  });

  await t.test('patients.insert: a client-chosen id is ignored for a patient account', async function() {
    const inserted = await rpcCall('patients.insert', { id: ownerPatientId, name: [{ given: ['Collision'], family: 'Attempt' }] }, strangerOptions);
    createdPatients.push(inserted);
    assert.notEqual(inserted, ownerPatientId, 'the new record must not take the other patient\'s id');
  });

  await t.test('users.linkPatient: an account can link itself to a record it created', needsSocket, async function() {
    const mine = await rpcCall('patients.insert', { name: [{ given: ['Second'], family: 'Record' }] }, strangerOptions);
    createdPatients.push(mine);
    const outcome = await ddpCall('users.linkPatient', [mine], { loginToken: stranger.token });
    assert.equal(outcome.error, undefined, 'linking an own-created record works: ' + JSON.stringify(outcome.error));
    assert.equal(await linkedPatientOf(strangerOptions), mine);
    // and back, for the tests below
    await rpcCall('rpcTest.accessControlFixture', { action: 'relinkPatient', patientIds: [strangerPatientId] }, strangerOptions);
    assert.equal(await linkedPatientOf(strangerOptions), strangerPatientId);
  });

  await t.test('patients.link: both records must be the caller\'s', async function() {
    const refused = await rpcEnvelope('patients.link', { patientIdA: strangerPatientId, patientIdB: ownerPatientId }, strangerOptions);
    assert.ok(refused.error, 'linking your record to another patient\'s must be refused');

    const mine = await rpcCall('patients.insert', { name: [{ given: ['Third'], family: 'Record' }] }, strangerOptions);
    createdPatients.push(mine);
    const allowed = await rpcEnvelope('patients.link', { patientIdA: strangerPatientId, patientIdB: mine }, strangerOptions);
    assert.equal(allowed.error, undefined, 'linking two of your own records works: ' + JSON.stringify(allowed.error));

    const byClinician = await rpcEnvelope('patients.link', { patientIdA: strangerPatientId, patientIdB: ownerPatientId }, { token: clinician.token });
    assert.equal(byClinician.error, undefined, 'a clinician may link any two records');
    await rpcEnvelope('patients.unlink', { patientIdA: strangerPatientId, patientIdB: ownerPatientId }, { token: clinician.token });
  });

  await t.test('patientLinks.searchCandidates: a patient account is offered only records created for it', async function() {
    const mine = await rpcCall('patients.insert', { name: [{ text: 'Access Candidate', given: ['Access'], family: 'Candidate' }] }, strangerOptions);
    createdPatients.push(mine);
    const found = await rpcCall('patientLinks.searchCandidates', { searchText: 'Access', limit: 25 }, strangerOptions);
    const ids = found.map(function(row) { return row._id; });
    assert.ok(ids.includes(mine), 'a record the account created is offered');
    assert.equal(ids.includes(ownerPatientId), false, 'another patient\'s record is not');
    assert.equal(JSON.stringify(found).includes(ownerPatientId), false);

    const byClinician = await rpcCall('patientLinks.searchCandidates', { searchText: 'Access Fixture', limit: 25 }, { token: clinician.token });
    assert.ok(byClinician.length > 0, 'a clinician searches the whole roster');
  });

  await t.test('a patient account cannot make itself a practitioner', async function() {
    for (const [method, params] of [
      ['users.setAsPractitioner', { isPractitioner: true }],
      ['users.linkPractitionerId', { practitionerId: 'access-test-any-practitioner' }],
      ['users.linkPractitionerRoleId', { practitionerRoleId: 'access-test-any-role' }],
      ['debug.linkCurrentUserToCMO', {}]
    ]) {
      const outcome = await rpcEnvelope(method, params, strangerOptions);
      assert.ok(outcome.error, method + ' must refuse a patient account');
    }
    const me = await rpcCall('rpcTest.accessControlFixture', { action: 'whoAmI' }, strangerOptions);
    assert.equal(me.practitionerId, null);
    assert.notEqual(me.isPractitioner, true);
  });

  await t.test('the browser cannot write the account\'s patient link or practitioner flag', needsSocket, async function() {
    const update = await ddpCall('/users/update', [{ _id: stranger.userId }, { $set: { 'profile.patientId': ownerPatientId, 'profile.isPractitioner': true } }], { loginToken: stranger.token });
    assert.ok(update.error, 'a direct profile write must be refused');
    const me = await rpcCall('rpcTest.accessControlFixture', { action: 'whoAmI' }, strangerOptions);
    assert.notEqual(me.profilePatientId, ownerPatientId);
    assert.notEqual(me.isPractitioner, true);
  });
});
