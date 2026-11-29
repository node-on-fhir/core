// npmPackages/provider-directory/tests/directoryPreferences.test.mjs
// Run from the repo root: node --test npmPackages/provider-directory/tests/directoryPreferences.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_PREFERENCES,
  normalizePreferences,
  orderBands,
  visibleRowCount,
  scrollRowCount
} from '../lib/directoryPreferences.mjs';

test('defaults: expanded, five rows, show-more, endpoints first, precision scan open', function () {
  assert.deepEqual(normalizePreferences(undefined), {
    sectionsExpanded: true,
    rowLimit: 5,
    overflow: 'showMore',
    endpointsFirst: true,
    showPrecisionScan: true
  });
  assert.deepEqual(normalizePreferences(null), Object.assign({}, DEFAULT_PREFERENCES));
});

test('normalize keeps valid values and drops everything else', function () {
  const result = normalizePreferences({
    sectionsExpanded: false,
    rowLimit: 10,
    overflow: 'scroll',
    endpointsFirst: false,
    showPrecisionScan: false,
    roles: ['sysadmin'],
    $set: { x: 1 }
  });
  assert.deepEqual(result, {
    sectionsExpanded: false,
    rowLimit: 10,
    overflow: 'scroll',
    endpointsFirst: false,
    showPrecisionScan: false
  });
});

test('normalize replaces invalid values with the defaults', function () {
  const result = normalizePreferences({ sectionsExpanded: 'no', rowLimit: 7, overflow: 'carousel', endpointsFirst: 1 });
  assert.deepEqual(result, Object.assign({}, DEFAULT_PREFERENCES));
});

test('rowLimit 0 means every row and is accepted', function () {
  assert.equal(normalizePreferences({ rowLimit: 0 }).rowLimit, 0);
});

const BANDS = [
  { resourceName: 'Organization' },
  { resourceName: 'Practitioner' },
  { resourceName: 'Location' },
  { resourceName: 'Endpoint' }
];

function names(bands) {
  return bands.map(function (band) { return band.resourceName; });
}

test('endpoints lead by default', function () {
  assert.deepEqual(names(orderBands(BANDS, {})), ['Endpoint', 'Organization', 'Location', 'Practitioner']);
});

test('endpointsFirst off keeps the original order', function () {
  assert.deepEqual(names(orderBands(BANDS, { endpointsFirst: false })),
    ['Organization', 'Practitioner', 'Location', 'Endpoint']);
});

test('an unknown section is kept, at the end', function () {
  const bands = [{ resourceName: 'InsurancePlan' }].concat(BANDS);
  assert.deepEqual(names(orderBands(bands, {})),
    ['Endpoint', 'Organization', 'Location', 'Practitioner', 'InsurancePlan']);
});

test('orderBands does not change its input and tolerates a missing list', function () {
  const before = names(BANDS);
  orderBands(BANDS, {});
  assert.deepEqual(names(BANDS), before);
  assert.deepEqual(orderBands(null, {}), []);
});

test('show-more mode shows the limit until the section is revealed', function () {
  assert.equal(visibleRowCount(199, { rowLimit: 5 }, false), 5);
  assert.equal(visibleRowCount(199, { rowLimit: 10 }, false), 10);
  assert.equal(visibleRowCount(3, { rowLimit: 5 }, false), 3);
  assert.equal(visibleRowCount(199, { rowLimit: 5 }, true), 199);
  assert.equal(visibleRowCount(199, { rowLimit: 0 }, false), 199);
  assert.equal(visibleRowCount(0, { rowLimit: 5 }, false), 0);
});

test('scroll mode renders every row inside a list capped at the limit', function () {
  assert.equal(visibleRowCount(199, { rowLimit: 5, overflow: 'scroll' }, false), 199);
  assert.equal(scrollRowCount({ rowLimit: 5, overflow: 'scroll' }), 5);
  assert.equal(scrollRowCount({ rowLimit: 0, overflow: 'scroll' }), null);
  assert.equal(scrollRowCount({ rowLimit: 5, overflow: 'showMore' }), null);
});
