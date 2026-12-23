// tests/rpc/methods/fhirWriteAuthorization.test.mjs
//
// Who may create, update, patch and delete through the FHIR REST API
// (security sweep 2026-12-22, finding C-3), against a booted dev/TEST_RUN
// server:
//   - a patient account writes only inside its own patient's compartment, and
//     cannot move a record out of it
//   - it cannot write shared directory resources (Organization, ...)
//   - an OAuth token needs a write scope for the type
//   - clinicians and administrators are not restricted to a compartment
// Uses rpcTest.accessControlFixture for two accounts linked to two throwaway
// patients. Self-cleaning.
//
//   node --test tests/rpc/methods/fhirWriteAuthorization.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { rpcCall, rpcEnvelope, BASE_URL } from '../lib/rpcClient.mjs';
import { approveAtPicker } from '../lib/oauthCode.mjs';

const FHIR = BASE_URL + '/baseR4';
const REDIRECT_URI = 'https://rpc-test.example/cb';
const OAUTH_PATIENT = 'rpc-test-patient';   // the patient tests/rpc/lib/oauthCode.mjs approves for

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

function observation(patientId, extra) {
  return Object.assign({
    resourceType: 'Observation',
    status: 'final',
    code: { text: 'access-test observation' },
    subject: patientId ? { reference: 'Patient/' + patientId } : undefined
  }, extra || {});
}

test('FHIR write authorization', async function(t) {
  const owner = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-fhir-owner', roles: ['user', 'patient'] });
  const stranger = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-fhir-stranger', roles: ['user', 'patient'] });
  const clinician = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-fhir-clinician', roles: ['healthcare practitioner'] });
  const admin = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-fhir-admin', roles: ['admin'] });
  const ownerOptions = { token: owner.token };

  const ownerPatientId = (await rpcCall('rpcTest.accessControlFixture', { action: 'linkNewPatient' }, ownerOptions)).patientId;
  const strangerPatientId = (await rpcCall('rpcTest.accessControlFixture', { action: 'linkNewPatient' }, { token: stranger.token })).patientId;
  const created = [];   // [resourceType, id] to delete afterwards

  async function createAs(token, resource) {
    const result = await fhir('POST', '/' + resource.resourceType, token, resource);
    if (result.status === 201 && result.json && result.json.id) { created.push([resource.resourceType, result.json.id]); }
    return result;
  }
  async function stored(resourceType, id) {
    return (await fhir('GET', '/' + resourceType + '/' + id, clinician.token)).json;
  }

  const seeded = await createAs(clinician.token, observation(ownerPatientId));
  assert.equal(seeded.status, 201, 'a clinician can create an Observation for any patient');
  const ownerObservationId = seeded.json.id;

  t.after(async function() {
    for (const [resourceType, id] of created) {
      await fhir('DELETE', '/' + resourceType + '/' + id, clinician.token).catch(function() { return null; });
    }
    await rpcEnvelope('rpcTest.accessControlFixture', { action: 'cleanup', patientIds: [ownerPatientId, strangerPatientId] }, ownerOptions);
  });

  await t.test('create: a patient account cannot create a record on another patient', async function() {
    const planted = await createAs(stranger.token, observation(ownerPatientId));
    assert.equal(planted.status, 403);
  });

  await t.test('create: a patient account cannot create a record with no patient, or with a second patient reference', async function() {
    assert.equal((await createAs(stranger.token, observation(null))).status, 403);
    const mixed = observation(strangerPatientId, { patient: { reference: 'Patient/' + ownerPatientId } });
    assert.equal((await createAs(stranger.token, mixed)).status, 403, 'every patient reference on the record must be the caller\'s own');
  });

  await t.test('create: a patient account can create a record on its own patient', async function() {
    const mine = await createAs(owner.token, observation(ownerPatientId));
    assert.equal(mine.status, 201);
    assert.equal(mine.json.subject.reference, 'Patient/' + ownerPatientId);
  });

  await t.test('create: a patient account cannot write shared directory resources; a clinician can', async function() {
    const organization = { resourceType: 'Organization', name: 'access-test organization' };
    assert.equal((await createAs(owner.token, organization)).status, 403);
    assert.equal((await createAs(clinician.token, organization)).status, 201);
  });

  await t.test('create: an administrator is not restricted to a compartment', async function() {
    assert.equal((await createAs(admin.token, observation(null))).status, 201);
  });

  await t.test('update: a patient account can change its own record but cannot move it to another patient', async function() {
    const edited = await fhir('PUT', '/Observation/' + ownerObservationId, owner.token, observation(ownerPatientId, { id: ownerObservationId, status: 'amended' }));
    assert.equal(edited.status, 200);
    assert.equal((await stored('Observation', ownerObservationId)).status, 'amended');

    const moved = await fhir('PUT', '/Observation/' + ownerObservationId, owner.token, observation(strangerPatientId, { id: ownerObservationId }));
    assert.equal(moved.status, 403);
    assert.equal((await stored('Observation', ownerObservationId)).subject.reference, 'Patient/' + ownerPatientId);
  });

  await t.test('update: another patient account cannot overwrite the record, even claiming it as its own', async function() {
    const taken = await fhir('PUT', '/Observation/' + ownerObservationId, stranger.token, observation(strangerPatientId, { id: ownerObservationId }));
    assert.equal(taken.status, 403);
    assert.equal((await stored('Observation', ownerObservationId)).subject.reference, 'Patient/' + ownerPatientId);
  });

  await t.test('update: the body id must be the id in the URL', async function() {
    const mismatched = await fhir('PUT', '/Observation/' + ownerObservationId, owner.token, observation(ownerPatientId, { id: 'access-test-some-other-id' }));
    assert.equal(mismatched.status, 400);
    assert.equal((await stored('Observation', ownerObservationId)).id, ownerObservationId);
  });

  await t.test('update-as-create: a patient account cannot create a record on another patient by PUT', async function() {
    const newId = 'access-test-put-create-' + Date.now();
    const planted = await fhir('PUT', '/Observation/' + newId, stranger.token, observation(ownerPatientId, { id: newId }));
    if (planted.status === 201 || planted.status === 200) { created.push(['Observation', newId]); }
    assert.equal(planted.status, 403);
  });

  await t.test('patch: status may be patched; the subject and ids may not', async function(t2) {
    const probe = await fhir('PATCH', '/Observation/' + ownerObservationId + '?status', owner.token, { status: 'final' });
    if (probe.status === 501) {
      t2.skip('this settings profile does not enable the patch interaction for Observation');
      return;
    }
    assert.equal(probe.status, 200);
    assert.equal((await stored('Observation', ownerObservationId)).status, 'final');

    const victim = await createAs(clinician.token, observation(strangerPatientId));
    const victimMongoId = victim.json.id;

    const moved = await fhir('PATCH', '/Observation/' + ownerObservationId + '?subject.reference', owner.token, { subject: { reference: 'Patient/' + strangerPatientId } });
    assert.equal(moved.status, 403);
    assert.equal((await stored('Observation', ownerObservationId)).subject.reference, 'Patient/' + ownerPatientId);

    const foreignId = await fhir('PATCH', '/Observation/' + ownerObservationId + '?_id&status', owner.token, { _id: victimMongoId, status: 'entered-in-error' });
    assert.equal(foreignId.status, 400);
    assert.equal((await stored('Observation', victimMongoId)).status, 'final', 'the other patient\'s record must be untouched');

    const byStranger = await fhir('PATCH', '/Observation/' + ownerObservationId + '?status', stranger.token, { status: 'entered-in-error' });
    assert.equal(byStranger.status, 403);
  });

  await t.test('an OAuth token needs a write scope for the type, and stays inside its patient', async function() {
    const registration = await fetch(BASE_URL + '/oauth/registration', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_name: 'access-test-write-scope-client', redirect_uris: [REDIRECT_URI], grant_types: ['authorization_code'], response_types: ['code'], token_endpoint_auth_method: 'none' })
    });
    const client = await registration.json();
    async function tokenWithScope(scope) {
      const code = await approveAtPicker(client.client_id, REDIRECT_URI, scope);
      const response = await fetch(BASE_URL + '/oauth/token', {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code: code, client_id: client.client_id, redirect_uri: REDIRECT_URI })
      });
      return (await response.json()).access_token;
    }

    const readOnly = await tokenWithScope('patient/Observation.rs');
    assert.equal((await createAs(readOnly, observation(OAUTH_PATIENT))).status, 403, 'a read scope does not allow create');

    const readWrite = await tokenWithScope('patient/Observation.cruds');
    assert.equal((await createAs(readWrite, observation(ownerPatientId))).status, 403, 'a write scope does not reach another patient');
    assert.equal((await createAs(readWrite, { resourceType: 'Condition', subject: { reference: 'Patient/' + OAUTH_PATIENT }, code: { text: 'x' } })).status, 403, 'an Observation scope does not allow Condition');
    assert.equal((await createAs(readWrite, observation(OAUTH_PATIENT))).status, 201);
  });

  await t.test('delete: only inside the caller\'s compartment, and it actually removes the record', async function() {
    assert.equal((await fhir('DELETE', '/Observation/' + ownerObservationId, stranger.token)).status, 403);
    assert.ok(await stored('Observation', ownerObservationId), 'still there');

    assert.equal((await fhir('DELETE', '/Observation/' + ownerObservationId, owner.token)).status, 204);
    // (this server answers a read of a missing record with an empty 204)
    const afterDelete = await fhir('GET', '/Observation/' + ownerObservationId, clinician.token);
    assert.notEqual(afterDelete.status, 200);
    assert.equal(afterDelete.json, null, 'the record is gone');
  });
});
