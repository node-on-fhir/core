// tests/unit/server/lib/requestBodyLimit.test.mjs
//
// The app-wide request body limit: 50 MB unless an operator sets a sane value.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { DEFAULT_BODY_LIMIT, toBytes, resolveBodyLimit } = require('../../../../server/lib/requestBodyLimit.js');

test('default is 50mb', function() {
  assert.equal(DEFAULT_BODY_LIMIT, '50mb');
  assert.equal(resolveBodyLimit(undefined), '50mb');
  assert.equal(resolveBodyLimit(null), '50mb');
  assert.equal(resolveBodyLimit(''), '50mb');
});

test('a configured size is used', function() {
  assert.equal(resolveBodyLimit('200mb'), '200mb');
  assert.equal(resolveBodyLimit('10MB'), '10mb');
  assert.equal(resolveBodyLimit(' 512 kb '), '512kb');
});

test('the old 1000mb and anything above the ceiling fall back to the default', function() {
  assert.equal(resolveBodyLimit('1000mb'), '50mb');
  assert.equal(resolveBodyLimit('2gb'), '50mb');
  assert.equal(resolveBodyLimit('500mb'), '500mb');
  assert.equal(resolveBodyLimit('501mb'), '50mb');
});

test('values that are not a plain size fall back to the default', function() {
  for (const value of ['Infinity', 'unlimited', '-5mb', '0mb', '50', 50, true, {}, '50 megabytes']) {
    assert.equal(resolveBodyLimit(value), '50mb', String(value));
  }
});

test('toBytes', function() {
  assert.equal(toBytes('1kb'), 1024);
  assert.equal(toBytes('50mb'), 52428800);
  assert.equal(toBytes('nope'), null);
});
