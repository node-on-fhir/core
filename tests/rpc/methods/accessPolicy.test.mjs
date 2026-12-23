// tests/rpc/methods/accessPolicy.test.mjs
//
// The access list is built from access-policy packs on every boot, with no
// environment variable (fable spec 2026-12-22-access-policy-packs-design),
// against a booted dev/TEST_RUN server started WITHOUT
// INITIALIZE_CONSENT_ENGINE. Uses rpcTest.accessPolicy to question the live
// list and rpcTest.accessControlFixture to seed a consent.
//
//   node --test tests/rpc/methods/accessPolicy.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { rpcCall, rpcEnvelope } from '../lib/rpcClient.mjs';

test('access policy packs', async function(t) {
  const user = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-policy-user', roles: ['user', 'patient'] });
  const admin = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-policy-admin', roles: ['admin'] });
  const options = { token: user.token };
  function check(role, resource, label, actionName) {
    return rpcCall('rpcTest.accessPolicy', { action: 'check', role: role, resource: resource, label: label, actionName: actionName || 'access' }, options);
  }

  await t.test('the default pack is in force with no environment variable', async function() {
    const { summary } = await rpcCall('accessPolicy.summary', {}, { token: admin.token });
    assert.deepEqual(summary.packs, ['default']);
    assert.equal(summary.owner, 'core');
    assert.ok(summary.grants >= 190, 'about 194 grants, got ' + summary.grants);
    for (const role of ['citizen', 'patient', 'healthcare practitioner', 'healthcare provider', 'SYSTEM']) {
      assert.ok(summary.roles.includes(role), role);
    }
  });

  await t.test('the summary is for administrators', async function() {
    const outcome = await rpcEnvelope('accessPolicy.summary', {}, options);
    assert.ok(outcome.error, 'a non-administrator must be refused');
  });

  await t.test('reseeding the consent engine does not change the access list', async function() {
    const before = (await rpcCall('accessPolicy.summary', {}, { token: admin.token })).summary;
    await rpcCall('consentEngine.initInfrastructure', {}, options);
    const after = (await rpcCall('accessPolicy.summary', {}, { token: admin.token })).summary;
    assert.deepEqual(after.packs, before.packs);
    assert.equal(after.grants, before.grants);
  });

  await t.test('breadth is unchanged: a patient reaches its 27 resource types, a clinician all 53', async function() {
    const snapshot = await rpcCall('rpcTest.accessPolicy', { action: 'snapshot' }, options);
    assert.equal(Object.keys(snapshot.roles.patient).length, 27);
    assert.ok(Object.keys(snapshot.roles['healthcare practitioner']).length >= 53);
    assert.equal((await check('patient', 'Observation', 'normal')).granted, true);
    assert.equal((await check('patient', 'Group', 'normal')).granted, false, 'not in the patient list');
    assert.equal((await check('healthcare practitioner', 'Group', 'normal')).granted, true);
  });

  await t.test('a restricted directory entry is hidden from citizens and patients, and shown to clinicians', async function() {
    for (const resource of ['Location', 'Organization', 'HealthcareService', 'Practitioner', 'PractitionerRole', 'Endpoint']) {
      assert.equal((await check('citizen', resource, 'restricted')).granted, false, 'citizen ' + resource);
      assert.equal((await check('citizen', resource, 'unrestricted')).granted, true, 'citizen sees unrestricted ' + resource);
      assert.equal((await check('healthcare practitioner', resource, 'restricted')).granted, true, 'practitioner ' + resource);
      assert.equal((await check('healthcare practitioner', resource, 'very restricted')).granted, false, 'practitioner clearance stops at restricted');
    }
    for (const resource of ['Location', 'Organization', 'Practitioner', 'PractitionerRole']) {
      assert.equal((await check('patient', resource, 'restricted')).granted, false, 'patient ' + resource);
      assert.equal((await check('patient', resource, 'normal')).granted, true, 'patient sees normal ' + resource);
    }
  });

  await t.test('an unlabelled directory entry is hidden from a citizen', async function() {
    assert.equal((await check('citizen', 'Location', undefined)).granted, false);
    assert.equal((await check('patient', 'Location', undefined)).granted, true, 'unlabelled ranks as normal');
  });

  await t.test('depth from the hand-written consents', async function() {
    assert.equal((await check('healthcare provider', 'Patient', 'restricted')).granted, false, 'ConsentClinicianPatient: up to normal');
    assert.equal((await check('healthcare provider', 'Patient', 'normal')).granted, true);
    assert.equal((await check('healthcare provider', 'Organization', 'restricted')).granted, true, 'ConsentClinicianOrg: up to restricted');
    assert.equal((await check('healthcare provider', 'Patient', 'normal', 'correct')).granted, true);
    assert.equal((await check('healthcare practitioner', 'Patient', 'normal', 'correct')).granted, false, 'no consent grants a practitioner correct');
    assert.equal((await check('citizen', 'Patient', 'unrestricted')).granted, true, 'ConsentAnonPatient');
    assert.equal((await check('citizen', 'Patient', 'normal')).granted, false);
  });

  await t.test('a consent a user writes never becomes a role grant', async function() {
    const before = (await rpcCall('accessPolicy.summary', {}, { token: admin.token })).summary.grants;
    const patientId = (await rpcCall('rpcTest.accessControlFixture', { action: 'linkNewPatient' }, options)).patientId;
    const planted = await rpcCall('consents.save', {
      resourceType: 'Consent', id: 'access-test-planted-grant', status: 'active',
      patient: { reference: 'Patient/' + patientId },
      category: [{ coding: [{ code: 'IDSCL' }] }],
      provision: { type: 'deny', provision: [{
        type: 'permit', actor: [{ role: { coding: [{ display: 'citizen' }] } }],
        action: [{ coding: [{ code: 'access' }] }], securityLabel: [{ code: 'V' }], class: [{ code: 'AuditEvent' }]
      }] }
    }, options);
    try {
      await rpcCall('consentEngine.initAccessControlList', {}, { token: admin.token });
      assert.equal((await rpcCall('accessPolicy.summary', {}, { token: admin.token })).summary.grants, before);
      assert.equal((await check('citizen', 'AuditEvent', 'unrestricted')).granted, false);
    } finally {
      await rpcEnvelope('consents.revoke', { consentId: planted }, options);
      await rpcEnvelope('rpcTest.accessControlFixture', { action: 'cleanup', patientIds: [patientId], recordIds: [] }, options);
    }
  });
});
