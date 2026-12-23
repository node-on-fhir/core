// server/lib/accessPolicyPacks.js
//
// Resolves access-policy packs into the grants the access list is built
// from. A pack is a named set of FHIR Consent records
// (server/lib/consentGrants.js reads each one).
//
// Three sources, applied in this order:
//   1. core           the default pack; always present
//   2. a package      at most one orchestration package owns policy: with
//                     several, the highest zIndex wins and the others are
//                     ignored. It extends core or replaces it.
//   3. settings       settings.private.accessPolicy.packs, in the order
//                     listed, on top of whatever is in force. This is the
//                     experimenting surface. A package pack registered with
//                     locked: true makes settings packs ignored.
//
// Every departure from "core alone" is a warning for the boot log, and any
// pack after core that raises a role's confidentiality ceiling on a directory
// resource (or grants one where the role had none) is listed in
// summary.widened: those labels keep sensitive locations out of sight.
//
// CommonJS, no dependencies beyond consentGrants: used by Meteor and node --test.

const { consentToGrant, LABEL_CODES } = require('./consentGrants.js');

const DIRECTORY_RESOURCES = ['Location', 'Organization', 'HealthcareService', 'Practitioner', 'PractitionerRole', 'Endpoint'];
const MODES = ['extend', 'replace'];

function validatePack(pack, source) {
  const problems = [];
  if (!pack || typeof pack !== 'object' || Array.isArray(pack)) {
    return { ok: false, problems: ['not a pack object'] };
  }
  if (typeof pack.name !== 'string' || pack.name.length === 0) {
    problems.push('a pack needs a name');
  }
  if (source !== 'core' && !MODES.includes(pack.mode)) {
    problems.push('mode must be "extend" or "replace"');
  }
  if (!Array.isArray(pack.consents)) {
    problems.push('consents must be a list of Consent records');
  }
  if (source === 'package') {
    if (typeof pack.package !== 'string' || pack.package.length === 0) {
      problems.push('a package pack needs its package name');
    }
    if (!Number.isFinite(pack.zIndex)) {
      problems.push('a package pack needs a numeric zIndex');
    }
  }
  return { ok: problems.length === 0, problems: problems };
}

function rank(code) {
  return code === null || code === undefined ? LABEL_CODES.length : LABEL_CODES.indexOf(code);
}

// The highest ceiling each role holds on each directory resource.
function directoryCeilings(grants) {
  const ceilings = {};
  grants.forEach(function(grant) {
    if (!DIRECTORY_RESOURCES.includes(grant.resource)) {
      return;
    }
    const key = grant.role + '|' + grant.resource;
    if (!Object.prototype.hasOwnProperty.call(ceilings, key) || rank(grant.maxConfidentiality) > rank(ceilings[key])) {
      ceilings[key] = grant.maxConfidentiality;
    }
  });
  return ceilings;
}

function resolvePacks(input) {
  const warnings = [];
  const summary = {
    packs: [], owner: 'core', mode: 'extend', locked: false, consents: 0, grants: 0, roles: [],
    settingsPacksApplied: [], ignoredSettingsPacks: [], ignoredPackagePacks: [], widened: []
  };
  let grants = [];

  function grantsOf(pack, label) {
    const converted = [];
    pack.consents.forEach(function(consent) {
      summary.consents += 1;
      const result = consentToGrant(consent);
      if (result.ok) {
        converted.push(result.grant);
      } else {
        warnings.push('Pack "' + label + '": consent "' + result.id + '" was dropped: ' + result.problem);
      }
    });
    return converted;
  }

  function apply(pack, label, fromCore) {
    const before = directoryCeilings(grants);
    const converted = grantsOf(pack, label);
    if (!fromCore && pack.mode === 'replace') {
      warnings.push('Pack "' + label + '" replaced every pack before it (' + summary.packs.join(', ') + ')');
      grants = converted;
      summary.packs = [label];
    } else {
      grants = grants.concat(converted);
      summary.packs.push(label);
    }
    if (fromCore) {
      return;
    }
    const after = directoryCeilings(grants);
    Object.keys(after).forEach(function(key) {
      const had = Object.prototype.hasOwnProperty.call(before, key);
      if (!had || rank(after[key]) > rank(before[key])) {
        const parts = key.split('|');
        summary.widened.push({ role: parts[0], resource: parts[1], from: had ? before[key] : null, to: after[key], by: label });
        warnings.push('Pack "' + label + '" widens what role "' + parts[0] + '" may see of ' + parts[1] +
          ' (confidentiality ceiling ' + (had ? before[key] : 'none') + ' -> ' + after[key] + ')');
      }
    });
  }

  const coreCheck = validatePack(input && input.core, 'core');
  if (coreCheck.ok) {
    apply(input.core, input.core.name, true);
  } else {
    warnings.push('The core pack is malformed and was not loaded: ' + coreCheck.problems.join('; '));
  }

  // One package owns policy.
  const packagePacks = [];
  ((input && input.packagePacks) || []).forEach(function(pack) {
    const check = validatePack(pack, 'package');
    if (check.ok) {
      packagePacks.push(pack);
    } else {
      warnings.push('A package pack was dropped: ' + check.problems.join('; '));
    }
  });
  packagePacks.sort(function(left, right) {
    if (right.zIndex !== left.zIndex) {
      return right.zIndex - left.zIndex;
    }
    return left.package < right.package ? -1 : (left.package > right.package ? 1 : 0);
  });
  const owner = packagePacks[0] || null;
  if (packagePacks.length > 1) {
    if (packagePacks[1].zIndex === packagePacks[0].zIndex) {
      warnings.push('zIndex tie between packages ' + packagePacks[0].package + ' and ' + packagePacks[1].package +
        '; ' + packagePacks[0].package + ' supplies the access policy (decided by name)');
    }
    packagePacks.slice(1).forEach(function(pack) {
      summary.ignoredPackagePacks.push(pack.name);
      warnings.push('Pack "' + pack.name + '" from package ' + pack.package + ' was ignored: ' + owner.package + ' owns the access policy');
    });
  }
  if (owner) {
    apply(owner, owner.name, false);
    summary.owner = owner.package;
    summary.mode = owner.mode;
    summary.locked = owner.locked === true;
  }

  ((input && input.settingsPacks) || []).forEach(function(pack) {
    const check = validatePack(pack, 'settings');
    if (!check.ok) {
      warnings.push('A settings pack was dropped: ' + check.problems.join('; '));
      return;
    }
    if (summary.locked) {
      summary.ignoredSettingsPacks.push(pack.name);
      warnings.push('Settings pack "' + pack.name + '" was ignored: the pack from ' + summary.owner + ' is locked');
      return;
    }
    if (owner) {
      warnings.push('The settings pack "' + pack.name + '" is modifying the access policy supplied by package ' + summary.owner);
    }
    apply(pack, pack.name, false);
    summary.settingsPacksApplied.push(pack.name);
  });

  summary.grants = grants.length;
  summary.roles = Array.from(new Set(grants.map(function(grant) { return grant.role; }))).sort();
  return { grants: grants, summary: summary, warnings: warnings };
}

module.exports = { DIRECTORY_RESOURCES, validatePack, resolvePacks };
