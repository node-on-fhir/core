// tests/rpc/methods/oauthRateLimit.test.mjs
//
// Rate limiting on the OAuth endpoints (security sweep 2026-12-22, M-4),
// against a booted dev/TEST_RUN server. Each route has a budget per client
// address; past it the answer is 429 with Retry-After. Before the fix these
// endpoints had no limit.
// Exercised on GET /oauth/getIdentity, which no other suite calls, so
// spending its budget cannot make another suite fail. The requests carry no
// token and are refused with 401 until the budget (120 a minute by default)
// is spent.
//
//   node --test tests/rpc/methods/oauthRateLimit.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { BASE_URL } from '../lib/rpcClient.mjs';

const ATTEMPTS = 140;

test('an OAuth endpoint answers 429 once an address has spent its budget', { timeout: 120000 }, async function() {
  // A run shortly after another finds the budget already spent. Wait for it
  // to come back (at most the one-minute interval) so the count starts clean.
  const first = await fetch(BASE_URL + '/oauth/getIdentity');
  await first.text();
  if (first.status === 429) {
    const waitSeconds = Number(first.headers.get('retry-after')) || 60;
    await new Promise(function(resolve) { setTimeout(resolve, (waitSeconds + 1) * 1000); });
  }

  const statuses = [];
  let retryAfter = null;
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const response = await fetch(BASE_URL + '/oauth/getIdentity');
    await response.text();
    statuses.push(response.status);
    if (response.status === 429) {
      retryAfter = response.headers.get('retry-after');
      break;
    }
  }
  const limited = statuses.indexOf(429);
  assert.notEqual(limited, -1, 'a 429 arrives within ' + ATTEMPTS + ' requests; got ' + JSON.stringify(statuses.slice(-5)));
  assert.ok(limited >= 1, 'the first request is not limited');
  assert.ok(statuses.slice(0, limited).every(function(status) { return status === 401; }), 'requests inside the budget are answered normally');
  assert.ok(Number(retryAfter) > 0, 'Retry-After says when to try again');
});
