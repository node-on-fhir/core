// tests/rpc/methods/fhirReadGaps.test.mjs
//
// Read routes of the FHIR REST API that skipped the patient-compartment check
// the ordinary read and search apply (security sweep 2026-12-22, found while
// fixing C-3): $match, version read and instance history. Against a booted
// dev/TEST_RUN server; uses rpcTest.accessControlFixture. Self-cleaning.
//
//   node --test tests/rpc/methods/fhirReadGaps.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { rpcCall, rpcEnvelope, BASE_URL } from '../lib/rpcClient.mjs';

const FHIR = BASE_URL + '/baseR4';

async function fhir(method, path, token, body) {
  const headers = { 'Accept': 'application/fhir+json' };
  if (token) { headers['Authorization'] = 'Bearer ' + token; }
  if (body !== undefined) { headers['Content-Type'] = 'application/fhir+json'; }
  const response = await fetch(FHIR + path, {
    method, headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8000)
  });
  const text = await response.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (parseError) { json = null; }
  return { status: response.status, json: json };
}

function entryIds(result) {
  return ((result.json && result.json.entry) || []).map(function(entry) { return entry.resource && entry.resource.id; });
}

test('FHIR read routes outside the ordinary read and search', async function(t) {
  const owner = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-gaps-owner', roles: ['user', 'patient'] });
  const stranger = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-gaps-stranger', roles: ['user', 'patient'] });
  const clinician = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-gaps-clinician', roles: ['healthcare practitioner'] });
  const ownerOptions = { token: owner.token };

  const ownerPatientId = (await rpcCall('rpcTest.accessControlFixture', { action: 'linkNewPatient' }, ownerOptions)).patientId;
  const strangerPatientId = (await rpcCall('rpcTest.accessControlFixture', { action: 'linkNewPatient' }, { token: stranger.token })).patientId;

  const seeded = await fhir('POST', '/Observation', clinician.token, {
    resourceType: 'Observation', status: 'final', code: { text: 'access-test observation' }, subject: { reference: 'Patient/' + ownerPatientId }
  });
  assert.equal(seeded.status, 201);
  const observationId = seeded.json.id;

  t.after(async function() {
    await fhir('DELETE', '/Observation/' + observationId, clinician.token).catch(function() { return null; });
    await rpcEnvelope('rpcTest.accessControlFixture', { action: 'cleanup', patientIds: [ownerPatientId, strangerPatientId] }, ownerOptions);
  });

  await t.test('$match on Patient: a patient account finds only its own record', async function() {
    const body = { resourceType: 'Patient', name: [{ text: 'Access Fixture' }] };
    const asStranger = await fhir('POST', '/Patient/$match', stranger.token, body);
    assert.equal(entryIds(asStranger).includes(ownerPatientId), false, 'another patient\'s record must not be returned');
    assert.equal(JSON.stringify(asStranger.json).includes(ownerPatientId), false);

    const asOwner = await fhir('POST', '/Patient/$match', owner.token, body);
    assert.deepEqual(entryIds(asOwner), [ownerPatientId]);

    const asClinician = await fhir('POST', '/Patient/$match', clinician.token, body);
    assert.ok(entryIds(asClinician).includes(ownerPatientId));
    assert.ok(entryIds(asClinician).includes(strangerPatientId));
  });

  await t.test('$match treats the name as text, not as a regular expression', async function() {
    const asClinician = await fhir('POST', '/Patient/$match', clinician.token, { resourceType: 'Patient', name: [{ text: '^Access F.xture$' }] });
    assert.deepEqual(entryIds(asClinician), [], 'a pattern must not match');
  });

  await t.test('version read: only inside the caller\'s compartment', async function(t2) {
    const asOwner = await fhir('GET', '/Observation/' + observationId + '/_history/1', owner.token);
    if (asOwner.status === 501) {
      t2.skip('this settings profile does not enable vread for Observation');
      return;
    }
    assert.equal(asOwner.status, 200);
    assert.equal(asOwner.json.id, observationId);
    const asStranger = await fhir('GET', '/Observation/' + observationId + '/_history/1', stranger.token);
    assert.equal(asStranger.status, 403);
    assert.equal(JSON.stringify(asStranger.json).includes(ownerPatientId), false);
  });

  await t.test('instance history: only inside the caller\'s compartment', async function(t2) {
    const asStranger = await fhir('GET', '/Observation/' + observationId + '/_history', stranger.token);
    if (asStranger.status === 404 || asStranger.status === 204) {
      t2.skip('this settings profile does not enable history-instance for Observation');
      return;
    }
    assert.equal(asStranger.status, 403);
    const asOwner = await fhir('GET', '/Observation/' + observationId + '/_history', owner.token);
    assert.equal(asOwner.status, 200);
    assert.deepEqual(entryIds(asOwner), [observationId]);
  });
});
