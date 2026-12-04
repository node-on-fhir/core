// tests/rpc/methods/outboundFetchGuard.test.mjs
//
// Server methods that fetch a caller-supplied URL must refuse loopback,
// private and internal targets (server-side request forgery). Each call here
// names such a target and must be refused with "unsafe-url" before any
// request is made. (A deployment that sets the development opt-in
// settings.private.fhir.allowPrivateOutboundUrls would fetch these; the test
// then reports that instead of failing obscurely.)

import test from 'node:test';
import assert from 'node:assert/strict';
import { rpcCall, rpcEnvelope } from '../lib/rpcClient.mjs';

const INTERNAL_TARGETS = [
  'http://169.254.169.254/latest/meta-data/',
  'http://127.0.0.1:3000/api/rpc',
  'http://localhost:3000/.well-known/smart-configuration',
  'http://10.0.0.1/admin'
];

const METHODS = [
  { name: 'udapCore.fetchWellKnown', params: function(url) { return { wellKnownUdapUrl: url }; } },
  { name: 'udapCore.sendSoftwareStatement', params: function(url) { return { url: url, data: { software_statement: 'x' } }; } },
  { name: 'rfc7523.exchangeBackendToken', params: function(url) { return { tokenEndpoint: url, formData: 'grant_type=client_credentials' }; } },
  { name: 'rfc7523.makeFhirRequest', params: function(url) { return { url: url, accessToken: 'rpc-test-token' }; } }
];

test('methods that fetch a caller-supplied URL refuse internal targets', async function(t) {
  const admin = await rpcCall('rpcTest.mintLoginToken', { username: 'rpc-smoke-signing-admin', roles: ['admin'] });

  for (const method of METHODS) {
    await t.test(method.name, async function() {
      for (const target of INTERNAL_TARGETS) {
        const e = await rpcEnvelope(method.name, method.params(target), { token: admin.token, timeoutMs: 15000 });
        assert.ok(e.error, method.name + ' fetched ' + target);
        assert.equal(e.error.data && e.error.data.error, 'unsafe-url', method.name + ' did not refuse ' + target + ' as unsafe (got ' + JSON.stringify(e.error.data && e.error.data.error) + '; is the development opt-in set?)');
      }
    });
  }
});
