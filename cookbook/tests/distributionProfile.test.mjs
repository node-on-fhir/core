// cookbook/tests/distributionProfile.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { listDistributionPackages } from '../scripts/distributionProfile.mjs';

const TRACKED = [
  'npmPackages/us-core/package.json',
  'npmPackages/us-core/workflow.json',
  'npmPackages/us-core/server/methods.js',
  'npmPackages/pacio-core/package.json',
  'npmPackages/pacio-core/workflow.json',
  'npmPackages/desktop-shell/package.json',
  'npmPackages/half-tracked/workflow.json',
  'npmPackages/other-scope/package.json',
  'npmPackages/other-scope/workflow.json',
  'npmPackages/us-core/nested/workflow.json'
];
const PACKAGES = {
  'npmPackages/us-core/package.json': { name: '@node-on-fhir/us-core' },
  'npmPackages/pacio-core/package.json': { name: '@node-on-fhir/pacio-core' },
  'npmPackages/desktop-shell/package.json': { name: '@node-on-fhir/desktop-shell' },
  'npmPackages/other-scope/package.json': { name: '@someone/other-scope' }
};
function readJson(file) { return PACKAGES[file]; }

test('lists tracked @node-on-fhir workflow packages, sorted', function() {
  assert.deepEqual(listDistributionPackages(TRACKED, readJson, {}), ['@node-on-fhir/pacio-core', '@node-on-fhir/us-core']);
});

test('skips packages without a tracked workflow.json or package.json, and other scopes', function() {
  const names = listDistributionPackages(TRACKED, readJson, {});
  assert.equal(names.indexOf('@node-on-fhir/desktop-shell'), -1);
  assert.equal(names.indexOf('@someone/other-scope'), -1);
  assert.equal(names.length, 2);
});

test('leaves out excluded packages', function() {
  const names = listDistributionPackages(TRACKED, readJson, { '@node-on-fhir/pacio-core': 'does not boot alongside x' });
  assert.deepEqual(names, ['@node-on-fhir/us-core']);
});
