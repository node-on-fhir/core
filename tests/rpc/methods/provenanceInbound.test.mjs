// tests/rpc/methods/provenanceInbound.test.mjs
//
// A Provenance posted to the FHIR API carries a JWS in signature[0].data.
// The server must not store that token's payload unless the signature
// verifies against a key it trusts. Here the token is signed with a key
// generated for this run, which no server trusts: the Provenance itself may be
// stored, but the Organization named in the forged payload must not appear.
// Likewise an x-provenance request header with a forged signature must not be
// stored as a Provenance.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { rpcCall, BASE_URL } from '../lib/rpcClient.mjs';

const require = createRequire(import.meta.url);
const jwt = require('jsonwebtoken');

// The FHIR base path and which interactions each resource type supports on
// this server (deployments enable different resource types).
async function fhirServer() {
  for (const candidate of ['/baseR4', '/fhir', '/fhir-r4']) {
    const response = await fetch(BASE_URL + candidate + '/metadata');
    if (response.status !== 200) { continue; }
    const statement = await response.json();
    const supports = new Map();
    for (const resource of (statement.rest && statement.rest[0] && statement.rest[0].resource) || []) {
      supports.set(resource.type, new Set((resource.interaction || []).map(function(interaction) { return interaction.code; })));
    }
    return {
      base: BASE_URL + candidate,
      can: function(type, interaction) { return supports.has(type) && supports.get(type).has(interaction); },
      firstWith: function(types, interactions) {
        return types.find(function(type) { return interactions.every(function(interaction) { return supports.has(type) && supports.get(type).has(interaction); }); });
      },
      types: Array.from(supports.keys())
    };
  }
  assert.fail('could not find the FHIR base path');
}

// Resource types a signed Provenance payload could create (server/lib/provenanceVerification.js).
const PAYLOAD_TYPES = ['Organization', 'HealthcareService', 'Location', 'InsurancePlan', 'Endpoint', 'Practitioner'];

async function searchById(server, type, id, headers) {
  const lookup = await fetch(server.base + '/' + type + '?_id=' + encodeURIComponent(id), { headers });
  assert.equal(lookup.status, 200);
  const bundle = await lookup.json();
  return (bundle.entry || []).filter(function(entry) { return entry.resource && entry.resource.id === id; });
}

test('a forged Provenance signature creates nothing', async function(t) {
  const server = await fhirServer();
  const admin = await rpcCall('rpcTest.mintLoginToken', { username: 'rpc-smoke-signing-admin', roles: ['admin'] });
  const headers = { 'Content-Type': 'application/fhir+json', Authorization: 'Bearer ' + admin.token };
  const forger = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  });
  const carrierType = server.firstWith(server.types.filter(function(type) { return type !== 'Provenance' && type !== 'Binary'; }), ['create', 'delete']);

  async function postCarrier(extraHeaders) {
    const response = await fetch(server.base + '/' + carrierType, {
      method: 'POST',
      headers: Object.assign({}, extraHeaders, headers),
      body: JSON.stringify({ resourceType: carrierType, status: 'unknown' })
    });
    // Remove the carrier record again when it was created.
    if (response.status === 201 || response.status === 200) {
      const created = await response.json().catch(function() { return null; });
      if (created && created.id) {
        await fetch(server.base + '/' + carrierType + '/' + encodeURIComponent(created.id), { method: 'DELETE', headers });
      }
    }
    return response;
  }

  await t.test('POST Provenance: the forged payload is not stored', async function(t2) {
    const payloadType = server.firstWith(PAYLOAD_TYPES, ['search-type']);
    if (!server.can('Provenance', 'create') || !payloadType) {
      t2.skip('this server does not expose Provenance create plus a searchable directory resource over REST');
      return;
    }
    const forgedId = 'rpc-test-forged-' + randomUUID();
    const token = jwt.sign(JSON.stringify({ resourceType: payloadType, id: forgedId, name: 'Forged record' }), forger.privateKey, { algorithm: 'RS256' });
    const response = await fetch(server.base + '/Provenance', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        resourceType: 'Provenance',
        recorded: new Date().toISOString(),
        target: [{ reference: payloadType + '/' + forgedId }],
        agent: [{ who: { display: 'rpc-test' } }],
        signature: [{ type: [{ system: 'urn:iso-astm:E1762-95:2013', code: '1.2.840.10065.1.12.1.14' }], when: new Date().toISOString(), who: { display: 'rpc-test' }, data: token }]
      })
    });
    assert.ok(response.status < 500, 'the create must not crash the server, got ' + response.status);
    assert.equal((await searchById(server, payloadType, forgedId, headers)).length, 0, 'the forged ' + payloadType + ' was stored');
  });

  await t.test('x-provenance header with a forged signature: the request is not broken and the record is not stored', async function(t2) {
    if (!carrierType) {
      t2.skip('this server exposes no resource type with create and delete');
      return;
    }
    const marker = 'rpc-test-forged-header-' + randomUUID();
    const token = jwt.sign(JSON.stringify({ resourceType: 'Organization', id: marker }), forger.privateKey, { algorithm: 'RS256' });
    const headerProvenance = { resourceType: 'Provenance', id: marker, target: [{ reference: marker }], signature: [{ data: token }] };
    const response = await postCarrier({ 'x-provenance': JSON.stringify(headerProvenance) });
    assert.ok(response.status < 500, 'a forged header must not crash the request, got ' + response.status);
    if (server.can('Provenance', 'search-type')) {
      assert.equal((await searchById(server, 'Provenance', marker, headers)).length, 0, 'the forged x-provenance record was stored');
    }
  });

  await t.test('x-provenance header that is not JSON does not crash the request', async function(t2) {
    if (!carrierType) {
      t2.skip('this server exposes no resource type with create and delete');
      return;
    }
    const response = await postCarrier({ 'x-provenance': '{not json' });
    assert.ok(response.status < 500, 'got ' + response.status);
  });
});
