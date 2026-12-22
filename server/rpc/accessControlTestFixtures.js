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
// It can also switch resource-server Basic auth on in memory for a test and
// put it back.

import { Meteor } from 'meteor/meteor';
import { Random } from 'meteor/random';
import { get, set } from 'lodash';
import ServerMethods from '/imports/lib/ServerMethods.js';
import { Patients } from '/imports/lib/schemas/SimpleSchemas/Patients';
import { Communications } from '/imports/lib/schemas/SimpleSchemas/Communications';
import { Conditions } from '/imports/lib/schemas/SimpleSchemas/Conditions';
import { ServiceRequests } from '/imports/lib/schemas/SimpleSchemas/ServiceRequests';
import { Tasks } from '/imports/lib/schemas/SimpleSchemas/Tasks';
import { AuditEvents } from '/imports/lib/schemas/SimpleSchemas/AuditEvents';

const PREFIX = 'access-test-';

// The collections seedRecord may write to, by name.
const SEEDABLE_COLLECTIONS = {
  Communications: Communications,
  Conditions: Conditions,
  ServiceRequests: ServiceRequests,
  Tasks: Tasks,
  AuditEvents: AuditEvents
};

// settings.private.accessControl.enableBasicAuth as it was before a test
// switched it; undefined until the first switch.
let savedBasicAuth;
let basicAuthSwitched = false;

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
        communicationIds: { type: 'array', items: { type: 'string' } },
        collection: { type: 'string' },
        record: { type: 'object' },
        recordIds: { type: 'array', items: { type: 'string' } }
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
        name: [{ text: 'Access Fixture', given: ['Access'], family: 'Fixture' }], active: true
      });
      await Meteor.users.updateAsync({ _id: context.userId }, { $set: { patientId: patientId } });
      return { patientId: patientId };
    }

    // Point the calling account back at an access-test patient (the first id
    // given), the way linkNewPatient did.
    if (action === 'relinkPatient') {
      const patientId = fixtureIds(get(params, 'patientIds'))[0];
      if (!patientId) {
        throw new Meteor.Error('validation-failed', 'relinkPatient needs an access-test patient id');
      }
      await Meteor.users.updateAsync({ _id: context.userId }, { $set: { patientId: patientId } });
      return { patientId: patientId };
    }

    // Clear the calling account's practitioner link and flags, so a test starts
    // from a known state whatever an earlier run left behind.
    if (action === 'clearPractitionerLinks') {
      await Meteor.users.updateAsync({ _id: context.userId }, {
        $unset: { practitionerId: '', practitionerRoleId: '', 'profile.isPractitioner': '', 'profile.patientId': '' }
      });
      return { cleared: true };
    }

    // What the calling account is linked to, read straight from its document.
    if (action === 'whoAmI') {
      const me = await Meteor.users.findOneAsync({ _id: context.userId }, { fields: { patientId: 1, practitionerId: 1, profile: 1, roles: 1 } });
      return {
        patientId: get(me, 'patientId', null),
        practitionerId: get(me, 'practitionerId', null),
        profilePatientId: get(me, 'profile.patientId', null),
        isPractitioner: get(me, 'profile.isPractitioner', null),
        roles: get(me, 'roles', [])
      };
    }

    if (action === 'seedCommunication') {
      const communicationId = PREFIX + 'communication-' + Random.id();
      const record = Object.assign({ status: 'completed' }, get(params, 'communication', {}), {
        _id: communicationId, resourceType: 'Communication'
      });
      await Communications.insertAsync(record);
      return { communicationId: communicationId };
    }

    // Insert one record into a seedable collection under a fresh access-test id.
    if (action === 'seedRecord') {
      const collectionName = get(params, 'collection', '');
      const collection = SEEDABLE_COLLECTIONS[collectionName];
      if (!collection) {
        throw new Meteor.Error('validation-failed', 'seedRecord cannot write to ' + collectionName);
      }
      const recordId = PREFIX + collectionName.toLowerCase() + '-' + Random.id();
      await collection.insertAsync(Object.assign({}, get(params, 'record', {}), { _id: recordId, id: recordId }));
      return { recordId: recordId };
    }

    if (action === 'readCommunication') {
      const communicationId = get(params, 'communicationId', '');
      if (!isFixtureId(communicationId)) {
        throw new Meteor.Error('not-authorized', 'only access-test- records may be read');
      }
      return { communication: (await Communications.findOneAsync({ _id: communicationId })) || null };
    }

    // Switch resource-server Basic auth on for this process (the test profile
    // leaves it off) and put it back afterwards. In-memory only.
    if (action === 'enableBasicAuth') {
      if (!basicAuthSwitched) {
        savedBasicAuth = get(Meteor, 'settings.private.accessControl.enableBasicAuth');
        basicAuthSwitched = true;
      }
      set(Meteor, 'settings.private.accessControl.enableBasicAuth', true);
      return { enableBasicAuth: true };
    }

    if (action === 'restoreBasicAuth') {
      if (basicAuthSwitched) {
        set(Meteor, 'settings.private.accessControl.enableBasicAuth', savedBasicAuth);
        basicAuthSwitched = false;
      }
      return { enableBasicAuth: get(Meteor, 'settings.private.accessControl.enableBasicAuth') || false };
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
      const recordIds = fixtureIds(get(params, 'recordIds'));
      if (recordIds.length > 0) {
        for (const collectionName of Object.keys(SEEDABLE_COLLECTIONS)) {
          await SEEDABLE_COLLECTIONS[collectionName].removeAsync({ _id: { $in: recordIds } });
        }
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
