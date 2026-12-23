// tests/unit/server/lib/tokenClientAuthentication.test.mjs
//
// Client authentication for the authorization_code grant, decided before any
// token is stored.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  safeEqual,
  parseBasicCredentials,
  registeredAuthMethod,
  authenticateCodeGrantClient,
  authenticateRefreshClient
} = require('../../../../server/lib/tokenClientAuthentication.js');

function basicHeader(id, secret) {
  return 'Basic ' + Buffer.from(id + ':' + secret).toString('base64');
}

const CONFIDENTIAL = { _id: 'conf-1', client_id: 'conf-1', token_endpoint_auth_method: 'client_secret_basic', client_secret: 'correct-horse' };
const CONFIDENTIAL_POST = { _id: 'conf-2', client_id: 'conf-2', token_endpoint_auth_method: 'client_secret_post', client_secret: 'battery-staple' };
const DEFAULTED = { _id: 'conf-3', client_id: 'conf-3', client_secret: 'issued-by-default' };
const PUBLIC = { _id: 'pub-1', client_id: 'pub-1', token_endpoint_auth_method: 'none' };
const ASYMMETRIC = { _id: 'asym-1', client_id: 'asym-1', token_endpoint_auth_method: 'private_key_jwt', jwks_uri: 'https://client.example/jwks.json' };

test('safeEqual', function() {
  assert.equal(safeEqual('abc', 'abc'), true);
  assert.equal(safeEqual('abc', 'abd'), false);
  assert.equal(safeEqual('abc', 'abcd'), false);
  assert.equal(safeEqual('', ''), true);
  assert.equal(safeEqual(undefined, undefined), false);
  assert.equal(safeEqual('abc', { toString: function() { return 'abc'; } }), false);
});

test('parseBasicCredentials', function() {
  assert.deepEqual(parseBasicCredentials(basicHeader('id', 'secret')), { clientId: 'id', clientSecret: 'secret' });
  assert.deepEqual(parseBasicCredentials(basicHeader('id', 'se:cr:et')), { clientId: 'id', clientSecret: 'se:cr:et' });
  assert.deepEqual(parseBasicCredentials('Basic ' + Buffer.from('id-only').toString('base64')), { clientId: 'id-only', clientSecret: '' });
  assert.equal(parseBasicCredentials('Bearer abc'), null);
  assert.equal(parseBasicCredentials(undefined), null);
  assert.equal(parseBasicCredentials('Basic ' + Buffer.from(':secret').toString('base64')), null);
});

test('registeredAuthMethod', function() {
  assert.equal(registeredAuthMethod(CONFIDENTIAL), 'client_secret_basic');
  assert.equal(registeredAuthMethod(DEFAULTED), 'client_secret_basic');
  assert.equal(registeredAuthMethod(PUBLIC), 'none');
  assert.equal(registeredAuthMethod({ _id: 'x' }), 'none');
  assert.equal(registeredAuthMethod(ASYMMETRIC), 'private_key_jwt');
});

test('no client named at all is refused', function() {
  for (const client of [CONFIDENTIAL, PUBLIC, ASYMMETRIC]) {
    const result = authenticateCodeGrantClient({ client: client });
    assert.equal(result.ok, false);
    assert.equal(result.status, 401);
    assert.equal(result.error, 'invalid_client');
  }
});

test('a client id that is not the code owner is refused', function() {
  assert.equal(authenticateCodeGrantClient({ client: PUBLIC, bodyClientId: 'someone-else' }).ok, false);
  assert.equal(authenticateCodeGrantClient({ client: CONFIDENTIAL, basic: { clientId: 'someone-else', clientSecret: 'correct-horse' } }).ok, false);
  assert.equal(authenticateCodeGrantClient({ client: ASYMMETRIC, hasClientAssertion: true, assertionClientId: 'someone-else' }).ok, false);
  // every presented id must match, not just one of them
  assert.equal(authenticateCodeGrantClient({ client: CONFIDENTIAL, basic: { clientId: 'conf-1', clientSecret: 'correct-horse' }, bodyClientId: 'someone-else' }).ok, false);
});

test('confidential client', async function(t) {
  await t.test('correct secret by Basic header', function() {
    assert.deepEqual(authenticateCodeGrantClient({ client: CONFIDENTIAL, basic: parseBasicCredentials(basicHeader('conf-1', 'correct-horse')) }), { ok: true, via: 'client_secret' });
  });

  await t.test('correct secret in the body', function() {
    assert.equal(authenticateCodeGrantClient({ client: CONFIDENTIAL_POST, bodyClientId: 'conf-2', bodyClientSecret: 'battery-staple' }).ok, true);
  });

  await t.test('id without a secret is refused', function() {
    assert.equal(authenticateCodeGrantClient({ client: CONFIDENTIAL, bodyClientId: 'conf-1' }).ok, false);
    assert.equal(authenticateCodeGrantClient({ client: CONFIDENTIAL, basic: { clientId: 'conf-1', clientSecret: '' } }).ok, false);
  });

  await t.test('wrong secret is refused', function() {
    assert.equal(authenticateCodeGrantClient({ client: CONFIDENTIAL, basic: { clientId: 'conf-1', clientSecret: 'wrong' } }).ok, false);
    assert.equal(authenticateCodeGrantClient({ client: CONFIDENTIAL, bodyClientId: 'conf-1', bodyClientSecret: 'correct-hors' }).ok, false);
  });

  await t.test('a registration with a secret and no method is confidential', function() {
    assert.equal(authenticateCodeGrantClient({ client: DEFAULTED, bodyClientId: 'conf-3' }).ok, false);
    assert.equal(authenticateCodeGrantClient({ client: DEFAULTED, basic: { clientId: 'conf-3', clientSecret: 'issued-by-default' } }).ok, true);
  });

  await t.test('a record marked confidential with no stored secret is refused', function() {
    const broken = { _id: 'b', client_id: 'b', token_endpoint_auth_method: 'client_secret_basic' };
    assert.equal(authenticateCodeGrantClient({ client: broken, basic: { clientId: 'b', clientSecret: 'anything' } }).ok, false);
  });

  await t.test('a client_assertion cannot stand in for the secret', function() {
    assert.equal(authenticateCodeGrantClient({ client: CONFIDENTIAL, hasClientAssertion: true, assertionClientId: 'conf-1' }).ok, false);
  });
});

test('public client', function() {
  assert.deepEqual(authenticateCodeGrantClient({ client: PUBLIC, bodyClientId: 'pub-1' }), { ok: true, via: 'public' });
  assert.equal(authenticateCodeGrantClient({ client: { _id: 'mongo-id', client_id: 'pub-2', token_endpoint_auth_method: 'none' }, bodyClientId: 'mongo-id' }).ok, true);
});

test('asymmetric client', async function(t) {
  await t.test('with an assertion: passes here, signature still to be verified', function() {
    assert.deepEqual(
      authenticateCodeGrantClient({ client: ASYMMETRIC, hasClientAssertion: true, assertionClientId: 'asym-1' }),
      { ok: true, via: 'client_assertion', assertionVerificationRequired: true }
    );
  });

  await t.test('without an assertion is refused, even with its id', function() {
    assert.equal(authenticateCodeGrantClient({ client: ASYMMETRIC, bodyClientId: 'asym-1' }).ok, false);
  });

  await t.test('an assertion with no iss/sub is left to the endpoint assertion checks', function() {
    const result = authenticateCodeGrantClient({ client: ASYMMETRIC, hasClientAssertion: true });
    assert.equal(result.ok, true);
    assert.equal(result.assertionVerificationRequired, true);
  });
});

test('unknown auth method and missing client are refused', function() {
  assert.equal(authenticateCodeGrantClient({ client: { _id: 'x', client_id: 'x', token_endpoint_auth_method: 'tls_client_auth' }, bodyClientId: 'x' }).ok, false);
  assert.equal(authenticateCodeGrantClient({ client: null, bodyClientId: 'x' }).ok, false);
  assert.equal(authenticateCodeGrantClient(undefined).ok, false);
});

test('a client that registered keys and named no method may use a client_assertion', async function(t) {
  const DEFAULTED_WITH_KEYS = { _id: 'both-1', client_id: 'both-1', client_secret: 'issued-by-default', jwks_uri: 'https://client.example/jwks.json' };
  const DEFAULTED_WITH_JWKS = { _id: 'both-2', client_id: 'both-2', client_secret: 'issued-by-default', jwks: { keys: [] } };

  await t.test('assertion: passes here, signature still to be verified', function() {
    for (const client of [DEFAULTED_WITH_KEYS, DEFAULTED_WITH_JWKS]) {
      const result = authenticateCodeGrantClient({ client: client, hasClientAssertion: true, assertionClientId: client.client_id });
      assert.equal(result.ok, true);
      assert.equal(result.assertionVerificationRequired, true);
    }
  });

  await t.test('its secret still works, and a wrong secret is still refused', function() {
    assert.equal(authenticateCodeGrantClient({ client: DEFAULTED_WITH_KEYS, bodyClientId: 'both-1', bodyClientSecret: 'issued-by-default' }).ok, true);
    assert.equal(authenticateCodeGrantClient({ client: DEFAULTED_WITH_KEYS, bodyClientId: 'both-1', bodyClientSecret: 'wrong' }).ok, false);
    assert.equal(authenticateCodeGrantClient({ client: DEFAULTED_WITH_KEYS, bodyClientId: 'both-1' }).ok, false);
  });

  await t.test('an explicitly registered secret method is still enforced, keys or not', function() {
    const explicit = Object.assign({}, DEFAULTED_WITH_KEYS, { token_endpoint_auth_method: 'client_secret_basic' });
    assert.equal(authenticateCodeGrantClient({ client: explicit, hasClientAssertion: true, assertionClientId: 'both-1' }).ok, false);
  });

  await t.test('a defaulted client with no keys cannot use an assertion', function() {
    assert.equal(authenticateCodeGrantClient({ client: DEFAULTED, hasClientAssertion: true, assertionClientId: 'conf-3' }).ok, false);
  });
});

test('authenticateRefreshClient (security sweep M-2)', async function(t) {
  await t.test('a confidential client must present its secret', function() {
    const none = authenticateRefreshClient({ client: CONFIDENTIAL });
    assert.equal(none.ok, false);
    assert.equal(none.status, 401);
    assert.equal(none.error, 'invalid_client');
    assert.equal(authenticateRefreshClient({ client: CONFIDENTIAL, bodyClientId: 'conf-1' }).ok, false);
    assert.equal(authenticateRefreshClient({ client: CONFIDENTIAL, basic: parseBasicCredentials(basicHeader('conf-1', 'wrong')) }).ok, false);
    assert.deepEqual(authenticateRefreshClient({ client: CONFIDENTIAL, basic: parseBasicCredentials(basicHeader('conf-1', 'correct-horse')) }), { ok: true, via: 'client_secret' });
    assert.equal(authenticateRefreshClient({ client: CONFIDENTIAL_POST, bodyClientId: 'conf-2', bodyClientSecret: 'battery-staple' }).ok, true);
  });

  await t.test('a client issued a secret by default must present it too', function() {
    assert.equal(authenticateRefreshClient({ client: DEFAULTED }).ok, false);
    assert.equal(authenticateRefreshClient({ client: DEFAULTED, basic: parseBasicCredentials(basicHeader('conf-3', 'issued-by-default')) }).ok, true);
  });

  await t.test('a public client needs nothing more than its refresh token', function() {
    assert.deepEqual(authenticateRefreshClient({ client: PUBLIC }), { ok: true, via: 'public' });
    assert.equal(authenticateRefreshClient({ client: PUBLIC, bodyClientId: 'pub-1' }).ok, true);
  });

  await t.test('naming a different client is refused, for a public client too', function() {
    const result = authenticateRefreshClient({ client: PUBLIC, bodyClientId: 'someone-else' });
    assert.equal(result.ok, false);
    assert.match(result.description, /refresh token/);
    assert.equal(authenticateRefreshClient({ client: CONFIDENTIAL, basic: parseBasicCredentials(basicHeader('conf-2', 'correct-horse')) }).ok, false);
  });

  await t.test('a private_key_jwt client must send an assertion, which the endpoint then verifies', function() {
    assert.equal(authenticateRefreshClient({ client: ASYMMETRIC }).ok, false);
    assert.equal(authenticateRefreshClient({ client: ASYMMETRIC, bodyClientId: 'asym-1' }).ok, false);
    assert.deepEqual(authenticateRefreshClient({ client: ASYMMETRIC, hasClientAssertion: true, assertionClientId: 'asym-1' }),
      { ok: true, via: 'client_assertion', assertionVerificationRequired: true });
    assert.equal(authenticateRefreshClient({ client: ASYMMETRIC, hasClientAssertion: true, assertionClientId: 'other' }).ok, false);
  });

  await t.test('a secret client cannot swap in an assertion', function() {
    assert.equal(authenticateRefreshClient({ client: CONFIDENTIAL, hasClientAssertion: true, assertionClientId: 'conf-1' }).ok, false);
  });

  await t.test('no client record is refused', function() {
    assert.equal(authenticateRefreshClient({ client: null }).ok, false);
  });
});
