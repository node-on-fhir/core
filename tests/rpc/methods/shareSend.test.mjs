// tests/rpc/methods/shareSend.test.mjs
//
// share.send (security sweep 2026-12-22, H-6), against a booted dev/TEST_RUN
// server: only a record the caller may read can be shared, and the
// destination goes through the outbound guard (no loopback or private
// addresses). Before the fix any signed-in account could post any record, by
// id, to any URL, and got the destination's reply back.
// Uses rpcTest.accessControlFixture. Self-cleaning. No request leaves the
// machine: every destination here is refused before a fetch, or is loopback.
//
//   node --test tests/rpc/methods/shareSend.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { rpcCall, rpcEnvelope } from '../lib/rpcClient.mjs';

const BASE_URL = process.env.RPC_BASE_URL || 'http://localhost:3000';
const LOOPBACK = BASE_URL.replace('localhost', '127.0.0.1') + '/baseR4';
const TITLE = 'access-test share note';

test('share.send', async function(t) {
  const owner = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-share-owner', roles: ['user', 'patient'] });
  const stranger = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-share-stranger', roles: ['user', 'patient'] });
  const clinician = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-share-clinician', roles: ['healthcare practitioner'] });
  const ownerOptions = { token: owner.token };
  const strangerOptions = { token: stranger.token };

  const ownerPatientId = (await rpcCall('rpcTest.accessControlFixture', { action: 'linkNewPatient' }, ownerOptions)).patientId;
  const strangerPatientId = (await rpcCall('rpcTest.accessControlFixture', { action: 'linkNewPatient' }, strangerOptions)).patientId;
  const composition = await rpcCall('rpcTest.accessControlFixture', {
    action: 'seedRecord', collection: 'Compositions',
    record: { resourceType: 'Composition', status: 'final', title: TITLE, subject: { reference: 'Patient/' + ownerPatientId } }
  }, ownerOptions);

  t.after(async function() {
    await rpcEnvelope('rpcTest.accessControlFixture', {
      action: 'cleanup', patientIds: [ownerPatientId, strangerPatientId], recordIds: [composition.recordId]
    }, ownerOptions);
  });

  function share(options, overrides) {
    return rpcEnvelope('share.send', Object.assign({
      endpointUrl: 'https://fhir.example.org/baseR4', resourceId: composition.recordId, resourceType: 'Composition'
    }, overrides || {}), options);
  }

  await t.test('signed out: refused', async function() {
    const outcome = await share(undefined);
    assert.ok(outcome.error);
  });

  await t.test('loopback, private and metadata destinations are refused, for a clinician too', async function() {
    for (const endpointUrl of [LOOPBACK, 'http://localhost:9/fhir', 'http://10.0.0.5/fhir', 'http://192.168.1.10/fhir',
      'http://169.254.169.254/latest/meta-data', 'http://[::1]/fhir', 'file:///etc/passwd', 'ftp://example.org/fhir']) {
      for (const options of [ownerOptions, { token: clinician.token }]) {
        const outcome = await share(options, { endpointUrl: endpointUrl });
        assert.ok(outcome.error, endpointUrl + ' must be refused');
        assert.equal(get(outcome, 'error.data.error'), 'unsafe-endpoint', endpointUrl + ': ' + JSON.stringify(outcome.error));
        assert.equal(JSON.stringify(outcome).includes('OperationOutcome'), false, 'no destination reply came back');
      }
    }
  });

  await t.test('another patient account cannot share this patient\'s record: it is reported as not found', async function() {
    const outcome = await share(strangerOptions, { endpointUrl: 'https://203.0.113.10/baseR4' });
    assert.ok(outcome.error);
    assert.equal(get(outcome, 'error.data.error'), 'not-found', JSON.stringify(outcome.error));
    assert.equal(JSON.stringify(outcome).includes(TITLE), false);
  });

  await t.test('collections that are not FHIR resources cannot be reached through the type name', async function() {
    for (const resourceType of ['OAuthClient', 'user', 'ImportRun', '../Patient', 'Consent$']) {
      const outcome = await share({ token: clinician.token }, { endpointUrl: 'https://203.0.113.10/baseR4', resourceType: resourceType, resourceId: 'anything' });
      assert.ok(outcome.error, resourceType);
      assert.ok(['collection-not-found', 'not-found'].includes(get(outcome, 'error.data.error')), resourceType + ': ' + JSON.stringify(outcome.error));
    }
  });
});

function get(object, path) {
  return path.split('.').reduce(function(value, key) { return value === undefined || value === null ? undefined : value[key]; }, object);
}
