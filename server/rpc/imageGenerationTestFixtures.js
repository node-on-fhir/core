// server/rpc/imageGenerationTestFixtures.js
//
// Dev/test-only fixture for tests/rpc/methods/portraits.test.mjs. Registered
// ONLY outside production, like server/rpc/rpcTestFixtures.js. It installs a
// fake image provider, flips the in-memory imageGeneration settings, and
// seeds/cleans a throwaway patient. Nothing here runs on a production boot.

import { Meteor } from 'meteor/meteor';
import { testFixturesEnabled } from '/server/rpc/testFixtureGate.js';
import { Random } from 'meteor/random';
import { get, set, unset } from 'lodash';
import ServerMethods from '/imports/lib/ServerMethods.js';
import { Patients } from '/imports/lib/schemas/SimpleSchemas/Patients';
import { DocumentReferences } from '/imports/lib/schemas/SimpleSchemas/DocumentReferences';
import { ImageGeneration } from '/imports/api/imageGeneration/ImageGeneration.js';

const FAKE_PROVIDER = 'rpc-test-fake';
const TEST_PATIENT_PREFIX = 'portrait-test-';
// Not a real image: the fake provider only has to return some base64.
const FAKE_IMAGE_DATA = 'ZmFrZS1wb3J0cmFpdC1pbWFnZQ==';

let savedSettings = null;
let failWith = '';
let lastCall = null;

if (testFixturesEnabled()) {
  ServerMethods.define('rpcTest.imageGenerationFixture', {
    description: 'Install/remove a fake image provider and seed/clean a test patient (dev/test fixture).',
    requireAuth: true,
    schemaObject: {
      type: 'object',
      properties: {
        action: { type: 'string' },
        allowReferencePhoto: { type: 'boolean' },
        failWith: { type: 'string' },
        patientId: { type: 'string' }
      }
    }
  }, async function(params) {
    const action = get(params, 'action', '');

    if (action === 'install') {
      if (savedSettings === null) {
        savedSettings = {
          publicBlock: get(Meteor, 'settings.public.imageGeneration'),
          privateBlock: get(Meteor, 'settings.private.imageGeneration')
        };
      }
      set(Meteor, 'settings.public.imageGeneration', {
        enabled: true,
        houseStyleName: 'Fixture Style',
        allowReferencePhoto: get(params, 'allowReferencePhoto', false) === true
      });
      set(Meteor, 'settings.private.imageGeneration', {
        provider: FAKE_PROVIDER, model: 'fake-1', houseStyle: 'FIXTURE HOUSE STYLE'
      });
      failWith = String(get(params, 'failWith', '') || '');
      ImageGeneration._unregisterProvider(FAKE_PROVIDER);
      ImageGeneration.registerProvider({
        name: FAKE_PROVIDER,
        keyProvider: 'google',
        generate: async function(request) {
          lastCall = {
            instructions: request.instructions,
            prompt: request.prompt,
            hasReferenceImage: Boolean(request.referenceImage),
            hasApiKey: Boolean(request.apiKey),
            model: request.model
          };
          if (failWith === 'raw') { throw new Error('fixture raw failure'); }
          if (failWith === 'empty') { return { contentType: 'image/jpeg', data: '' }; }
          if (failWith) { throw new Meteor.Error(failWith, 'fixture failure'); }
          return { contentType: 'image/jpeg', data: FAKE_IMAGE_DATA, model: 'fake-1' };
        }
      });
      return { installed: true };
    }

    if (action === 'lastCall') {
      return lastCall;
    }

    if (action === 'seedPatient') {
      const id = TEST_PATIENT_PREFIX + Random.id();
      await Patients.insertAsync({
        _id: id, id: id, resourceType: 'Patient',
        name: [{ given: ['Portrait'], family: 'Fixture' }], active: true
      });
      return { patientId: id };
    }

    // Two patients arranged so that one's FHIR id equals the other's _id: the
    // collision case from .claude/rules/anti-patterns/id-lookup.md.
    if (action === 'seedCollisionPair') {
      const suffix = Random.id();
      const decoyId = TEST_PATIENT_PREFIX + 'decoy-' + suffix;
      const targetId = TEST_PATIENT_PREFIX + 'target-' + suffix;
      await Patients.insertAsync({
        _id: targetId, id: decoyId, resourceType: 'Patient',
        name: [{ given: ['Target'], family: 'Fixture' }], active: true
      });
      await Patients.insertAsync({
        _id: decoyId, id: TEST_PATIENT_PREFIX + 'decoy-fhir-' + suffix, resourceType: 'Patient',
        name: [{ given: ['Decoy'], family: 'Fixture' }], active: true
      });
      return { targetId: targetId, decoyId: decoyId };
    }

    if (action === 'readPhoto') {
      const patientId = String(get(params, 'patientId', ''));
      if (patientId.indexOf(TEST_PATIENT_PREFIX) !== 0) {
        throw new Meteor.Error('invalid-params', 'Only portrait-test-* patients can be read');
      }
      const patient = await Patients.findOneAsync({ _id: patientId }, { fields: { photo: 1 } });
      return { data: get(patient, 'photo.0.data', null) };
    }

    if (action === 'cleanupPatient') {
      const patientId = String(get(params, 'patientId', ''));
      if (patientId.indexOf(TEST_PATIENT_PREFIX) !== 0) {
        throw new Meteor.Error('invalid-params', 'Only portrait-test-* patients can be cleaned up');
      }
      const removedDocs = await DocumentReferences.removeAsync({ 'subject.identifier.value': patientId });
      const removedPatients = await Patients.removeAsync({ _id: patientId });
      return { removedDocs: removedDocs, removedPatients: removedPatients };
    }

    if (action === 'uninstall') {
      ImageGeneration._unregisterProvider(FAKE_PROVIDER);
      if (savedSettings !== null) {
        if (savedSettings.publicBlock === undefined) {
          unset(Meteor, 'settings.public.imageGeneration');
        } else {
          set(Meteor, 'settings.public.imageGeneration', savedSettings.publicBlock);
        }
        if (savedSettings.privateBlock === undefined) {
          unset(Meteor, 'settings.private.imageGeneration');
        } else {
          set(Meteor, 'settings.private.imageGeneration', savedSettings.privateBlock);
        }
        savedSettings = null;
      }
      failWith = '';
      lastCall = null;
      return { uninstalled: true };
    }

    throw new Meteor.Error('invalid-params', 'Unknown fixture action');
  });
}
