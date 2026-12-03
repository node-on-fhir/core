// server/lib/pqcSmokeCheck.js
//
// Can this runtime do post-quantum cryptography? One round of ML-DSA
// (FIPS 204) sign / verify for each parameter set, and one ML-KEM-768
// (FIPS 203) encapsulate / decapsulate, using node:crypto. Both arrived in
// Node 24.7 on OpenSSL 3.5; a host still on an older Node fails this check.
//
// The keys are generated for the check and discarded; the result holds sizes
// and outcomes only, never key material. Nothing here throws.
//
// CommonJS: loaded by the Meteor server bundle and by `node --test`
// (tests/unit/server/lib/pqcSmokeCheck.test.mjs).

const nodeCrypto = require('crypto');

const ML_DSA_PARAMETER_SETS = ['ml-dsa-44', 'ml-dsa-65', 'ml-dsa-87'];
const ML_KEM_PARAMETER_SET = 'ml-kem-768';

function messageOf(error) {
  return error && error.message ? String(error.message) : String(error);
}

function checkMlDsa(crypto, parameterSet) {
  try {
    const keys = crypto.generateKeyPairSync(parameterSet);
    const message = Buffer.from('post-quantum smoke check: ' + parameterSet);
    const signature = crypto.sign(null, message, keys.privateKey);
    if (crypto.verify(null, message, keys.publicKey, signature) !== true) {
      return { ok: false, error: 'a fresh signature did not verify' };
    }
    const altered = Buffer.from('post-quantum smoke check: altered');
    if (crypto.verify(null, altered, keys.publicKey, signature) !== false) {
      return { ok: false, error: 'a signature verified against an altered message' };
    }
    return { ok: true, signatureBytes: signature.length };
  } catch (error) {
    return { ok: false, error: messageOf(error) };
  }
}

function checkMlKem(crypto, parameterSet) {
  try {
    const keys = crypto.generateKeyPairSync(parameterSet);
    const sent = crypto.encapsulate(keys.publicKey);
    const received = crypto.decapsulate(keys.privateKey, sent.ciphertext);
    const sentSecret = Buffer.from(sent.sharedKey);
    const receivedSecret = Buffer.from(received);
    if (sentSecret.length === 0 || sentSecret.length !== receivedSecret.length || !nodeCrypto.timingSafeEqual(sentSecret, receivedSecret)) {
      return { ok: false, error: 'the two shared secrets differ' };
    }
    return { ok: true, ciphertextBytes: Buffer.from(sent.ciphertext).length, sharedSecretBytes: sentSecret.length };
  } catch (error) {
    return { ok: false, error: messageOf(error) };
  }
}

// options.crypto — the crypto implementation to exercise (tests pass a stub).
function runPqcSmokeCheck(options) {
  const crypto = (options && options.crypto) || nodeCrypto;
  const mlDsa = {};
  ML_DSA_PARAMETER_SETS.forEach(function(parameterSet) {
    mlDsa[parameterSet] = checkMlDsa(crypto, parameterSet);
  });
  const mlKem = Object.assign({ parameterSet: ML_KEM_PARAMETER_SET }, checkMlKem(crypto, ML_KEM_PARAMETER_SET));
  const ok = mlKem.ok === true && ML_DSA_PARAMETER_SETS.every(function(parameterSet) { return mlDsa[parameterSet].ok === true; });
  return {
    ok: ok,
    node: process.version,
    openssl: process.versions.openssl,
    mlDsa: mlDsa,
    mlKem: mlKem
  };
}

// One line for a log.
function describePqcSmokeResult(result) {
  const runtime = 'Node ' + result.node + ', OpenSSL ' + result.openssl;
  if (result.ok) {
    return 'post-quantum smoke check passed (' + runtime + '): ' + ML_DSA_PARAMETER_SETS.join(', ') + ', ' + ML_KEM_PARAMETER_SET;
  }
  const failures = [];
  ML_DSA_PARAMETER_SETS.forEach(function(parameterSet) {
    if (!result.mlDsa[parameterSet].ok) {
      failures.push(parameterSet + ': ' + result.mlDsa[parameterSet].error);
    }
  });
  if (!result.mlKem.ok) {
    failures.push(result.mlKem.parameterSet + ': ' + result.mlKem.error);
  }
  return ('post-quantum smoke check FAILED (' + runtime + '): ' + failures.join('; ')).replace(/\s+/g, ' ');
}

// Run the check and report it through a logger: one info line when it passes,
// one warning naming what failed when it does not. Meant for server start-up,
// so that a host still on an older Node (or an OpenSSL without these
// algorithms) says so in its log. Never throws; returns the result.
//   log     — an object with info(message, data) and warn(message, data)
//   options — as for runPqcSmokeCheck
function reportPqcSmokeCheck(log, options) {
  let result;
  try {
    result = runPqcSmokeCheck(options);
  } catch (error) {
    result = { ok: false, node: process.version, openssl: process.versions.openssl, mlDsa: {}, mlKem: { parameterSet: ML_KEM_PARAMETER_SET, ok: false, error: messageOf(error) } };
    ML_DSA_PARAMETER_SETS.forEach(function(parameterSet) { result.mlDsa[parameterSet] = { ok: false, error: messageOf(error) }; });
  }
  try {
    const data = { node: result.node, openssl: result.openssl };
    if (result.ok) {
      log.info(describePqcSmokeResult(result), data);
    } else {
      data.failed = ML_DSA_PARAMETER_SETS.filter(function(parameterSet) { return !result.mlDsa[parameterSet].ok; });
      if (!result.mlKem.ok) {
        data.failed.push(result.mlKem.parameterSet);
      }
      log.warn(describePqcSmokeResult(result), data);
    }
  } catch (logError) {
    // a start-up report must never stop the server
  }
  return result;
}

module.exports = { ML_DSA_PARAMETER_SETS, ML_KEM_PARAMETER_SET, runPqcSmokeCheck, describePqcSmokeResult, reportPqcSmokeCheck };
