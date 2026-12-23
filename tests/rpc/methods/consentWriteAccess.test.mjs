// tests/rpc/methods/consentWriteAccess.test.mjs
//
// Who may create, change and remove Consent records through consents.save,
// consents.revoke, consents.create, consents.updateById and
// consents.removeById (security sweep 2026-12-22, H-9), against a booted
// dev/TEST_RUN server. Uses rpcTest.accessControlFixture for two accounts
// linked to two throwaway patients. Self-cleaning.
//
//   node --test tests/rpc/methods/consentWriteAccess.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { rpcCall, rpcEnvelope } from '../lib/rpcClient.mjs';

test('consent write access', async function(t) {
  const owner = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-consent-owner', roles: ['user', 'patient'] });
  const stranger = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-consent-stranger', roles: ['user', 'patient'] });
  const clinician = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-consent-clinician', roles: ['healthcare practitioner'] });
  const admin = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-consent-admin', roles: ['admin'] });
  const ownerOptions = { token: owner.token };
  const strangerOptions = { token: stranger.token };

  const ownerPatientId = (await rpcCall('rpcTest.accessControlFixture', { action: 'linkNewPatient' }, ownerOptions)).patientId;
  const strangerPatientId = (await rpcCall('rpcTest.accessControlFixture', { action: 'linkNewPatient' }, strangerOptions)).patientId;
  const ownerReference = { reference: 'Patient/' + ownerPatientId };
  const recordIds = [];
  const created = [];

  async function seedConsent(extra) {
    const seeded = await rpcCall('rpcTest.accessControlFixture', {
      action: 'seedRecord', collection: 'Consents',
      record: Object.assign({ resourceType: 'Consent', status: 'active', patient: ownerReference }, extra || {})
    }, ownerOptions);
    recordIds.push(seeded.recordId);
    return seeded.recordId;
  }
  async function stored(recordId) {
    return (await rpcCall('rpcTest.accessControlFixture', { action: 'readRecord', collection: 'Consents', recordId: recordId }, ownerOptions)).record;
  }

  t.after(async function() {
    for (const consentId of created) {
      await rpcEnvelope('consents.removeById', { consentId: consentId }, { token: admin.token });
    }
    await rpcEnvelope('rpcTest.accessControlFixture', {
      action: 'cleanup', patientIds: [ownerPatientId, strangerPatientId], recordIds: recordIds
    }, ownerOptions);
  });

  await t.test('another patient account cannot change, move or remove this patient\'s consent', async function() {
    const consentId = await seedConsent();
    const attempts = [
      ['consents.updateById', { consentId: consentId, consentData: { status: 'rejected' } }],
      ['consents.updateById', { consentId: consentId, consentData: { patient: { reference: 'Patient/' + strangerPatientId } } }],
      ['consents.updateById', { consentId: consentId, consentData: { 'patient.reference': 'Patient/' + strangerPatientId } }],
      ['consents.removeById', { consentId: consentId }],
      ['consents.revoke', { consentId: consentId }]
    ];
    for (const [method, params] of attempts) {
      const outcome = await rpcEnvelope(method, params, strangerOptions);
      assert.ok(outcome.error, method + ' must refuse, got ' + JSON.stringify(outcome.result));
    }
    const after = await stored(consentId);
    assert.ok(after, 'the consent is still there');
    assert.equal(after.status, 'active');
    assert.equal(after.patient.reference, ownerReference.reference);
  });

  await t.test('another patient account cannot file a consent on this patient', async function() {
    for (const method of ['consents.create', 'consents.save']) {
      const outcome = await rpcEnvelope(method, { resourceType: 'Consent', status: 'active', patient: ownerReference }, strangerOptions);
      assert.ok(outcome.error, method + ' must refuse, got ' + JSON.stringify(outcome.result));
    }
  });

  await t.test('a consent that names no patient is refused for a patient account', async function() {
    const outcome = await rpcEnvelope('consents.save', {
      resourceType: 'Consent', status: 'active', category: [{ coding: [{ code: 'IDSCL' }] }],
      provision: { type: 'deny', provision: [{ type: 'permit', actor: [{ role: { coding: [{ display: 'patient' }] } }], class: [{ code: 'AuditEvent' }] }] }
    }, strangerOptions);
    assert.ok(outcome.error, 'must refuse, got ' + JSON.stringify(outcome.result));
  });

  await t.test('signed out: every method refuses', async function() {
    const consentId = await seedConsent();
    for (const [method, params] of [
      ['consents.save', { resourceType: 'Consent', patient: ownerReference }],
      ['consents.create', { resourceType: 'Consent', patient: ownerReference }],
      ['consents.updateById', { consentId: consentId, consentData: { status: 'rejected' } }],
      ['consents.removeById', { consentId: consentId }],
      ['consents.revoke', { consentId: consentId }]
    ]) {
      const outcome = await rpcEnvelope(method, params);
      assert.ok(outcome.error, method + ' must refuse a signed-out caller');
    }
    assert.equal((await stored(consentId)).status, 'active');
  });

  await t.test('the patient\'s own account manages its consents', async function() {
    const consentId = await rpcCall('consents.create', { resourceType: 'Consent', status: 'draft', patient: ownerReference }, ownerOptions);
    created.push(consentId);
    assert.equal(typeof consentId, 'string');
    await rpcCall('consents.updateById', { consentId: consentId, consentData: { status: 'active' } }, ownerOptions);
    const moved = await rpcEnvelope('consents.updateById', { consentId: consentId, consentData: { patient: { reference: 'Patient/' + strangerPatientId } } }, ownerOptions);
    assert.ok(moved.error, 'cannot move its own consent onto another patient');
    assert.equal(await rpcCall('consents.removeById', { consentId: consentId }, ownerOptions), 1);
    created.pop();

    const saved = await rpcCall('consents.save', { resourceType: 'Consent', status: 'active', patient: ownerReference }, ownerOptions);
    created.push(saved);
    assert.equal(await rpcCall('consents.revoke', { consentId: saved }, ownerOptions), 1);
    created.pop();
  });

  await t.test('a clinician manages any patient\'s consent', async function() {
    const consentId = await seedConsent();
    await rpcCall('consents.updateById', { consentId: consentId, consentData: { status: 'inactive' } }, { token: clinician.token });
    assert.equal((await stored(consentId)).status, 'inactive');
  });

  await t.test('only an administrator changes the seeded access-control defaults', async function() {
    const seededId = await seedConsent({ id: 'ConsentPatientOwner', status: 'active' });
    for (const account of [owner, clinician]) {
      const update = await rpcEnvelope('consents.updateById', { consentId: seededId, consentData: { status: 'inactive' } }, { token: account.token });
      assert.ok(update.error, 'must refuse a non-administrator');
      const remove = await rpcEnvelope('consents.revoke', { consentId: seededId }, { token: account.token });
      assert.ok(remove.error, 'must refuse a non-administrator');
    }
    const claim = await rpcEnvelope('consents.create', { resourceType: 'Consent', id: 'ConsentPatientOwner', patient: ownerReference }, ownerOptions);
    assert.ok(claim.error, 'a patient account cannot create a consent under a seeded id');
    assert.equal((await stored(seededId)).status, 'active');
    await rpcCall('consents.updateById', { consentId: seededId, consentData: { status: 'inactive' } }, { token: admin.token });
    assert.equal((await stored(seededId)).status, 'inactive');
  });
});
