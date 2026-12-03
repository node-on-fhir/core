// tests/rpc/methods/oauthPatientAuthorization.test.mjs
//
// oauth.completeWithPatient (standalone-launch patient picker) and
// oauth.createEhrLaunchContext bind a patient to an app's authorization. Both
// need a signed-in caller who may act for that patient: a clinician or
// administrator for any patient, anyone else only for their own record.
//
// The admitted legs use a client id that does not exist: reaching
// "invalid_client" proves the caller passed the authorization check without
// changing any record.

import test from 'node:test';
import assert from 'node:assert/strict';
import { rpcCall, rpcEnvelope } from '../lib/rpcClient.mjs';

const NOT_AUTHORIZED = -32001;
const METHODS = [
  {
    name: 'oauth.completeWithPatient',
    params: { clientId: 'rpc-test-no-such-client', patientId: 'rpc-test-patient-mongo', patientFhirId: 'rpc-test-patient', state: 's', redirectUri: 'https://rpc-test.example/cb', scope: 'patient/Observation.rs' }
  },
  {
    name: 'oauth.createEhrLaunchContext',
    params: { clientId: 'rpc-test-no-such-client', patientId: 'rpc-test-patient-mongo', patientFhirId: 'rpc-test-patient' }
  }
];

test('binding a patient to an app authorization needs a caller who may act for that patient', async function(t) {
  const user = await rpcCall('rpcTest.mintLoginToken', { username: 'rpc-smoke-signing-user', roles: ['user'] });
  const practitioner = await rpcCall('rpcTest.mintLoginToken', { username: 'rpc-smoke-signing-practitioner', roles: ['healthcare practitioner'] });
  const admin = await rpcCall('rpcTest.mintLoginToken', { username: 'rpc-smoke-signing-admin', roles: ['admin'] });

  for (const method of METHODS) {
    await t.test(method.name, async function(t2) {
      await t2.test('signed out: refused', async function() {
        const e = await rpcEnvelope(method.name, method.params);
        assert.equal(e.error && e.error.code, NOT_AUTHORIZED);
      });

      await t2.test('an account with no link to the patient: refused', async function() {
        const e = await rpcEnvelope(method.name, method.params, { token: user.token });
        assert.ok(e.error, 'must be refused');
        assert.equal(e.error.code, NOT_AUTHORIZED);
        assert.notEqual(e.error.data && e.error.data.error, 'invalid_client');
      });

      for (const [label, caller] of [['practitioner', practitioner], ['admin', admin]]) {
        await t2.test('a ' + label + ' passes the check', async function() {
          const e = await rpcEnvelope(method.name, method.params, { token: caller.token });
          assert.ok(e.error, 'the client does not exist, so the call still ends in an error');
          assert.notEqual(e.error.code, NOT_AUTHORIZED);
          assert.equal(e.error.data && e.error.data.error, 'invalid_client');
        });
      }
    });
  }
});
