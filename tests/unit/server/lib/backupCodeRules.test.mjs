// tests/unit/server/lib/backupCodeRules.test.mjs
//
//   node --test tests/unit/server/lib/backupCodeRules.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rules = require('../../../../server/lib/backupCodeRules.js');

const hashes = ['aaaa1111', 'bbbb2222', 'cccc3333'].map(rules.hashBackupCode);

test('a code matches its own hash and nothing else', function() {
  assert.equal(rules.matchingCodeIndex(hashes, 'bbbb2222'), 1);
  assert.equal(rules.matchingCodeIndex(hashes, ' bbbb2222 '), 1, 'surrounding spaces are ignored');
  assert.equal(rules.matchingCodeIndex(hashes, 'bbbb2223'), -1);
  assert.equal(rules.matchingCodeIndex(hashes, ''), -1);
  assert.equal(rules.matchingCodeIndex(hashes, hashes[1]), -1, 'the stored hash itself is not a code');
  assert.equal(rules.matchingCodeIndex([], 'bbbb2222'), -1);
  assert.equal(rules.matchingCodeIndex(undefined, 'bbbb2222'), -1);
  assert.equal(rules.matchingCodeIndex(hashes, { $ne: null }), -1);
  assert.equal(rules.matchingCodeIndex([null, 7, 'zz', hashes[0]], 'aaaa1111'), 3, 'malformed stored entries are skipped');
});

test('a used code is removed', function() {
  const left = rules.withoutCode(hashes, 1);
  assert.deepEqual(left, [hashes[0], hashes[2]]);
  assert.equal(rules.matchingCodeIndex(left, 'bbbb2222'), -1);
  assert.equal(hashes.length, 3, 'the input is not changed');
});

test('five failures in a row lock the backup-code path for fifteen minutes', function() {
  const start = 1000000;
  let failures;
  for (let attempt = 1; attempt < rules.MAX_FAILURES; attempt++) {
    failures = rules.afterFailure(failures, start);
    assert.equal(failures.count, attempt);
    assert.equal(rules.lockState(failures, start).locked, false);
  }
  failures = rules.afterFailure(failures, start);
  assert.equal(rules.lockState(failures, start).locked, true);
  assert.equal(rules.lockState(failures, start).retryAfterMilliseconds, rules.LOCK_MILLISECONDS);
  assert.equal(rules.lockState(failures, start + rules.LOCK_MILLISECONDS - 1).locked, true);
  assert.equal(rules.lockState(failures, start + rules.LOCK_MILLISECONDS).locked, false);
  // after the lock runs out the count starts again
  assert.deepEqual(rules.afterFailure(failures, start + rules.LOCK_MILLISECONDS), { count: 1, lockedUntil: 0 });
});

test('a missing or malformed failure record is no lock and counts from one', function() {
  assert.equal(rules.lockState(undefined, 5).locked, false);
  assert.equal(rules.lockState({ lockedUntil: 'tomorrow' }, 5).locked, false);
  assert.deepEqual(rules.afterFailure({ count: -3 }, 5), { count: 1, lockedUntil: 0 });
  assert.deepEqual(rules.afterFailure({ count: 'many' }, 5), { count: 1, lockedUntil: 0 });
});
