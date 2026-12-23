// tests/unit/server/lib/shareRules.test.mjs
//
//   node --test tests/unit/server/lib/shareRules.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const shareRules = require('../../../../server/lib/shareRules.js');

test('resource type names: letters only, leading capital', function() {
  for (const good of ['Composition', 'Observation', 'DocumentReference']) {
    assert.equal(shareRules.isShareableResourceType(good), true, good);
  }
  for (const bad of ['', 'composition', 'Meteor.user', '../Patient', 'Patient$', 'A', null, undefined, 7, { $ne: null }, ['Patient']]) {
    assert.equal(shareRules.isShareableResourceType(bad), false, String(bad));
  }
});

test('a record must declare the resource type that was asked for', function() {
  assert.equal(shareRules.recordMatchesType({ resourceType: 'Composition' }, 'Composition'), true);
  // a non-FHIR collection reached through the "<name>s" lookup
  assert.equal(shareRules.recordMatchesType({ client_id: 'abc', client_secret: 'shh' }, 'OAuthClient'), false);
  assert.equal(shareRules.recordMatchesType({ resourceType: 'Patient' }, 'Composition'), false);
  assert.equal(shareRules.recordMatchesType(null, 'Composition'), false);
  assert.equal(shareRules.recordMatchesType({ resourceType: 'Composition' }, 'composition'), false);
});
