// tests/unit/server/lib/basicAuthSecrets.test.mjs
//
// The system account has no default secret, and secrets are compared safely.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { isUsableSystemSecret, systemSecretMatches, storedSecretMatches } = require('../../../../server/lib/basicAuthSecrets.js');

const REAL = 'k3Jx9-not-a-real-deployment-value-77';

test('no configured secret means the system account is off', function() {
  for (const configured of [undefined, null, '', 42, {}]) {
    assert.equal(isUsableSystemSecret(configured), false);
    assert.equal(systemSecretMatches('change-me-in-production', configured), false);
    assert.equal(systemSecretMatches('', configured), false);
    assert.equal(systemSecretMatches(undefined, configured), false);
  }
});

test('the old built-in default and documentation placeholders never work', function() {
  for (const placeholder of ['change-me-in-production', 'your-super-secure-system-secret-here', 'DEPRECATED-USE-JWT', ' Change-Me-In-Production ']) {
    assert.equal(isUsableSystemSecret(placeholder), false, placeholder);
    assert.equal(systemSecretMatches(placeholder, placeholder), false, placeholder);
  }
});

test('a short secret is refused', function() {
  assert.equal(isUsableSystemSecret('short'), false);
  assert.equal(systemSecretMatches('short', 'short'), false);
});

test('a configured secret matches only itself', function() {
  assert.equal(systemSecretMatches(REAL, REAL), true);
  assert.equal(systemSecretMatches(REAL + 'x', REAL), false);
  assert.equal(systemSecretMatches(REAL.slice(0, -1), REAL), false);
  assert.equal(systemSecretMatches('', REAL), false);
  assert.equal(systemSecretMatches(undefined, REAL), false);
  assert.equal(systemSecretMatches({ toString: function() { return REAL; } }, REAL), false);
});

test('storedSecretMatches', function() {
  assert.equal(storedSecretMatches('abc123', 'abc123'), true);
  assert.equal(storedSecretMatches('abc124', 'abc123'), false);
  assert.equal(storedSecretMatches(undefined, undefined), false);
  assert.equal(storedSecretMatches('', ''), false);
  assert.equal(storedSecretMatches('abc123', undefined), false);
  assert.equal(storedSecretMatches(undefined, 'abc123'), false);
  assert.equal(storedSecretMatches(null, null), false);
});

test('FhirAuth has no built-in system secret and no header-only system grant', async function() {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const url = await import('node:url');
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  const source = fs.readFileSync(path.resolve(here, '../../../../server/lib/FhirAuth.js'), 'utf8');
  const code = source.split('\n').filter(function(line) { return !line.trim().startsWith('//'); }).join('\n');
  assert.equal(code.includes('change-me-in-production'), false, 'a default system secret is back');
  // The block guarded by enableJwtBackendServices must not build an authorization context.
  const start = code.indexOf("enableJwtBackendServices')");
  assert.notEqual(start, -1);
  const block = code.slice(start, code.indexOf('\n  }\n', start));
  assert.equal(/authorizationContext\s*=/.test(block), false, 'enableJwtBackendServices grants access again');
  assert.equal(/client_secret'\)\s*===|===\s*get\([^)]*client_secret/.test(code), false, 'a client secret is compared with ===');
});
