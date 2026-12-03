// server/lib/mlDsaKeyStore.js
//
// The server's ML-DSA signing keys, read once from Meteor.settings.private
// (see server/lib/mlDsaKeys.js for the settings shape and the rules). Callers
// ask for the key of one purpose; a purpose with no configured key has none.
// What is logged is the purpose, the algorithm and the kid, never the key.

import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';

import mlDsaKeys from './mlDsaKeys.js';

const log = (Meteor.Logger ? Meteor.Logger.for('MlDsaKeys') : console);

let loaded = null;

function load() {
  if (loaded) {
    return loaded;
  }
  loaded = mlDsaKeys.loadMlDsaKeys(get(Meteor, 'settings.private'));
  const description = mlDsaKeys.describeMlDsaKeys(loaded);
  if (description.loaded.length === 0 && description.problems.length === 0) {
    log.info('no ML-DSA signing keys are configured (settings.private.mlDsa.keys)');
  }
  description.loaded.forEach(function(key) {
    log.info('ML-DSA signing key loaded', key);
  });
  description.problems.forEach(function(problem) {
    log.warn('ML-DSA signing key not loaded', problem);
  });
  return loaded;
}

// { purpose, algorithm, kid, privateKey, publicJwk } or null.
export function getMlDsaSigningKey(purpose) {
  return load().keys[purpose] || null;
}

// The public JWKs of every loaded key (for the JWKS endpoint).
export function listMlDsaPublicJwks() {
  const keys = load().keys;
  return mlDsaKeys.ML_DSA_KEY_PURPOSES.filter(function(purpose) { return keys[purpose]; }).map(function(purpose) {
    return keys[purpose].publicJwk;
  });
}

// Loads the keys and writes the start-up log lines.
export function reportMlDsaKeys() {
  return mlDsaKeys.describeMlDsaKeys(load());
}
