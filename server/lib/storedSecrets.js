// server/lib/storedSecrets.js
//
// How OAuth access tokens, refresh tokens, authorization codes and client
// secrets are kept on an OAuthClients record (security sweep 2026-12-22, H-1).
//
// They used to be stored as issued and looked up by equality, so anyone who
// could read the database (a backup, an injection, an insider) held live
// credentials. Only a SHA-256 hash is stored now, in "<field>_hash"; the value
// itself exists only in the response that issues it. The values are long
// random strings, so a plain fast hash is the right tool: there is nothing to
// guess.
//
// Rolling upgrade (.claude/rules/meteor/rolling-data-upgrades.md): records
// written before this change still hold the value in "<field>". Every reader
// here accepts both shapes, every writer writes only the hash, a lookup that
// matches the old shape converts that record, and a sweep at startup converts
// the rest. When a boot reports no old-shape records, the old-shape reader can
// be removed.
//
// CommonJS; only node's crypto. Used by Meteor and by node --test.

const crypto = require('crypto');

// plain field -> the field that holds its hash
const HASH_FIELDS = {
  access_token: 'access_token_hash',
  refresh_token: 'refresh_token_hash',
  authorization_code: 'authorization_code_hash',
  client_secret: 'client_secret_hash'
};
const PLAIN_FIELDS = Object.keys(HASH_FIELDS);

function isUsableValue(value) {
  return typeof value === 'string' && value.length > 0;
}

function hashValue(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');
}

function hashFieldFor(field) {
  if (!Object.prototype.hasOwnProperty.call(HASH_FIELDS, field)) {
    throw new Error('storedSecrets: not a stored-secret field: ' + String(field));
  }
  return HASH_FIELDS[field];
}

function constantTimeEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') {
    return false;
  }
  const leftDigest = crypto.createHash('sha256').update(left, 'utf8').digest();
  const rightDigest = crypto.createHash('sha256').update(right, 'utf8').digest();
  return crypto.timingSafeEqual(leftDigest, rightDigest);
}

// The selectors to try, in order, to find the record holding this value: the
// hashed shape first, then the old plain shape. Empty for anything that is
// not a non-empty string, so a missing or malformed value never becomes a
// query that matches records with no value.
function lookupSelectors(field, value) {
  const hashField = hashFieldFor(field);
  if (!isUsableValue(value)) {
    return [];
  }
  const hashed = {};
  hashed[hashField] = hashValue(value);
  const plain = {};
  plain[field] = value;
  return [{ shape: 'hashed', selector: hashed }, { shape: 'plain', selector: plain }];
}

// The selector for "this record still holds this value", whichever shape the
// record is in. Used for the write that redeems an authorization code once.
function holdsValueSelector(field, value) {
  const hashField = hashFieldFor(field);
  if (!isUsableValue(value)) {
    return { _id: { $in: [] } };
  }
  const hashed = {};
  hashed[hashField] = hashValue(value);
  const plain = {};
  plain[field] = value;
  return { $or: [hashed, plain] };
}

// The selector for "this record holds some value in this field".
function hasValueSelector(field) {
  const hashField = hashFieldFor(field);
  const hashed = {};
  hashed[hashField] = { $exists: true, $ne: null };
  const plain = {};
  plain[field] = { $exists: true, $ne: null };
  return { $or: [hashed, plain] };
}

// Does the record hold a value in this field, in either shape?
function hasValue(record, field) {
  const hashField = hashFieldFor(field);
  return Boolean(record) && (isUsableValue(record[hashField]) || isUsableValue(record[field]));
}

// Does the presented value match what the record holds? Constant time.
// { match, shape } where shape says which form matched.
function matches(record, field, presented) {
  const hashField = hashFieldFor(field);
  if (!record || !isUsableValue(presented)) {
    return { match: false, shape: null };
  }
  if (isUsableValue(record[hashField])) {
    return constantTimeEqual(record[hashField], hashValue(presented))
      ? { match: true, shape: 'hashed' }
      : { match: false, shape: null };
  }
  if (isUsableValue(record[field])) {
    return constantTimeEqual(record[field], presented)
      ? { match: true, shape: 'plain' }
      : { match: false, shape: null };
  }
  return { match: false, shape: null };
}

// Turn the fields of a $set (or a whole document about to be written) into
// what should be stored: each secret value is replaced by its hash, and the
// plain field is listed for removal. Other fields pass through untouched.
// Returns { set, unset }; unset is {} when nothing needs removing.
function forStorage(fields) {
  const set = {};
  const unset = {};
  Object.keys(fields || {}).forEach(function(key) {
    if (Object.prototype.hasOwnProperty.call(HASH_FIELDS, key)) {
      if (isUsableValue(fields[key])) {
        set[HASH_FIELDS[key]] = hashValue(fields[key]);
      }
      unset[key] = '';
      return;
    }
    set[key] = fields[key];
  });
  return { set: set, unset: unset };
}

// A Mongo modifier that stores these fields, merged with any $unset the
// caller already has. A field cannot be both set and unset.
function storageModifier(fields, extraUnset) {
  const stored = forStorage(fields);
  const unset = Object.assign({}, extraUnset || {}, stored.unset);
  Object.keys(stored.set).forEach(function(key) { delete unset[key]; });
  const modifier = {};
  if (Object.keys(stored.set).length > 0) {
    modifier.$set = stored.set;
  }
  if (Object.keys(unset).length > 0) {
    modifier.$unset = unset;
  }
  return modifier;
}

// The $unset that removes a secret in both shapes (revocation, redemption).
function removalFields(fields) {
  const unset = {};
  (Array.isArray(fields) ? fields : []).forEach(function(field) {
    unset[field] = '';
    unset[hashFieldFor(field)] = '';
  });
  return unset;
}

// The modifier that converts an old-shape record to the hashed shape, or null
// when the record has nothing in the old shape.
function upgradeModifier(record) {
  const present = {};
  PLAIN_FIELDS.forEach(function(field) {
    if (record && isUsableValue(record[field])) {
      present[field] = record[field];
    }
  });
  if (Object.keys(present).length === 0) {
    return null;
  }
  return storageModifier(present);
}

// The selector a conversion must match: the record, still holding exactly the
// old-shape values the modifier was computed from. A conversion works from a
// record read a moment earlier. Without this, a request that rotated the
// tokens in between would have its new tokens overwritten by the hashes of the
// old ones, bringing a used refresh token back to life.
function upgradeSelector(record) {
  const selector = { _id: record._id };
  PLAIN_FIELDS.forEach(function(field) {
    if (isUsableValue(record[field])) {
      selector[field] = record[field];
    }
  });
  return selector;
}

// The selector for records that still hold any secret in the old shape.
function oldShapeSelector() {
  return { $or: PLAIN_FIELDS.map(function(field) {
    const clause = {};
    clause[field] = { $type: 'string', $ne: '' };
    return clause;
  }) };
}

// Every field that must never reach a browser or a log: both shapes.
function allSecretFieldNames() {
  return PLAIN_FIELDS.concat(PLAIN_FIELDS.map(function(field) { return HASH_FIELDS[field]; }));
}

// The record as it is once converted, without another read.
function asConverted(record) {
  const converted = Object.assign({}, record);
  PLAIN_FIELDS.forEach(function(field) {
    if (isUsableValue(converted[field])) {
      converted[HASH_FIELDS[field]] = hashValue(converted[field]);
    }
    delete converted[field];
  });
  return converted;
}

// Find the record that holds this value, in either shape. A record found in
// the old shape is converted on the spot, and returned as converted.
//   collection — anything with findOneAsync(selector) and
//                updateAsync(selector, modifier) (the OAuthClients collection)
// Returns the record or null. Never queries for a missing or malformed value.
async function findRecordHolding(collection, field, value) {
  for (const attempt of lookupSelectors(field, value)) {
    const record = await collection.findOneAsync(attempt.selector);
    if (!record) {
      continue;
    }
    const modifier = upgradeModifier(record);
    if (modifier) {
      // Only while the record is unchanged since it was read (upgradeSelector).
      // If another request changed it first, nothing is written; the caller
      // still gets the record as it was read, and any write it makes is
      // conditional on the value it presented.
      await collection.updateAsync(upgradeSelector(record), modifier);
      return asConverted(record);
    }
    return record;
  }
  return null;
}

// Convert every record still in the old shape. Returns how many were
// converted. Safe to run on every start: a converted record no longer
// matches.
//   collection — find(selector).fetchAsync() and updateAsync(selector, modifier)
async function convertOldShapeRecords(collection) {
  const records = await collection.find(oldShapeSelector()).fetchAsync();
  let converted = 0;
  for (const record of records) {
    const modifier = upgradeModifier(record);
    if (modifier) {
      converted += await collection.updateAsync(upgradeSelector(record), modifier);
    }
  }
  return converted;
}

module.exports = {
  asConverted, findRecordHolding, convertOldShapeRecords,
  HASH_FIELDS, PLAIN_FIELDS,
  hashValue, hashFieldFor, lookupSelectors, holdsValueSelector, hasValueSelector, hasValue, matches,
  forStorage, storageModifier, removalFields, upgradeModifier, upgradeSelector, oldShapeSelector, allSecretFieldNames
};
