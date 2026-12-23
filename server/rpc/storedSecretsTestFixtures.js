// server/rpc/storedSecretsTestFixtures.js
//
// Dev/test-only fixture for tests/rpc/methods/storedSecrets.test.mjs.
// Registered ONLY outside production, like server/rpc/rpcTestFixtures.js.
//
// It reports which secret fields an OAuth client record holds and in which
// shape (never the values), plants a record in the old as-issued shape, runs
// the startup conversion on demand, and removes a test record. It only
// touches records whose client_name starts with "access-test-", and only
// accounts whose username carries that prefix may call it.

import { Meteor } from 'meteor/meteor';
import { testFixturesEnabled } from '/server/rpc/testFixtureGate.js';
import { Random } from 'meteor/random';
import { get } from 'lodash';
import ServerMethods from '/imports/lib/ServerMethods.js';
import { OAuthClients } from '/imports/collections/OAuthClients';
import storedSecrets from '/server/lib/storedSecrets.js';
import { convertStoredSecrets } from '/server/startup/convertStoredSecrets.js';
import { AuditEvents } from '/imports/lib/schemas/SimpleSchemas/AuditEvents';
import auditEventRules from '/server/lib/auditEventRules.js';

const PREFIX = 'access-test-';

function rawClients() {
  return OAuthClients._collection || OAuthClients;
}

async function testClient(clientId) {
  const record = typeof clientId === 'string' && clientId.length > 0
    ? await rawClients().findOneAsync({ client_id: clientId })
    : null;
  if (!record || String(get(record, 'client_name', '')).indexOf(PREFIX) !== 0) {
    throw new Meteor.Error('not-authorized', 'only access-test- client records may be inspected');
  }
  return record;
}

if (testFixturesEnabled()) {
  ServerMethods.define('rpcTest.storedSecrets', {
    description: 'Inspect how an access-test OAuth client record stores its secrets, plant an old-shape record, or run the conversion (dev/test fixture).',
    requireAuth: true,
    schemaObject: {
      type: 'object',
      properties: {
        action: { type: 'string' },
        clientId: { type: 'string' },
        needle: { type: 'string' },
        issuedDaysAgo: { type: 'number' },
        startedDaysAgo: { type: 'number' }
      },
      required: ['action']
    }
  }, async function(params, context) {
    const caller = await Meteor.users.findOneAsync({ _id: context.userId }, { fields: { username: 1 } });
    if (String(get(caller, 'username', '')).indexOf(PREFIX) !== 0) {
      throw new Meteor.Error('not-authorized', 'rpcTest.storedSecrets is for access-test- accounts only');
    }
    const action = get(params, 'action', '');

    // Which secret fields the record holds, by shape. Names only.
    if (action === 'shape') {
      const record = await testClient(get(params, 'clientId'));
      const everything = JSON.stringify(record);
      return {
        plain: storedSecrets.PLAIN_FIELDS.filter(function(field) { return typeof record[field] === 'string' && record[field].length > 0; }),
        hashed: storedSecrets.PLAIN_FIELDS.filter(function(field) {
          const value = record[storedSecrets.HASH_FIELDS[field]];
          return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
        }),
        recordLength: everything.length
      };
    }

    // Does the stored record contain this exact string anywhere?
    if (action === 'contains') {
      const record = await testClient(get(params, 'clientId'));
      const needle = get(params, 'needle', '');
      return { contains: typeof needle === 'string' && needle.length >= 8 && JSON.stringify(record).includes(needle) };
    }

    // A verified client as it was stored before hashing: secret, access token
    // and refresh token as issued. Returns the values so a test can use them.
    if (action === 'seedOldShape') {
      const clientId = PREFIX + 'client-' + Random.id();
      const values = {
        client_secret: Random.id() + Random.id(),
        access_token: Random.id(),
        refresh_token: Random.id()
      };
      await rawClients().insertAsync(Object.assign({
        _id: clientId, client_id: clientId, client_name: PREFIX + 'old shape client', resourceType: 'OAuthClient',
        verified: true, token_endpoint_auth_method: 'client_secret_basic',
        grant_types: ['authorization_code', 'refresh_token'], redirect_uris: ['https://example.org/callback'],
        requested_scope: 'patient/Patient.read offline_access', scope: 'patient/Patient.read offline_access',
        issuing_grant: 'authorization_code', access_token_created_at: new Date(), created_at: new Date()
      }, values));
      return Object.assign({ clientId: clientId }, values);
    }

    // Move a record's refresh-token clocks into the past (security sweep M-2),
    // so a test can meet the idle and absolute limits without waiting.
    if (action === 'ageRefreshToken') {
      const record = await testClient(get(params, 'clientId'));
      const dayMs = 24 * 60 * 60 * 1000;
      const fields = {};
      if (typeof params.issuedDaysAgo === 'number') {
        fields.refresh_token_issued_at = new Date(Date.now() - params.issuedDaysAgo * dayMs);
      }
      if (typeof params.startedDaysAgo === 'number') {
        fields.refresh_token_started_at = new Date(Date.now() - params.startedDaysAgo * dayMs);
      }
      await rawClients().updateAsync({ _id: record._id }, { $set: fields });
      return { aged: Object.keys(fields) };
    }

    // The refresh-token clocks on a record, as ISO strings (or null).
    if (action === 'refreshTimes') {
      const record = await testClient(get(params, 'clientId'));
      const iso = function(value) { return value instanceof Date ? value.toISOString() : null; };
      return { issuedAt: iso(record.refresh_token_issued_at), startedAt: iso(record.refresh_token_started_at) };
    }

    // The security audit events recorded for a test client (security sweep
    // M-3): whether the trail is on, each event's code, outcome and grant, and
    // whether any of them contains the given string.
    if (action === 'securityEvents') {
      const record = await testClient(get(params, 'clientId'));
      const events = await AuditEvents.find(
        { 'entity.what.identifier.value': record.client_id },
        { sort: { recorded: 1 }, limit: 100 }
      ).fetchAsync();
      const needle = get(params, 'needle', '');
      return {
        enabled: auditEventRules.securityAuditEnabled(Meteor.settings),
        recordsAuthenticationSuccess: auditEventRules.recordsAuthenticationSuccess(Meteor.settings),
        events: events.map(function(event) {
          return {
            code: get(event, 'subtype[0].code'),
            outcome: get(event, 'outcome'),
            grant: get(event, 'subtype[1].code'),
            hasAddress: typeof get(event, 'agent[0].network.address') === 'string'
          };
        }),
        contains: typeof needle === 'string' && needle.length >= 8 && JSON.stringify(events).includes(needle)
      };
    }

    if (action === 'convert') {
      return await convertStoredSecrets();
    }

    if (action === 'remove') {
      const record = await testClient(get(params, 'clientId'));
      return { removed: await rawClients().removeAsync({ _id: record._id }) };
    }

    throw new Meteor.Error('validation-failed', 'unknown action: ' + action);
  });
}
