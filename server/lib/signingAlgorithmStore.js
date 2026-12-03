// server/lib/signingAlgorithmStore.js
//
// The algorithm each signing flow uses right now (server/lib/
// signingAlgorithmPolicy.js decides; this module supplies the inputs).
//
//   run-time choice   one ServerConfiguration document,
//                     { configType: 'signingAlgorithms', data: { <flow>: algorithm } }
//   settings choice   settings.private.signing.algorithms.<flow>
//   keys              the ML-DSA keys loaded from settings.private.mlDsa.keys
//
// Signers call currentSigningAlgorithm(flow) synchronously (some of them are
// synchronous code), so the run-time document is held in memory and refreshed:
// at start-up, whenever this server changes it, and every REFRESH_MS, which is
// how other server instances pick a change up. A switch therefore takes
// effect at once on the instance that made it and within REFRESH_MS elsewhere,
// with no deploy and no restart.

import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';

import { ServerConfiguration } from '/imports/lib/schemas/SimpleSchemas/ServerConfiguration';
import signingAlgorithmPolicy from './signingAlgorithmPolicy.js';
import { getMlDsaSigningKey } from './mlDsaKeyStore.js';

const log = (Meteor.Logger ? Meteor.Logger.for('SigningAlgorithms') : console);

const CONFIG_TYPE = 'signingAlgorithms';
const REFRESH_MS = 15000;

let runtimeChoices = {};
let lastReported = {};

function keyFor(flow) {
  return getMlDsaSigningKey(signingAlgorithmPolicy.SIGNING_FLOWS[flow].keyPurpose);
}

function resolve(flow) {
  return signingAlgorithmPolicy.resolveSigningAlgorithm({
    flow: flow,
    runtime: runtimeChoices,
    settings: get(Meteor, 'settings.private.signing.algorithms', {}),
    mlDsaKey: keyFor(flow)
  });
}

// Log a flow's algorithm when it changes (and once at start-up).
function reportChanges() {
  Object.keys(signingAlgorithmPolicy.SIGNING_FLOWS).forEach(function(flow) {
    const resolved = resolve(flow);
    const summary = resolved.algorithm + '|' + resolved.source + '|' + (resolved.note || '');
    if (lastReported[flow] !== summary) {
      lastReported[flow] = summary;
      if (resolved.note) {
        log.warn('signing algorithm for ' + flow, resolved);
      } else {
        log.info('signing algorithm for ' + flow, resolved);
      }
    }
  });
}

// { flow, algorithm, source, kid?, note? } for the flow, synchronously.
export function currentSigningAlgorithm(flow) {
  return resolve(flow);
}

// Every flow, with what could be chosen for it now.
export function describeSigningAlgorithms() {
  return Object.keys(signingAlgorithmPolicy.SIGNING_FLOWS).map(function(flow) {
    return Object.assign(resolve(flow), {
      defaultAlgorithm: signingAlgorithmPolicy.SIGNING_FLOWS[flow].defaultAlgorithm,
      choosable: signingAlgorithmPolicy.choosableAlgorithms(flow, keyFor(flow))
    });
  });
}

export async function refreshSigningAlgorithms() {
  try {
    const stored = await ServerConfiguration.findOneAsync({ configType: CONFIG_TYPE });
    const data = get(stored, 'data', {});
    runtimeChoices = data && typeof data === 'object' ? data : {};
  } catch (readError) {
    // Keep the last known choices; never stop signing because of a read error.
    log.warn('could not read the run-time signing algorithms; keeping the last known values', { message: readError.message });
  }
  reportChanges();
}

// Set (or, with algorithm null, clear) the run-time choice for one flow.
// Throws Meteor.Error('invalid-algorithm') when the choice could not take
// effect on this server.
export async function setSigningAlgorithm(flow, algorithm, userId) {
  if (algorithm !== null) {
    const check = signingAlgorithmPolicy.checkSwitch(flow, algorithm, keyFor(flow));
    if (!check.ok) {
      throw new Meteor.Error('invalid-algorithm', check.reason);
    }
  } else if (!Object.hasOwn(signingAlgorithmPolicy.SIGNING_FLOWS, flow)) {
    throw new Meteor.Error('invalid-algorithm', 'unknown signing flow: ' + String(flow));
  }

  const existing = await ServerConfiguration.findOneAsync({ configType: CONFIG_TYPE });
  const data = Object.assign({}, get(existing, 'data', {}));
  if (algorithm === null) {
    delete data[flow];
  } else {
    data[flow] = algorithm;
  }
  if (existing) {
    await ServerConfiguration.updateAsync({ _id: existing._id }, { $set: { data: data, updatedAt: new Date(), updatedBy: userId || null } });
  } else {
    await ServerConfiguration.insertAsync({ configType: CONFIG_TYPE, data: data, createdAt: new Date(), updatedAt: new Date(), updatedBy: userId || null });
  }
  log.info('run-time signing algorithm changed', { flow: flow, algorithm: algorithm === null ? '(cleared)' : algorithm, userId: userId || null });
  await refreshSigningAlgorithms();
  return resolve(flow);
}

Meteor.startup(async function() {
  await refreshSigningAlgorithms();
  Meteor.setInterval(function() {
    refreshSigningAlgorithms();
  }, REFRESH_MS);
});
