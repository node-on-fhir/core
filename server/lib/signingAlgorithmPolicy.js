// server/lib/signingAlgorithmPolicy.js
//
// Which algorithm a signing flow uses.
//
// Each flow keeps signing the way it does today (RSA with SHA-256, "RS256")
// unless an operator names an ML-DSA parameter set for it. That choice can be
// made in settings and, taking precedence, at run time, and it can be taken
// back at run time: naming RS256 again, or clearing the run-time value,
// returns the flow to its current algorithm with no deploy.
//
// An ML-DSA choice is honoured only when the server has an ML-DSA key for the
// flow's purpose of exactly that parameter set. Otherwise the flow keeps its
// current algorithm, and the result says why: signing never stops because of
// a setting.
//
// Pure and CommonJS (tests/unit/server/lib/signingAlgorithmPolicy.test.mjs).

const ML_DSA_ALGORITHMS = ['ML-DSA-44', 'ML-DSA-65', 'ML-DSA-87'];
const CLASSIC_DEFAULT = 'RS256';

// flow -> its current algorithm, and the purpose of the ML-DSA key it would use
const SIGNING_FLOWS = {
  auditEvent: { defaultAlgorithm: CLASSIC_DEFAULT, keyPurpose: 'auditEvent' },
  provenance: { defaultAlgorithm: CLASSIC_DEFAULT, keyPurpose: 'provenance' }
};

function flowOf(flow) {
  const definition = typeof flow === 'string' && Object.hasOwn(SIGNING_FLOWS, flow) ? SIGNING_FLOWS[flow] : null;
  if (!definition) {
    throw new Error('unknown signing flow: ' + String(flow));
  }
  return definition;
}

function isSet(value) {
  return value !== undefined && value !== null && value !== '';
}

// What an operator could choose for this flow right now.
function choosableAlgorithms(flow, mlDsaKey) {
  const definition = flowOf(flow);
  const choices = [definition.defaultAlgorithm];
  if (mlDsaKey && ML_DSA_ALGORITHMS.includes(mlDsaKey.algorithm)) {
    choices.push(mlDsaKey.algorithm);
  }
  return choices;
}

// Why `algorithm` cannot be used for `flow`, or null when it can.
function obstacle(definition, algorithm, mlDsaKey) {
  if (algorithm === definition.defaultAlgorithm) {
    return null;
  }
  if (typeof algorithm !== 'string' || !ML_DSA_ALGORITHMS.includes(algorithm)) {
    return String(algorithm) + ' is not a signing algorithm for this flow';
  }
  if (!mlDsaKey) {
    return 'no ML-DSA key is configured for ' + definition.keyPurpose + ' (settings.private.mlDsa.keys.' + definition.keyPurpose + ')';
  }
  if (mlDsaKey.algorithm !== algorithm) {
    return 'the ' + definition.keyPurpose + ' key is ' + mlDsaKey.algorithm + ', not ' + algorithm;
  }
  return null;
}

// input: {
//   flow       'auditEvent' | 'provenance'
//   runtime    { <flow>: algorithm }   the run-time choice (ServerConfiguration)
//   settings   { <flow>: algorithm }   settings.private.signing.algorithms
//   mlDsaKey   the loaded ML-DSA key for the flow's purpose, if any
// }
// Returns { flow, algorithm, source: 'runtime' | 'settings' | 'default', kid?, note? }.
function resolveSigningAlgorithm(input) {
  const flow = input && input.flow;
  const definition = flowOf(flow);
  const mlDsaKey = input.mlDsaKey || null;
  const candidates = [
    { source: 'runtime', value: input.runtime && input.runtime[flow] },
    { source: 'settings', value: input.settings && input.settings[flow] }
  ];
  for (const candidate of candidates) {
    if (!isSet(candidate.value)) {
      continue;
    }
    const problem = obstacle(definition, candidate.value, mlDsaKey);
    if (problem) {
      // The most specific choice was made and cannot be honoured: stay on the
      // current algorithm rather than fall through to a less specific choice.
      return { flow: flow, algorithm: definition.defaultAlgorithm, source: 'default', note: candidate.source + ' value ignored: ' + problem };
    }
    const resolved = { flow: flow, algorithm: candidate.value, source: candidate.source };
    if (candidate.value !== definition.defaultAlgorithm) {
      resolved.kid = mlDsaKey.kid;
    }
    return resolved;
  }
  return { flow: flow, algorithm: definition.defaultAlgorithm, source: 'default' };
}

// May an operator set `algorithm` for `flow` now? { ok: true } or { ok: false, reason }.
function checkSwitch(flow, algorithm, mlDsaKey) {
  let definition;
  try {
    definition = flowOf(flow);
  } catch (error) {
    return { ok: false, reason: error.message };
  }
  const problem = obstacle(definition, algorithm, mlDsaKey || null);
  return problem ? { ok: false, reason: problem } : { ok: true };
}

module.exports = { ML_DSA_ALGORITHMS, CLASSIC_DEFAULT, SIGNING_FLOWS, choosableAlgorithms, resolveSigningAlgorithm, checkSwitch };
