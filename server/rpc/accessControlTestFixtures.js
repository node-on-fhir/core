// server/rpc/accessControlTestFixtures.js
//
// Dev/test-only fixture for the access-control RPC tests (tests/rpc/methods/
// communicationsAccess.test.mjs and the later write-path and publication
// suites). Registered ONLY outside production, like server/rpc/rpcTestFixtures.js.
//
// It gives a test account a linked patient record and seeds/reads/cleans
// throwaway records, so a test can set up "this user owns patient A, that
// user owns patient B" without going through the UI. Every id it creates or
// touches carries the access-test- prefix, and only accounts whose username
// carries that prefix may call it, so it cannot be pointed at real records.

import { Meteor } from 'meteor/meteor';
import { Random } from 'meteor/random';
import { get } from 'lodash';
import ServerMethods from '/imports/lib/ServerMethods.js';
import { Patients } from '/imports/lib/schemas/SimpleSchemas/Patients';
import { Communications } from '/imports/lib/schemas/SimpleSchemas/Communications';

const PREFIX = 'access-test-';

function isFixtureId(value) {
  return typeof value === 'string' && value.indexOf(PREFIX) === 0;
}

function fixtureIds(list) {
  return (Array.isArray(list) ? list : []).filter(isFixtureId);
}

if (Meteor.isDevelopment || process.env.TEST_RUN) {
  ServerMethods.define('rpcTest.accessControlFixture', {
    description: 'Link the calling test account to a throwaway patient and seed/read/clean access-test records (dev/test fixture).',
    requireAuth: true,
    schemaObject: {
      type: 'object',
      properties: {
        action: { type: 'string' },
        communication: { type: 'object' },
        communicationId: { type: 'string' },
        patientIds: { type: 'array', items: { type: 'string' } },
        communicationIds: { type: 'array', items: { type: 'string' } }
      },
      required: ['action']
    }
  }, async function(params, context) {
    const caller = await Meteor.users.findOneAsync({ _id: context.userId }, { fields: { username: 1 } });
    if (!isFixtureId(get(caller, 'username'))) {
      throw new Meteor.Error('not-authorized', 'rpcTest.accessControlFixture is for access-test- accounts only');
    }
    const action = get(params, 'action', '');

    // Create a patient and make it the calling account's linked record.
    if (action === 'linkNewPatient') {
      const patientId = PREFIX + 'patient-' + Random.id();
      await Patients.insertAsync({
        _id: patientId, id: patientId, resourceType: 'Patient',
        name: [{ given: ['Access'], family: 'Fixture' }], active: true
      });
      await Meteor.users.updateAsync({ _id: context.userId }, { $set: { patientId: patientId } });
      return { patientId: patientId };
    }

    if (action === 'seedCommunication') {
      const communicationId = PREFIX + 'communication-' + Random.id();
      const record = Object.assign({ status: 'completed' }, get(params, 'communication', {}), {
        _id: communicationId, resourceType: 'Communication'
      });
      await Communications.insertAsync(record);
      return { communicationId: communicationId };
    }

    if (action === 'readCommunication') {
      const communicationId = get(params, 'communicationId', '');
      if (!isFixtureId(communicationId)) {
        throw new Meteor.Error('not-authorized', 'only access-test- records may be read');
      }
      return { communication: (await Communications.findOneAsync({ _id: communicationId })) || null };
    }

    if (action === 'cleanup') {
      const patientIds = fixtureIds(get(params, 'patientIds'));
      const communicationIds = fixtureIds(get(params, 'communicationIds'));
      const patientReferences = patientIds.map(function(id) { return 'Patient/' + id; });
      let removedCommunications = 0;
      if (communicationIds.length > 0) {
        removedCommunications += await Communications.removeAsync({ _id: { $in: communicationIds } });
      }
      if (patientReferences.length > 0) {
        removedCommunications += await Communications.removeAsync({ 'subject.reference': { $in: patientReferences } });
      }
      let removedPatients = 0;
      if (patientIds.length > 0) {
        removedPatients = await Patients.removeAsync({ _id: { $in: patientIds } });
        await Meteor.users.updateAsync(
          { patientId: { $in: patientIds } },
          { $unset: { patientId: '' } },
          { multi: true }
        );
      }
      return { removedPatients: removedPatients, removedCommunications: removedCommunications };
    }

    throw new Meteor.Error('validation-failed', 'unknown action: ' + action);
  });
}
