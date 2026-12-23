// server/AccessPolicy.js
//
// Access-policy packs for the running server: where they come from, and the
// one place they are resolved (fable spec
// 2026-12-22-access-policy-packs-design).
//
//   core      the default pack, generated from server/lib/accessPolicyTable.js
//   package   an orchestration package calls
//               Meteor.AccessPolicy.registerPack({ name, package, zIndex, mode, locked, consents })
//             from its server entry, at module load
//   settings  settings.private.accessPolicy.packs: [{ name, mode, consents }]
//
// server/lib/accessPolicyPacks.js decides who wins. Nothing here needs an
// environment variable: the default pack is always in force.

import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';
import ServerMethods from '/imports/lib/ServerMethods.js';
import accessPolicyPacks from '/server/lib/accessPolicyPacks.js';
import accessPolicyTable from '/server/lib/accessPolicyTable.js';
import defaultConsents from '/server/lib/defaultAccessPolicyConsents.json';
import { SafeNoAuth } from '/server/SafeNoAuth';
import { userIsAdminOrSysadmin } from '/server/lib/requireSigningRole.js';

const log = (Meteor.Logger ? Meteor.Logger.for('AccessPolicy') : console);

const registeredPackagePacks = [];
let lastResolution = null;

function registerPack(pack) {
  const check = accessPolicyPacks.validatePack(pack, 'package');
  if (!check.ok) {
    log.error('An access-policy pack was refused at registration', { pack: get(pack, 'name'), package: get(pack, 'package'), problems: check.problems });
    return false;
  }
  registeredPackagePacks.push({
    name: pack.name, package: pack.package, zIndex: pack.zIndex, mode: pack.mode,
    locked: pack.locked === true, consents: pack.consents
  });
  log.info('Access-policy pack registered', { pack: pack.name, package: pack.package, zIndex: pack.zIndex, mode: pack.mode, locked: pack.locked === true, consents: pack.consents.length });
  return true;
}

// Test support only (server/rpc/accessPolicyTestFixtures.js): forget package
// packs whose name carries the given prefix.
export function forgetPackagePacks(prefix) {
  for (let index = registeredPackagePacks.length - 1; index >= 0; index--) {
    if (String(registeredPackagePacks[index].name).indexOf(prefix) === 0) {
      registeredPackagePacks.splice(index, 1);
    }
  }
}

// The default pack as it applies to this process: the generated consents
// plus the two grants that depend on how the server was started.
function corePack() {
  return {
    name: accessPolicyTable.DEFAULT_PACK_NAME,
    consents: defaultConsents.concat(accessPolicyTable.conditionalConsents({
      noAuth: SafeNoAuth.hasRequiredEnvironmentVars() === true,
      devAutoLogin: process.env.DEV_AUTO_LOGIN === 'true'
    }))
  };
}

export function resolveAccessPolicy() {
  const settingsPacks = get(Meteor, 'settings.private.accessPolicy.packs', []);
  lastResolution = accessPolicyPacks.resolvePacks({
    core: corePack(),
    packagePacks: registeredPackagePacks,
    settingsPacks: Array.isArray(settingsPacks) ? settingsPacks : []
  });
  return lastResolution;
}

// One structured line saying what is in force, and a warning for each
// departure from core alone.
export function logAccessPolicy(resolution) {
  log.info('Access policy in force', resolution.summary);
  resolution.warnings.forEach(function(text) {
    log.warn(text);
  });
  if (process.env.INITIALIZE_CONSENT_ENGINE) {
    log.warn('INITIALIZE_CONSENT_ENGINE is set but no longer does anything: the access policy is loaded on every start');
  }
}

Meteor.AccessPolicy = { registerPack: registerPack };

ServerMethods.define('accessPolicy.summary', {
  description: 'Which access-policy packs are in force, and any warnings from resolving them (administrators only)'
}, async function(params, context) {
  if (!(await userIsAdminOrSysadmin(context.userId))) {
    throw new Meteor.Error('not-authorized', 'Only an administrator may read the access policy summary');
  }
  const resolution = lastResolution || resolveAccessPolicy();
  return { summary: resolution.summary, warnings: resolution.warnings };
});
