// server/lib/mlDsaKeys.js
//
// ML-DSA signing keys from settings. They live beside settings.private.x509,
// one key per purpose, never in the database and never in a tracked file:
//
//   "private": {
//     "x509": { ... },
//     "mlDsa": {
//       "keys": {
//         "oauth":      { "algorithm": "ML-DSA-87", "privateKey": "-----BEGIN PRIVATE KEY-----\n..." },
//         "auditEvent": { "algorithm": "ML-DSA-87", "privateKey": "..." },
//         "provenance": { "algorithm": "ML-DSA-87", "privateKey": "..." },
//         "clientAssertion": { "algorithm": "ML-DSA-87", "privateKey": "..." }
//       }
//     }
//   }
//
// `privateKey` is a PKCS#8 PEM; `privateJwk` (an AKP JWK with `priv`) is
// accepted instead. `algorithm` is optional; when present it must match the
// key. A purpose that is left out simply has no ML-DSA key. The same key
// under two purposes is refused for both: a signature made for one purpose
// must never verify as another's.
//
// Nothing returned for logging contains key material.
//
// Pure and CommonJS (tests/unit/server/lib/mlDsaKeys.test.mjs).

const tokenSigner = require('./TokenSigner.js');

const ML_DSA_KEY_PURPOSES = ['oauth', 'auditEvent', 'provenance', 'clientAssertion'];

function loadOne(purpose, entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return { problem: 'the entry is not an object' };
  }
  const source = entry.privateKey !== undefined ? entry.privateKey : entry.privateJwk;
  if (source === undefined || source === null || source === '') {
    return { problem: 'no privateKey (PKCS#8 PEM) or privateJwk is set' };
  }
  let privateKey;
  try {
    privateKey = tokenSigner.importMlDsaKey(source, 'private');
  } catch (keyError) {
    return { problem: 'the key is not a readable ML-DSA private key' };
  }
  const algorithm = tokenSigner.mlDsaAlgorithmOf(privateKey);
  if (entry.algorithm !== undefined && entry.algorithm !== algorithm) {
    return { problem: 'algorithm is set to ' + String(entry.algorithm) + ' but the key is ' + algorithm };
  }
  const publicJwk = tokenSigner.exportPublicJwk(privateKey);
  return { key: { purpose: purpose, algorithm: algorithm, kid: publicJwk.kid, privateKey: privateKey, publicJwk: publicJwk } };
}

// settingsPrivate is Meteor.settings.private (or a look-alike in tests).
// Returns { keys: { <purpose>: { purpose, algorithm, kid, privateKey, publicJwk } }, problems: [{ purpose, reason }] }.
function loadMlDsaKeys(settingsPrivate) {
  const result = { keys: {}, problems: [] };
  const configured = settingsPrivate && settingsPrivate.mlDsa && settingsPrivate.mlDsa.keys;
  if (configured === undefined || configured === null) {
    return result;
  }
  if (typeof configured !== 'object' || Array.isArray(configured)) {
    result.problems.push({ purpose: '(all)', reason: 'settings.private.mlDsa.keys is not an object' });
    return result;
  }

  Object.keys(configured).forEach(function(purpose) {
    if (!ML_DSA_KEY_PURPOSES.includes(purpose)) {
      result.problems.push({ purpose: purpose, reason: 'unknown purpose; use one of ' + ML_DSA_KEY_PURPOSES.join(', ') });
      return;
    }
    const loaded = loadOne(purpose, configured[purpose]);
    if (loaded.problem) {
      result.problems.push({ purpose: purpose, reason: loaded.problem });
    } else {
      result.keys[purpose] = loaded.key;
    }
  });

  // One key per purpose: a key that appears under more than one is dropped
  // from all of them.
  const purposesByKid = {};
  Object.keys(result.keys).forEach(function(purpose) {
    const kid = result.keys[purpose].kid;
    purposesByKid[kid] = (purposesByKid[kid] || []).concat(purpose);
  });
  Object.keys(purposesByKid).forEach(function(kid) {
    const sharedBy = purposesByKid[kid];
    if (sharedBy.length > 1) {
      sharedBy.forEach(function(purpose) {
        delete result.keys[purpose];
        result.problems.push({ purpose: purpose, reason: 'the same key is configured for ' + sharedBy.join(' and ') + '; one key per purpose' });
      });
    }
  });

  return result;
}

// What may be logged about the loaded keys: purpose, algorithm, kid.
function describeMlDsaKeys(loaded) {
  const keys = (loaded && loaded.keys) || {};
  return {
    loaded: ML_DSA_KEY_PURPOSES.filter(function(purpose) { return keys[purpose]; }).map(function(purpose) {
      return { purpose: purpose, algorithm: keys[purpose].algorithm, kid: keys[purpose].kid };
    }),
    problems: ((loaded && loaded.problems) || []).map(function(problem) {
      return { purpose: problem.purpose, reason: problem.reason };
    })
  };
}

// New ML-DSA keys default to the largest parameter set.
const DEFAULT_NEW_KEY_ALGORITHM = 'ML-DSA-87';

// Generate a fresh key for each purpose and return them as the settings
// snippet an operator pastes beside `private.x509`. The keys exist only in
// the returned value: nothing here stores or logs them.
//   options.algorithm — ML-DSA-44 | ML-DSA-65 | ML-DSA-87 (default ML-DSA-87)
//   options.purposes  — a subset of ML_DSA_KEY_PURPOSES (default: all)
// Returns { snippet: { mlDsa: { keys: {...} } }, keys: [{ purpose, algorithm, kid }] }.
function generateMlDsaSettingsSnippet(options) {
  const algorithm = (options && options.algorithm) || DEFAULT_NEW_KEY_ALGORITHM;
  if (!tokenSigner.ML_DSA_ALGORITHMS.includes(algorithm)) {
    throw new Error('algorithm must be one of ' + tokenSigner.ML_DSA_ALGORITHMS.join(', '));
  }
  const requested = options && options.purposes !== undefined ? options.purposes : ML_DSA_KEY_PURPOSES;
  if (!Array.isArray(requested) || requested.length === 0 || requested.some(function(purpose) { return !ML_DSA_KEY_PURPOSES.includes(purpose); })) {
    throw new Error('purposes must be a non-empty list drawn from ' + ML_DSA_KEY_PURPOSES.join(', '));
  }
  const purposes = ML_DSA_KEY_PURPOSES.filter(function(purpose) { return requested.includes(purpose); });

  const crypto = require('crypto');
  const snippet = { mlDsa: { keys: {} } };
  const keys = [];
  purposes.forEach(function(purpose) {
    const pair = crypto.generateKeyPairSync(algorithm.toLowerCase());
    snippet.mlDsa.keys[purpose] = {
      algorithm: algorithm,
      privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'pem' })
    };
    keys.push({ purpose: purpose, algorithm: algorithm, kid: tokenSigner.akpThumbprint(pair.publicKey) });
  });
  return { snippet: snippet, keys: keys };
}

module.exports = { ML_DSA_KEY_PURPOSES, DEFAULT_NEW_KEY_ALGORITHM, loadMlDsaKeys, describeMlDsaKeys, generateMlDsaSettingsSnippet };
