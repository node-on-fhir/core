// npmPackages/provider-directory/tests/directoryBundles.test.mjs
// Run from the repo root: node --test npmPackages/provider-directory/tests/directoryBundles.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

function load(name) {
  return JSON.parse(fs.readFileSync(new URL('../data/' + name, import.meta.url), 'utf8'));
}

const EXPECTED = [
  { file: 'vhdir-codesystems.json', resourceType: 'CodeSystem', count: 15 },
  { file: 'vhdir-valuesets.json', resourceType: 'ValueSet', count: 39 },
  { file: 'vhdir-searchparameters.json', resourceType: 'SearchParameter', count: 144 },
  { file: 'vhdir-structuredefinitions.json', resourceType: 'StructureDefinition', count: 35 }
];

for (const expected of EXPECTED) {
  test(expected.file + ' holds ' + expected.count + ' ' + expected.resourceType + ' resources with unique ids', function() {
    const bundle = load(expected.file);
    assert.ok(Array.isArray(bundle));
    assert.equal(bundle.length, expected.count);
    const ids = new Set();
    for (const resource of bundle) {
      assert.equal(resource.resourceType, expected.resourceType);
      assert.equal(typeof resource.id, 'string');
      assert.ok(resource.id.length > 0);
      ids.add(resource.id);
    }
    assert.equal(ids.size, expected.count);
  });
}

function conceptCount(resource) {
  if (resource.resourceType === 'CodeSystem') {
    return (resource.concept || []).length;
  }
  const includes = (resource.compose && resource.compose.include) || [];
  return includes.reduce(function(total, include) {
    return total + (include.concept || []).length;
  }, 0);
}

test('directory-picker-sets.json holds the six picker sets, each with its concepts', function() {
  const sets = load('directory-picker-sets.json');
  const byKey = {};
  for (const resource of sets) {
    byKey[resource.resourceType + '/' + resource.id] = resource;
  }
  const expected = {
    'ValueSet/us-core-usps-state': 59,
    'ValueSet/country': 249,
    'ValueSet/IndividualAndGroupSpecialtiesVS': 669,
    'CodeSystem/resource-types': 148,
    'CodeSystem/endpoint-connection-type': 14,
    'CodeSystem/insurance-plan-type': 10
  };
  assert.deepEqual(Object.keys(byKey).sort(), Object.keys(expected).sort());
  for (const key of Object.keys(expected)) {
    assert.equal(conceptCount(byKey[key]), expected[key], key);
  }
});

test('no bundled resource carries a Mongo _id', function() {
  const files = EXPECTED.map(function(e) { return e.file; }).concat(['directory-picker-sets.json']);
  for (const file of files) {
    for (const resource of load(file)) {
      assert.equal(Object.prototype.hasOwnProperty.call(resource, '_id'), false, file + ' ' + resource.id);
    }
  }
});
