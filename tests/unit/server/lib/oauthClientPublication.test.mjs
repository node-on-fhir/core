// tests/unit/server/lib/oauthClientPublication.test.mjs
//
// Field rules for the "OAuthClients" publication.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { LAUNCHER_FIELDS, SECRET_FIELDS, publicationFields, audienceFor } = require('../../../../server/lib/oauthClientPublication.js');

test('audienceFor', function() {
  assert.equal(audienceFor(null, true), 'none');
  assert.equal(audienceFor(undefined, false), 'none');
  assert.equal(audienceFor('u1', false), 'user');
  assert.equal(audienceFor('u1', 'yes'), 'user');
  assert.equal(audienceFor('u1', true), 'admin');
});

test('signed out publishes nothing', function() {
  assert.equal(publicationFields('none'), null);
  assert.equal(publicationFields(undefined), null);
  assert.equal(publicationFields('anything-else'), null);
});

test('a user gets an allowlist with no secret in it', function() {
  const fields = publicationFields('user');
  assert.deepEqual(Object.keys(fields).sort(), LAUNCHER_FIELDS.slice().sort());
  assert.ok(Object.values(fields).every(function(value) { return value === 1; }));
  for (const name of Object.keys(fields)) {
    assert.equal(/(secret|token|assertion|code|patient|user_id|encounter|scope)/i.test(name), false, name);
  }
});

test('an admin gets an exclusion list covering every secret-bearing field', function() {
  const fields = publicationFields('admin');
  assert.ok(Object.values(fields).every(function(value) { return value === 0; }));
  for (const name of ['client_secret', 'access_token', 'refresh_token', 'id_token', 'authorization_code', 'code_challenge', 'code_verifier', 'launch_context', 'launch_context_used_hash', 'state', 'nonce']) {
    assert.equal(fields[name], 0, name);
  }
  assert.deepEqual(Object.keys(fields).sort(), SECRET_FIELDS.slice().sort());
  assert.equal('client_name' in fields, false);
});
