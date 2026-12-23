// server/lib/backupCodeRules.js
//
// Pure rules for signing in with a two-factor backup code (security sweep
// 2026-12-22, H-4): matching a code against the stored hashes, and locking the
// backup-code path for an account after repeated failures. The sign-in itself
// is the login handler in imports/accounts/server/backupCodeLogin.js.
//
// CommonJS; only node's crypto. Used by Meteor and by node --test.

const crypto = require('crypto');

const MAX_FAILURES = 5;                    // consecutive failures before the lock
const LOCK_MILLISECONDS = 15 * 60 * 1000;  // how long the lock lasts

function hashBackupCode(code) {
  return crypto.createHash('sha256').update(String(code)).digest('hex');
}

// Index of the stored hash this code matches, or -1. Every stored hash is
// compared, in constant time each, so timing does not say which one matched.
function matchingCodeIndex(storedHashes, code) {
  if (typeof code !== 'string' || code.length === 0 || !Array.isArray(storedHashes)) {
    return -1;
  }
  const candidate = Buffer.from(hashBackupCode(code.trim()), 'hex');
  let found = -1;
  storedHashes.forEach(function(stored, index) {
    if (typeof stored !== 'string') {
      return;
    }
    const storedBuffer = Buffer.from(stored, 'hex');
    if (storedBuffer.length === candidate.length && crypto.timingSafeEqual(storedBuffer, candidate) && found === -1) {
      found = index;
    }
  });
  return found;
}

// The stored hashes with one removed (a code works once).
function withoutCode(storedHashes, index) {
  return (Array.isArray(storedHashes) ? storedHashes : []).filter(function(stored, position) { return position !== index; });
}

// failures: { count, lockedUntil } as stored on the account, or undefined.
// now: milliseconds. Returns { locked, retryAfterMilliseconds }.
function lockState(failures, now) {
  const lockedUntil = failures && Number.isFinite(failures.lockedUntil) ? failures.lockedUntil : 0;
  if (lockedUntil > now) {
    return { locked: true, retryAfterMilliseconds: lockedUntil - now };
  }
  return { locked: false, retryAfterMilliseconds: 0 };
}

// The failure record after one more failed attempt. The fifth failure in a
// row starts the lock; an expired lock starts the count again.
function afterFailure(failures, now) {
  const expired = failures && Number.isFinite(failures.lockedUntil) && failures.lockedUntil > 0 && failures.lockedUntil <= now;
  const previous = (!failures || expired || !Number.isInteger(failures.count) || failures.count < 0) ? 0 : failures.count;
  const count = previous + 1;
  if (count >= MAX_FAILURES) {
    return { count: count, lockedUntil: now + LOCK_MILLISECONDS };
  }
  return { count: count, lockedUntil: 0 };
}

module.exports = { MAX_FAILURES, LOCK_MILLISECONDS, hashBackupCode, matchingCodeIndex, withoutCode, lockState, afterFailure };
