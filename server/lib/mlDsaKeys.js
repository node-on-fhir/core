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
//         "provenance": { "algorithm": "ML-DSA-87", "privateKey": "..." }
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

const ML_DSA_KEY_PURPOSES = ['oauth', 'auditEvent', 'provenance'];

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

module.exports = { ML_DSA_KEY_PURPOSES, loadMlDsaKeys, describeMlDsaKeys };
