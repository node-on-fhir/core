// tests/rpc/methods/portraits.test.mjs
//
// Portrait history + generation over POST /api/rpc against a booted
// dev/TEST_RUN server. Uses rpcTest.imageGenerationFixture for a fake
// provider and a throwaway patient. Self-cleaning (the patient, its portrait
// records, the saved key, and the in-memory settings are all restored); the
// two fixed-name test users are reused across runs.
//
//   node --test tests/rpc/methods/portraits.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { rpcCall, rpcEnvelope } from '../lib/rpcClient.mjs';

// Not a real image: the server stores and returns whatever base64 it is given.
const THUMB = 'dGh1bWJuYWlsLWJ5dGVz';
const ORIGINAL = 'b3JpZ2luYWwtYnl0ZXM=';

test('portraits + image generation', async function(t) {
  const admin = await rpcCall('rpcTest.mintLoginToken', { username: 'portrait-test-admin', roles: ['sysadmin'] });
  const stranger = await rpcCall('rpcTest.mintLoginToken', { username: 'portrait-test-user', roles: ['user'] });
  const adminOptions = { token: admin.token };
  const strangerOptions = { token: stranger.token };

  // A key left behind by an interrupted earlier run would skew the no-key test.
  const existingKeys = await rpcCall('userApiKeys.list', {}, adminOptions);
  for (const entry of existingKeys) {
    if (entry.provider === 'google') { await rpcCall('userApiKeys.remove', { keyId: entry.keyId }, adminOptions); }
  }

  await rpcCall('rpcTest.imageGenerationFixture', { action: 'install' }, adminOptions);
  const seeded = await rpcCall('rpcTest.imageGenerationFixture', { action: 'seedPatient' }, adminOptions);
  const patientId = seeded.patientId;
  let savedKeyId = null;
  let firstPortraitId = null;

  t.after(async function() {
    if (savedKeyId) { await rpcEnvelope('userApiKeys.remove', { keyId: savedKeyId }, adminOptions); }
    await rpcEnvelope('rpcTest.imageGenerationFixture', { action: 'cleanupPatient', patientId }, adminOptions);
    await rpcEnvelope('rpcTest.imageGenerationFixture', { action: 'uninstall' }, adminOptions);
  });

  await t.test('updatePhoto sets Patient.photo and records history', async function() {
    const result = await rpcCall('patients.updatePhoto', {
      patientId, photo: [{ contentType: 'image/jpeg', data: THUMB }],
      portrait: { source: 'upload', original: { contentType: 'image/jpeg', data: ORIGINAL } }
    }, adminOptions);
    assert.equal(result.historyRecorded, true);
    firstPortraitId = result.documentReferenceId;
    assert.equal(typeof firstPortraitId, 'string');
    const history = await rpcCall('portraits.history', { patientId }, adminOptions);
    assert.equal(history.length, 1);
    assert.equal(history[0].source, 'upload');
    assert.equal(history[0].documentReferenceId, firstPortraitId);
    assert.ok(!('data' in history[0]), 'history must not carry image data');
    assert.ok(!JSON.stringify(history).includes(ORIGINAL), 'history must not carry image data anywhere');
  });

  await t.test('portraits.get returns the stored original, not the thumbnail', async function() {
    const portrait = await rpcCall('portraits.get', { documentReferenceId: firstPortraitId }, adminOptions);
    assert.equal(portrait.data, ORIGINAL);
  });

  await t.test('a non-owner, non-admin user is refused everywhere', async function() {
    for (const [method, params] of [
      ['portraits.history', { patientId }],
      ['portraits.get', { documentReferenceId: firstPortraitId }],
      ['portraits.restore', { documentReferenceId: firstPortraitId }],
      ['imageGeneration.generatePortrait', { patientId, prompt: 'x' }],
      ['patients.updatePhoto', { patientId, photo: [{ contentType: 'image/jpeg', data: THUMB }] }]
    ]) {
      const envelope = await rpcEnvelope(method, params, strangerOptions);
      assert.ok(envelope.error, method + ' should be refused');
      assert.match(JSON.stringify(envelope.error), /not-authorized|only update the photo/i, method);
    }
    const history = await rpcCall('portraits.history', { patientId }, adminOptions);
    assert.equal(history.length, 1, 'a refused write must not add history');
  });

  await t.test('status reports no key, then generation is refused with the no-key message', async function() {
    const status = await rpcCall('imageGeneration.status', {}, adminOptions);
    assert.equal(status.enabled, true);
    assert.equal(status.hasProvider, true);
    assert.equal(status.hasKey, false);
    assert.equal(status.houseStyleName, 'Fixture Style');
    const envelope = await rpcEnvelope('imageGeneration.generatePortrait', { patientId, prompt: 'x' }, adminOptions);
    assert.match(JSON.stringify(envelope.error), /Add a Google API key/);
  });

  await t.test('with a saved key, generation returns one image and composes the layers', async function() {
    const saved = await rpcCall('userApiKeys.save', { provider: 'google', value: 'fixture-key-not-real' }, adminOptions);
    savedKeyId = saved.keyId;
    const status = await rpcCall('imageGeneration.status', {}, adminOptions);
    assert.equal(status.hasKey, true);

    const image = await rpcCall('imageGeneration.generatePortrait', { patientId, prompt: '  red bandana  ' }, adminOptions);
    assert.equal(image.contentType, 'image/jpeg');
    assert.ok(image.data.length > 0);
    assert.equal(image.provider, 'rpc-test-fake');
    assert.ok(!JSON.stringify(image).includes('fixture-key-not-real'), 'the key must never be returned');

    const call = await rpcCall('rpcTest.imageGenerationFixture', { action: 'lastCall' }, adminOptions);
    assert.equal(call.prompt, 'red bandana');
    assert.match(call.instructions, /FIXTURE HOUSE STYLE/);
    assert.match(call.instructions, /illustrated portrait/);
    assert.ok(call.instructions.indexOf('illustrated portrait') < call.instructions.indexOf('FIXTURE HOUSE STYLE'),
      'base instructions come before the house style');
    assert.equal(call.hasApiKey, true);
    assert.equal(call.hasReferenceImage, false);

    const history = await rpcCall('portraits.history', { patientId }, adminOptions);
    assert.equal(history.length, 1, 'generating must not save anything');
  });

  await t.test('a reference photo is rejected while allowReferencePhoto is off', async function() {
    const envelope = await rpcEnvelope('imageGeneration.generatePortrait', {
      patientId, prompt: 'x', referenceImage: { contentType: 'image/jpeg', data: THUMB }
    }, adminOptions);
    assert.match(JSON.stringify(envelope.error), /Reference photos are disabled/);
  });

  await t.test('a reference photo is passed through when allowReferencePhoto is on', async function() {
    await rpcCall('rpcTest.imageGenerationFixture', { action: 'install', allowReferencePhoto: true }, adminOptions);
    const status = await rpcCall('imageGeneration.status', {}, adminOptions);
    assert.equal(status.allowReferencePhoto, true);
    const image = await rpcCall('imageGeneration.generatePortrait', {
      patientId, prompt: 'me, illustrated', referenceImage: { contentType: 'image/jpeg', data: THUMB }
    }, adminOptions);
    assert.ok(image.data.length > 0);
    const call = await rpcCall('rpcTest.imageGenerationFixture', { action: 'lastCall' }, adminOptions);
    assert.equal(call.hasReferenceImage, true);
    await rpcCall('rpcTest.imageGenerationFixture', { action: 'install' }, adminOptions);
  });

  await t.test('provider failures map to plain messages', async function() {
    for (const [failWith, expected] of [
      ['invalid-key', /Google rejected your API key/],
      ['quota', /out of quota/],
      ['refused', /declined this prompt/],
      ['raw', /Generation failed/],
      ['empty', /declined this prompt/]
    ]) {
      await rpcCall('rpcTest.imageGenerationFixture', { action: 'install', failWith }, adminOptions);
      const envelope = await rpcEnvelope('imageGeneration.generatePortrait', { patientId, prompt: 'x' }, adminOptions);
      assert.ok(envelope.error, failWith + ' should fail');
      assert.match(JSON.stringify(envelope.error), expected, failWith);
    }
    await rpcCall('rpcTest.imageGenerationFixture', { action: 'install' }, adminOptions);
  });

  await t.test('saving a generated portrait, then restoring the first one', async function() {
    await rpcCall('patients.updatePhoto', {
      patientId, photo: [{ contentType: 'image/jpeg', data: THUMB }],
      portrait: {
        source: 'generated', original: { contentType: 'image/jpeg', data: THUMB },
        prompt: 'red bandana', provider: 'rpc-test-fake', model: 'fake-1'
      }
    }, adminOptions);
    let history = await rpcCall('portraits.history', { patientId }, adminOptions);
    assert.equal(history.length, 2);
    assert.equal(history[0].source, 'generated');
    assert.equal(history[0].prompt, 'red bandana');
    assert.equal(history[0].houseStyleName, 'Fixture Style');

    const restored = await rpcCall('portraits.restore', { documentReferenceId: firstPortraitId }, adminOptions);
    assert.equal(restored.restored, true);
    history = await rpcCall('portraits.history', { patientId }, adminOptions);
    assert.equal(history.length, 3);
    assert.equal(history[0].source, 'restored');
    const current = await rpcCall('portraits.get', { documentReferenceId: restored.documentReferenceId }, adminOptions);
    assert.equal(current.data, ORIGINAL, 'the restored entry carries the first portrait\'s image');
  });

  await t.test('clearing the photo keeps the history', async function() {
    const result = await rpcCall('patients.updatePhoto', { patientId, photo: null }, adminOptions);
    assert.equal(result.historyRecorded, false);
    const history = await rpcCall('portraits.history', { patientId }, adminOptions);
    assert.equal(history.length, 3);
  });

  await t.test('restore reaches the right patient when a FHIR id collides with another patient\'s _id', async function() {
    const pair = await rpcCall('rpcTest.imageGenerationFixture', { action: 'seedCollisionPair' }, adminOptions);
    try {
      const first = await rpcCall('patients.updatePhoto', {
        patientId: pair.targetId, photo: [{ contentType: 'image/jpeg', data: THUMB }],
        portrait: { source: 'upload', original: { contentType: 'image/jpeg', data: ORIGINAL } }
      }, adminOptions);
      await rpcCall('patients.updatePhoto', { patientId: pair.targetId, photo: null }, adminOptions);

      await rpcCall('portraits.restore', { documentReferenceId: first.documentReferenceId }, adminOptions);
      const target = await rpcCall('rpcTest.imageGenerationFixture', { action: 'readPhoto', patientId: pair.targetId }, adminOptions);
      const decoy = await rpcCall('rpcTest.imageGenerationFixture', { action: 'readPhoto', patientId: pair.decoyId }, adminOptions);
      assert.equal(decoy.data, null, 'the other patient must not receive the portrait');
      assert.equal(target.data, ORIGINAL, 'the portrait\'s own patient gets it back');

      const targetHistory = await rpcCall('portraits.history', { patientId: pair.targetId }, adminOptions);
      const decoyHistory = await rpcCall('portraits.history', { patientId: pair.decoyId }, adminOptions);
      assert.equal(targetHistory.length, 2);
      assert.equal(decoyHistory.length, 0);
    } finally {
      await rpcEnvelope('rpcTest.imageGenerationFixture', { action: 'cleanupPatient', patientId: pair.targetId }, adminOptions);
      await rpcEnvelope('rpcTest.imageGenerationFixture', { action: 'cleanupPatient', patientId: pair.decoyId }, adminOptions);
    }
  });

  await t.test('bad input yields rpc errors, never an internal error', async function() {
    for (const [method, params] of [
      ['portraits.history', { patientId: 'conformance-sweep-nonexistent' }],
      ['portraits.get', { documentReferenceId: 'conformance-sweep-nonexistent' }],
      ['portraits.restore', { documentReferenceId: 'conformance-sweep-nonexistent' }],
      ['imageGeneration.generatePortrait', { patientId: 'conformance-sweep-nonexistent' }],
      ['patients.updatePhoto', { patientId: 'conformance-sweep-nonexistent' }]
    ]) {
      const envelope = await rpcEnvelope(method, params, adminOptions);
      assert.ok(envelope.error, method);
      assert.notEqual(envelope.error.code, -32603, method + ' must not be an internal error');
    }
  });
});
