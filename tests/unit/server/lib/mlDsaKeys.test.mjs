// tests/unit/server/lib/mlDsaKeys.test.mjs
//
// ML-DSA signing keys come from settings, beside private.x509, one key per
// purpose. Keys here are generated for the test run.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { generateKeyPairSync, KeyObject } from 'node:crypto';

const require = createRequire(import.meta.url);
const { ML_DSA_KEY_PURPOSES, loadMlDsaKeys, describeMlDsaKeys } = require('../../../../server/lib/mlDsaKeys.js');
const { akpThumbprint, signJwt, verifyJwt } = require('../../../../server/lib/TokenSigner.js');

function pem(name) {
  return generateKeyPairSync(name).privateKey.export({ type: 'pkcs8', format: 'pem' });
}
function jwk(name) {
  return generateKeyPairSync(name).privateKey.export({ format: 'jwk' });
}

test('the purposes are fixed', function() {
  assert.deepEqual(ML_DSA_KEY_PURPOSES, ['oauth', 'auditEvent', 'provenance', 'clientAssertion']);
});

test('one key per purpose, from PEM or JWK', function() {
  const oauthPem = pem('ml-dsa-87');
  const auditJwk = jwk('ml-dsa-65');
  const provenancePem = pem('ml-dsa-44');
  const loaded = loadMlDsaKeys({
    x509: { privateKey: 'unrelated', publicKey: 'unrelated' },
    mlDsa: { keys: {
      oauth: { algorithm: 'ML-DSA-87', privateKey: oauthPem },
      auditEvent: { privateJwk: auditJwk },
      provenance: { privateKey: provenancePem },
      clientAssertion: { algorithm: 'ML-DSA-87', privateKey: pem('ml-dsa-87') }
    } }
  });
  assert.deepEqual(loaded.problems, []);
  assert.deepEqual(Object.keys(loaded.keys).sort(), ['auditEvent', 'clientAssertion', 'oauth', 'provenance']);

  assert.equal(loaded.keys.oauth.algorithm, 'ML-DSA-87');
  assert.equal(loaded.keys.auditEvent.algorithm, 'ML-DSA-65');
  assert.equal(loaded.keys.provenance.algorithm, 'ML-DSA-44');
  assert.equal(loaded.keys.clientAssertion.algorithm, 'ML-DSA-87');
  for (const purpose of ML_DSA_KEY_PURPOSES) {
    const entry = loaded.keys[purpose];
    assert.equal(entry.purpose, purpose);
    assert.ok(entry.privateKey instanceof KeyObject);
    assert.equal(entry.privateKey.type, 'private');
    assert.equal(entry.kid, akpThumbprint(entry.privateKey));
    assert.deepEqual(Object.keys(entry.publicJwk).sort(), ['alg', 'kid', 'kty', 'pub', 'use']);
    assert.equal(entry.publicJwk.kid, entry.kid);
    // the loaded key signs, and its published JWK verifies
    const token = signJwt({ sub: purpose }, entry.privateKey, { algorithm: entry.algorithm, keyid: entry.kid });
    assert.equal(verifyJwt(token, entry.publicJwk, { algorithms: [entry.algorithm] }).sub, purpose);
  }
});

test('nothing configured loads nothing and is not a problem', function() {
  for (const settings of [undefined, {}, { x509: {} }, { mlDsa: {} }, { mlDsa: { keys: {} } }]) {
    assert.deepEqual(loadMlDsaKeys(settings), { keys: {}, problems: [] });
  }
});

test('a purpose may be left out', function() {
  const loaded = loadMlDsaKeys({ mlDsa: { keys: { auditEvent: { privateKey: pem('ml-dsa-87') } } } });
  assert.deepEqual(Object.keys(loaded.keys), ['auditEvent']);
  assert.deepEqual(loaded.problems, []);
});

test('problems are reported per purpose, without key material, and the key is not loaded', async function(t) {
  await t.test('declared algorithm does not match the key', function() {
    const loaded = loadMlDsaKeys({ mlDsa: { keys: { oauth: { algorithm: 'ML-DSA-87', privateKey: pem('ml-dsa-65') } } } });
    assert.deepEqual(loaded.keys, {});
    assert.equal(loaded.problems.length, 1);
    assert.equal(loaded.problems[0].purpose, 'oauth');
    assert.match(loaded.problems[0].reason, /ML-DSA-87/);
  });

  await t.test('not an ML-DSA key, unreadable, or no key at all', function() {
    const rsaPem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
    const loaded = loadMlDsaKeys({ mlDsa: { keys: {
      oauth: { privateKey: rsaPem },
      auditEvent: { privateKey: '-----BEGIN PRIVATE KEY-----\nnot-a-key\n-----END PRIVATE KEY-----' },
      provenance: { algorithm: 'ML-DSA-87' }
    } } });
    assert.deepEqual(loaded.keys, {});
    assert.deepEqual(loaded.problems.map(function(problem) { return problem.purpose; }).sort(), ['auditEvent', 'oauth', 'provenance']);
    assert.equal(JSON.stringify(loaded.problems).includes('not-a-key'), false);
    assert.equal(JSON.stringify(loaded.problems).includes(rsaPem.slice(40, 80)), false);
  });

  await t.test('a public key where a private key is needed', function() {
    const publicJwk = generateKeyPairSync('ml-dsa-65').publicKey.export({ format: 'jwk' });
    const loaded = loadMlDsaKeys({ mlDsa: { keys: { oauth: { privateJwk: publicJwk } } } });
    assert.deepEqual(loaded.keys, {});
    assert.equal(loaded.problems.length, 1);
  });

  await t.test('an unknown purpose is reported, not loaded', function() {
    const loaded = loadMlDsaKeys({ mlDsa: { keys: { everything: { privateKey: pem('ml-dsa-87') }, oauth: { privateKey: pem('ml-dsa-87') } } } });
    assert.deepEqual(Object.keys(loaded.keys), ['oauth']);
    assert.deepEqual(loaded.problems.map(function(problem) { return problem.purpose; }), ['everything']);
  });

  await t.test('an entry that is not an object, and a keys value that is not an object', function() {
    assert.equal(loadMlDsaKeys({ mlDsa: { keys: { oauth: 'a string' } } }).problems.length, 1);
    assert.equal(loadMlDsaKeys({ mlDsa: { keys: ['x'] } }).problems.length, 1);
  });
});

test('the same key configured for two purposes is refused for both', function() {
  const shared = pem('ml-dsa-87');
  const loaded = loadMlDsaKeys({ mlDsa: { keys: {
    oauth: { privateKey: shared },
    auditEvent: { privateKey: shared },
    provenance: { privateKey: pem('ml-dsa-87') }
  } } });
  assert.deepEqual(Object.keys(loaded.keys), ['provenance']);
  assert.deepEqual(loaded.problems.map(function(problem) { return problem.purpose; }).sort(), ['auditEvent', 'oauth']);
  for (const problem of loaded.problems) {
    assert.match(problem.reason, /one key per purpose/);
  }
});

test('describeMlDsaKeys gives purposes, algorithms and kids only', function() {
  const privatePem = pem('ml-dsa-87');
  const seed = generateKeyPairSync('ml-dsa-87').privateKey.export({ format: 'jwk' }).priv;
  const loaded = loadMlDsaKeys({ mlDsa: { keys: { oauth: { privateKey: privatePem }, auditEvent: { privateKey: 'junk' } } } });
  const description = describeMlDsaKeys(loaded);
  assert.deepEqual(description.loaded, [{ purpose: 'oauth', algorithm: 'ML-DSA-87', kid: loaded.keys.oauth.kid }]);
  assert.deepEqual(description.problems.map(function(problem) { return problem.purpose; }), ['auditEvent']);
  const text = JSON.stringify(description);
  assert.equal(/PRIVATE|priv"|BEGIN/.test(text), false);
  assert.equal(text.includes(privatePem.split('\n')[1]), false);
  assert.equal(typeof seed, 'string');
});

// --- 3.6b: generating keys as a settings snippet

const { DEFAULT_NEW_KEY_ALGORITHM, generateMlDsaSettingsSnippet } = require('../../../../server/lib/mlDsaKeys.js');

test('generated snippet: one fresh ML-DSA-87 key per purpose by default, and it loads', function() {
  assert.equal(DEFAULT_NEW_KEY_ALGORITHM, 'ML-DSA-87');
  const generated = generateMlDsaSettingsSnippet();
  assert.deepEqual(Object.keys(generated.snippet), ['mlDsa']);
  assert.deepEqual(Object.keys(generated.snippet.mlDsa.keys), ['oauth', 'auditEvent', 'provenance', 'clientAssertion']);
  assert.deepEqual(generated.keys.map(function(key) { return key.purpose + ' ' + key.algorithm; }), ['oauth ML-DSA-87', 'auditEvent ML-DSA-87', 'provenance ML-DSA-87', 'clientAssertion ML-DSA-87']);

  // round trip: what an operator pastes under "private" loads with no problems
  const pasted = JSON.parse(JSON.stringify({ x509: { publicKey: 'existing' }, mlDsa: generated.snippet.mlDsa }));
  const loaded = loadMlDsaKeys(pasted);
  assert.deepEqual(loaded.problems, []);
  for (const key of generated.keys) {
    assert.equal(loaded.keys[key.purpose].kid, key.kid);
    assert.equal(loaded.keys[key.purpose].algorithm, 'ML-DSA-87');
  }
  // a different key for every purpose
  assert.equal(new Set(generated.keys.map(function(key) { return key.kid; })).size, ML_DSA_KEY_PURPOSES.length);
});

test('generated snippet: the public summary carries no key material', function() {
  const generated = generateMlDsaSettingsSnippet({ algorithm: 'ML-DSA-65' });
  const summary = JSON.stringify(generated.keys);
  assert.equal(/PRIVATE|BEGIN|priv/.test(summary), false);
  for (const purpose of Object.keys(generated.snippet.mlDsa.keys)) {
    const body = generated.snippet.mlDsa.keys[purpose].privateKey.split('\n')[1];
    assert.equal(summary.includes(body), false);
  }
});

test('generated snippet: algorithm and purposes can be chosen; every call makes new keys', function() {
  const small = generateMlDsaSettingsSnippet({ algorithm: 'ML-DSA-44', purposes: ['provenance', 'auditEvent'] });
  assert.deepEqual(Object.keys(small.snippet.mlDsa.keys), ['auditEvent', 'provenance']);
  assert.equal(loadMlDsaKeys(small.snippet).keys.auditEvent.algorithm, 'ML-DSA-44');
  const again = generateMlDsaSettingsSnippet({ algorithm: 'ML-DSA-44', purposes: ['auditEvent'] });
  assert.notEqual(again.keys[0].kid, small.keys[0].kid);
});

test('generated snippet: bad options are refused', function() {
  assert.throws(function() { generateMlDsaSettingsSnippet({ algorithm: 'RS256' }); }, /algorithm/);
  assert.throws(function() { generateMlDsaSettingsSnippet({ algorithm: 'ml-dsa-87' }); }, /algorithm/);
  assert.throws(function() { generateMlDsaSettingsSnippet({ purposes: [] }); }, /purposes/);
  assert.throws(function() { generateMlDsaSettingsSnippet({ purposes: ['everything'] }); }, /purposes/);
  assert.throws(function() { generateMlDsaSettingsSnippet({ purposes: 'oauth' }); }, /purposes/);
});
