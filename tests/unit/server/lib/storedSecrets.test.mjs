// tests/unit/server/lib/storedSecrets.test.mjs
//
//   node --test tests/unit/server/lib/storedSecrets.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const secrets = require('../../../../server/lib/storedSecrets.js');

// Any string will do; a plain phrase so nothing here looks like a credential.
const SAMPLE = 'a value presented by a client';
const HASH = secrets.hashValue(SAMPLE);

test('a hash is 64 hex characters and is not the value', function() {
  assert.match(HASH, /^[0-9a-f]{64}$/);
  assert.notEqual(HASH, SAMPLE);
  assert.equal(secrets.hashValue(SAMPLE), HASH);
  assert.notEqual(secrets.hashValue(SAMPLE + 'x'), HASH);
});

test('only the four known fields are stored secrets', function() {
  assert.deepEqual(secrets.PLAIN_FIELDS, ['access_token', 'refresh_token', 'authorization_code', 'client_secret']);
  assert.throws(function() { secrets.hashFieldFor('client_id'); });
  assert.throws(function() { secrets.hashFieldFor('constructor'); });
  assert.throws(function() { secrets.lookupSelectors('__proto__', SAMPLE); });
});

test('lookup tries the hashed shape, then the old plain shape', function() {
  assert.deepEqual(secrets.lookupSelectors('access_token', SAMPLE), [
    { shape: 'hashed', selector: { access_token_hash: HASH } },
    { shape: 'plain', selector: { access_token: SAMPLE } }
  ]);
});

test('a missing or malformed value yields no query at all', function() {
  for (const value of [undefined, null, '', 0, false, {}, { $ne: null }, ['x'], { $exists: false }]) {
    assert.deepEqual(secrets.lookupSelectors('refresh_token', value), []);
    assert.deepEqual(secrets.holdsValueSelector('authorization_code', value), { _id: { $in: [] } });
    assert.equal(secrets.matches({ access_token: 'x', access_token_hash: secrets.hashValue('x') }, 'access_token', value).match, false);
  }
});

test('matching works for both shapes and prefers the hash', function() {
  assert.deepEqual(secrets.matches({ client_secret_hash: HASH }, 'client_secret', SAMPLE), { match: true, shape: 'hashed' });
  assert.deepEqual(secrets.matches({ client_secret: SAMPLE }, 'client_secret', SAMPLE), { match: true, shape: 'plain' });
  assert.equal(secrets.matches({ client_secret_hash: HASH }, 'client_secret', SAMPLE + 'x').match, false);
  assert.equal(secrets.matches({ client_secret: SAMPLE }, 'client_secret', SAMPLE.slice(1)).match, false);
  assert.equal(secrets.matches({}, 'client_secret', SAMPLE).match, false);
  assert.equal(secrets.matches(null, 'client_secret', SAMPLE).match, false);
  // presenting the stored hash itself is not presenting the secret
  assert.equal(secrets.matches({ client_secret_hash: HASH }, 'client_secret', HASH).match, false);
  // once a hash is on record, a stale plain value beside it is ignored
  assert.equal(secrets.matches({ client_secret_hash: HASH, client_secret: 'old' }, 'client_secret', 'old').match, false);
});

test('hasValue sees either shape', function() {
  assert.equal(secrets.hasValue({ client_secret_hash: HASH }, 'client_secret'), true);
  assert.equal(secrets.hasValue({ client_secret: SAMPLE }, 'client_secret'), true);
  assert.equal(secrets.hasValue({ client_secret: '' }, 'client_secret'), false);
  assert.equal(secrets.hasValue({}, 'client_secret'), false);
  assert.equal(secrets.hasValue(null, 'client_secret'), false);
});

test('what gets stored is the hash; the plain field is removed', function() {
  const stored = secrets.forStorage({ access_token: SAMPLE, access_token_created_at: 5, requested_scope: 'a b' });
  assert.deepEqual(stored.set, { access_token_hash: HASH, access_token_created_at: 5, requested_scope: 'a b' });
  assert.deepEqual(stored.unset, { access_token: '' });
  assert.equal(JSON.stringify(stored).includes(SAMPLE), false, 'the value itself is nowhere in what is written');
});

test('a storage modifier merges the caller\'s $unset and never sets and unsets one field', function() {
  const modifier = secrets.storageModifier({ access_token: SAMPLE, refresh_token: SAMPLE + '2' }, { revoked_at: '', access_token_hash: '' });
  assert.deepEqual(modifier.$set, { access_token_hash: HASH, refresh_token_hash: secrets.hashValue(SAMPLE + '2') });
  assert.deepEqual(modifier.$unset, { revoked_at: '', access_token: '', refresh_token: '' });
  assert.deepEqual(secrets.storageModifier({}), {});
});

test('removal clears both shapes', function() {
  assert.deepEqual(secrets.removalFields(['access_token', 'authorization_code']), {
    access_token: '', access_token_hash: '', authorization_code: '', authorization_code_hash: ''
  });
});

test('an old-shape record converts; a converted one needs nothing', function() {
  const modifier = secrets.upgradeModifier({ _id: 'c1', client_id: 'abc', client_secret: SAMPLE, access_token: 'tok', refresh_token: '' });
  assert.deepEqual(modifier.$set, { client_secret_hash: HASH, access_token_hash: secrets.hashValue('tok') });
  assert.deepEqual(modifier.$unset, { client_secret: '', access_token: '' });
  assert.equal(secrets.upgradeModifier({ _id: 'c1', client_secret_hash: HASH }), null);
  assert.equal(secrets.upgradeModifier(null), null);
});

test('the names never sent to a browser cover both shapes', function() {
  const names = secrets.allSecretFieldNames();
  for (const field of secrets.PLAIN_FIELDS) {
    assert.ok(names.includes(field));
    assert.ok(names.includes(field + '_hash'));
  }
});

// A stand-in for the collection: equality selectors only, which is all the
// lookups use.
function fakeCollection(records) {
  const store = records.map(function(record) { return Object.assign({}, record); });
  function matchesSelector(record, selector) {
    return Object.keys(selector).every(function(key) { return record[key] === selector[key]; });
  }
  return {
    store: store,
    queries: [],
    findOneAsync: async function(selector) {
      this.queries.push(selector);
      return store.find(function(record) { return matchesSelector(record, selector); }) || null;
    },
    find: function() {
      return { fetchAsync: async function() {
        return store.filter(function(record) {
          return secrets.PLAIN_FIELDS.some(function(field) { return typeof record[field] === 'string' && record[field] !== ''; });
        });
      } };
    },
    updateAsync: async function(selector, modifier) {
      const record = store.find(function(candidate) { return matchesSelector(candidate, selector); });
      if (!record) { return 0; }
      Object.assign(record, modifier.$set || {});
      Object.keys(modifier.$unset || {}).forEach(function(key) { delete record[key]; });
      return 1;
    }
  };
}

test('a record in the hashed shape is found by its value', async function() {
  const collection = fakeCollection([{ _id: 'c1', access_token_hash: HASH }]);
  const found = await secrets.findRecordHolding(collection, 'access_token', SAMPLE);
  assert.equal(found._id, 'c1');
  assert.equal(collection.queries.length, 1, 'the old-shape query was not needed');
});

test('a record in the old shape is found, and converted as it is found', async function() {
  const collection = fakeCollection([{ _id: 'c1', access_token: SAMPLE, client_secret: 's3cret-value', client_id: 'abc' }]);
  const found = await secrets.findRecordHolding(collection, 'access_token', SAMPLE);
  assert.equal(found._id, 'c1');
  assert.equal(found.access_token, undefined);
  assert.equal(found.access_token_hash, HASH);
  assert.deepEqual(collection.store[0], {
    _id: 'c1', client_id: 'abc', access_token_hash: HASH, client_secret_hash: secrets.hashValue('s3cret-value')
  });
  // the next lookup finds it by hash
  collection.queries.length = 0;
  assert.equal((await secrets.findRecordHolding(collection, 'access_token', SAMPLE))._id, 'c1');
  assert.equal(collection.queries.length, 1);
});

test('an unknown value finds nothing; a malformed one is never queried', async function() {
  const collection = fakeCollection([{ _id: 'c1', access_token_hash: HASH }, { _id: 'c2' }]);
  assert.equal(await secrets.findRecordHolding(collection, 'access_token', 'someone-elses-token'), null);
  collection.queries.length = 0;
  for (const value of [undefined, null, '', { $ne: null }]) {
    assert.equal(await secrets.findRecordHolding(collection, 'access_token', value), null);
  }
  assert.equal(collection.queries.length, 0);
});

test('presenting a stored hash as the token finds nothing', async function() {
  const collection = fakeCollection([{ _id: 'c1', access_token_hash: HASH }]);
  assert.equal(await secrets.findRecordHolding(collection, 'access_token', HASH), null);
});

test('the sweep converts old-shape records once', async function() {
  const collection = fakeCollection([
    { _id: 'c1', access_token: SAMPLE },
    { _id: 'c2', client_secret_hash: HASH },
    { _id: 'c3', client_secret: 'abc', refresh_token: 'def' }
  ]);
  assert.equal(await secrets.convertOldShapeRecords(collection), 2);
  assert.equal(await secrets.convertOldShapeRecords(collection), 0);
  assert.equal(JSON.stringify(collection.store).includes(SAMPLE), false);
  assert.equal(collection.store[2].refresh_token_hash, secrets.hashValue('def'));
});

// Two requests read an old-shape record; the first rotates its tokens before
// the second's conversion is written. The stale conversion must not put the
// old values back (found by the refresh-token race test in CI, 2026-12-23).
test('a conversion computed from a stale read does not overwrite newer tokens', async function() {
  const collection = fakeCollection([{ _id: 'c1', access_token: 'old-access-token', refresh_token: 'old-refresh-token' }]);
  const staleRead = Object.assign({}, collection.store[0]);

  // the first request: found, converted, then rotated
  const first = await secrets.findRecordHolding(collection, 'refresh_token', 'old-refresh-token');
  assert.equal(first._id, 'c1');
  await collection.updateAsync({ _id: 'c1' }, secrets.storageModifier({ access_token: 'new-access-token', refresh_token: 'new-refresh-token' }));

  // the second request's conversion arrives late, computed from its earlier read
  const written = await collection.updateAsync(secrets.upgradeSelector(staleRead), secrets.upgradeModifier(staleRead));
  assert.equal(written, 0, 'the stale conversion writes nothing');
  assert.equal(collection.store[0].refresh_token_hash, secrets.hashValue('new-refresh-token'));
  assert.equal(collection.store[0].access_token_hash, secrets.hashValue('new-access-token'));
  assert.equal(await secrets.findRecordHolding(collection, 'refresh_token', 'old-refresh-token'), null, 'the used refresh token stays dead');
});

test('the conversion selector names the record and each old-shape value it holds', function() {
  assert.deepEqual(secrets.upgradeSelector({ _id: 'c1', client_secret: 'abc', refresh_token_hash: 'x', access_token: '' }), { _id: 'c1', client_secret: 'abc' });
  assert.deepEqual(secrets.upgradeSelector({ _id: 'c2', access_token_hash: 'x' }), { _id: 'c2' });
});

test('the sweep skips a record that changed after it was listed', async function() {
  const collection = fakeCollection([{ _id: 'c1', refresh_token: 'old-refresh-token' }]);
  const originalFind = collection.find;
  collection.find = function() {
    const cursor = originalFind.call(collection);
    return { fetchAsync: async function() {
      const listed = (await cursor.fetchAsync()).map(function(record) { return Object.assign({}, record); });
      // rotated by a request between the listing and the write
      delete collection.store[0].refresh_token;
      collection.store[0].refresh_token_hash = secrets.hashValue('new-refresh-token');
      return listed;
    } };
  };
  assert.equal(await secrets.convertOldShapeRecords(collection), 0);
  assert.equal(collection.store[0].refresh_token_hash, secrets.hashValue('new-refresh-token'));
});

