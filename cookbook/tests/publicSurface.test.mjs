// cookbook/tests/publicSurface.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { findPrivateIdentifiers } from '../scripts/publicSurface.mjs';

test('finds private scopes and standalone private names', function() {
  assert.deepEqual(findPrivateIdentifiers('uses @orbital/homepage and @Merkalis/core'), ['@merkalis/', '@orbital/', 'merkalis', 'orbital']);
  assert.deepEqual(findPrivateIdentifiers('the Kastoria launch'), ['kastoria']);
  assert.deepEqual(findPrivateIdentifiers('by @awatson1978/thing'), ['@awatson1978/']);
});

test('does not flag public names that merely contain the letters', function() {
  assert.deepEqual(findPrivateIdentifiers('settings.public.defaults.nfcOrbital'), []);
  assert.deepEqual(findPrivateIdentifiers('Care Commons, @node-on-fhir/pacio-core, suborbital'), []);
  assert.deepEqual(findPrivateIdentifiers(''), []);
});
