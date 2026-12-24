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
//
// A pack that fails validation is still stored, so the resolver drops it,
// counts it (summary.malformedPackagePacks) and ignores settings packs: it
// could have locked policy. A pack registered after the announced startup
// pass is warned and triggers an announced rebuild
// (setLateRegistrationHandler, set by server/lib/FhirAuth.js).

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
let startupAnnounced = false;
let lateRegistrationHandler = null;

// server/lib/FhirAuth.js sets this to an announced rebuild of the access list.
export function setLateRegistrationHandler(handler) {
  lateRegistrationHandler = typeof handler === 'function' ? handler : null;
}

function afterRegistration(pack) {
  if (!startupAnnounced) {
    return;
  }
  log.warn('An access-policy pack was registered after startup; rebuilding the access list', { pack: get(pack, 'name'), package: get(pack, 'package') });
  if (lateRegistrationHandler) {
    lateRegistrationHandler();
  } else {
    log.error('No handler is set to rebuild the access list after a late pack registration', { pack: get(pack, 'name'), package: get(pack, 'package') });
  }
}

function registerPack(pack) {
  const check = accessPolicyPacks.validatePack(pack, 'package');
  if (!check.ok) {
    log.error('An access-policy pack failed validation at registration; settings packs will be ignored', { pack: get(pack, 'name'), package: get(pack, 'package'), problems: check.problems });
    // Stored as given: the resolver drops it, counts it and ignores settings packs.
    registeredPackagePacks.push(pack && typeof pack === 'object' && !Array.isArray(pack) ? Object.assign({}, pack) : pack);
    afterRegistration(pack);
    return false;
  }
  registeredPackagePacks.push({
    name: pack.name, package: pack.package, zIndex: pack.zIndex, mode: pack.mode,
    locked: pack.locked === true, consents: pack.consents
  });
  log.info('Access-policy pack registered', { pack: pack.name, package: pack.package, zIndex: pack.zIndex, mode: pack.mode, locked: pack.locked === true, consents: pack.consents.length });
  afterRegistration(pack);
  return true;
}

// Test support only (server/rpc/accessPolicyTestFixtures.js): forget package
// packs whose name carries the given prefix. Does nothing outside dev/test.
export function forgetPackagePacks(prefix) {
  if (!(Meteor.isDevelopment || process.env.TEST_RUN)) {
    log.warn('forgetPackagePacks is test support only and did nothing');
    return;
  }
  for (let index = registeredPackagePacks.length - 1; index >= 0; index--) {
    if (String(get(registeredPackagePacks[index], 'name', '')).indexOf(prefix) === 0) {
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

// options.coreOnly resolves the core pack alone: the module-load pass, before
// every package has registered, must not put in force a settings pack that a
// locked package would later make ignored.
export function resolveAccessPolicy(options) {
  if (get(options, 'coreOnly') === true) {
    lastResolution = accessPolicyPacks.resolvePacks({ core: corePack(), packagePacks: [], settingsPacks: [] });
    return lastResolution;
  }
  const settingsPacks = get(Meteor, 'settings.private.accessPolicy.packs', []);
  const notAList = !Array.isArray(settingsPacks);
  lastResolution = accessPolicyPacks.resolvePacks({
    core: corePack(),
    packagePacks: registeredPackagePacks,
    settingsPacks: notAList ? [] : settingsPacks
  });
  if (notAList) {
    const text = 'settings.private.accessPolicy.packs is not a list, so no settings pack was read';
    log.warn(text, { type: settingsPacks === null ? 'null' : typeof settingsPacks });
    lastResolution.warnings.unshift(text);
  }
  return lastResolution;
}

// Roles core grants; only a replace pack may legitimately leave one empty.
const CORE_ROLES = ['patient', 'healthcare practitioner', 'healthcare provider', 'SYSTEM', 'citizen'];

// One structured line saying what is in force, a warning for each departure
// from core alone, and an error for anything that leaves roles without access.
export function logAccessPolicy(resolution) {
  const summary = resolution.summary;
  log.info('Access policy in force', summary);
  resolution.warnings.forEach(function(text) {
    log.warn(text);
  });
  (summary.errors || []).forEach(function(text) {
    log.error(text);
  });
  if (summary.grants === 0) {
    log.error('No access-policy grants are in force: every FHIR request will be refused', { packs: summary.packs });
  }
  if (summary.replacedBy === null) {
    const missing = CORE_ROLES.filter(function(role) { return !summary.roles.includes(role); });
    if (missing.length > 0) {
      log.error('Core roles hold no access-policy grant, and no replace pack removed them', { roles: missing });
    }
  }
  startupAnnounced = true;
  if (process.env.INITIALIZE_CONSENT_ENGINE) {
    log.warn('INITIALIZE_CONSENT_ENGINE is set but no longer does anything: the access policy is loaded on every start');
  }
}

Meteor.AccessPolicy = { registerPack: registerPack };

ServerMethods.define('accessPolicy.summary', {
  allow: 'admin',
  description: 'Which access-policy packs are in force, and any warnings from resolving them (administrators only)'
}, async function(params, context) {
  if (!(await userIsAdminOrSysadmin(context.userId))) {
    throw new Meteor.Error('not-authorized', 'Only an administrator may read the access policy summary');
  }
  const resolution = lastResolution || resolveAccessPolicy();
  return { summary: resolution.summary, warnings: resolution.warnings };
});
