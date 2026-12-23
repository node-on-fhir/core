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
// pack after core that raises a role's confidentiality ceiling on ANY resource
// type (or grants one where the role had none) is listed in summary.widened.
// An entry's directory flag is true for the six directory resource types,
// whose labels keep sensitive locations out of sight; its unlimited flag is
// true when the new ceiling is "no ceiling". Every settings pack that is
// applied is warned, with how many grants it added (and, for a replace, how
// many it removed), and so is the owning package's pack. A pack after core
// that adds a new [role, resource, action] (a new action on a pair core
// already grants changes no ceiling) is listed in summary.addedActions and
// warned; a replace pack is not listed there (see apply). A core pack that
// yields no grants is warned.
//
// summary.errors lists what the spec calls an error rather than a warning (a
// zIndex tie between packages); each is also in warnings.
//
// Nothing fails quietly:
//   - a package pack's locked, when given, must be true or false; anything
//     else makes the pack malformed;
//   - a malformed package pack could have owned or locked policy, so settings
//     packs are then ignored (summary.ignoredSettingsPacks) and
//     summary.malformedPackagePacks counts the dropped packs;
//   - duplicate packs (same settings name, same package) keep the first and
//     warn;
//   - summary.mode is the package owner's mode ('extend' when core owns
//     policy); summary.replacedBy names the last pack that replaced all before
//     it, or null.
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
    if (pack.locked !== undefined && typeof pack.locked !== 'boolean') {
      problems.push('locked must be true or false');
    }
  }
  return { ok: problems.length === 0, problems: problems };
}

function rank(code) {
  return code === null || code === undefined ? LABEL_CODES.length : LABEL_CODES.indexOf(code);
}

// The highest ceiling each role holds on each resource type.
function ceilingsOf(grants) {
  // Keyed by an encoded [role, resource] pair; role and resource stay separate values.
  const ceilings = new Map();
  grants.forEach(function(grant) {
    const key = JSON.stringify([grant.role, grant.resource]);
    if (!ceilings.has(key) || rank(grant.maxConfidentiality) > rank(ceilings.get(key).ceiling)) {
      ceilings.set(key, { role: grant.role, resource: grant.resource, ceiling: grant.maxConfidentiality });
    }
  });
  return ceilings;
}

// Every [role, resource, action] tuple the grants allow, keyed by an encoded
// tuple so no character in a role name can be mistaken for a separator.
function actionsOf(grants) {
  const tuples = new Map();
  grants.forEach(function(grant) {
    (grant.action || []).forEach(function(action) {
      const key = JSON.stringify([grant.role, grant.resource, action]);
      if (!tuples.has(key)) {
        tuples.set(key, { role: grant.role, resource: grant.resource, action: action });
      }
    });
  });
  return tuples;
}

function resolvePacks(input) {
  const warnings = [];
  const summary = {
    packs: [], owner: 'core', mode: 'extend', locked: false, consents: 0, grants: 0, roles: [],
    settingsPacksApplied: [], ignoredSettingsPacks: [], ignoredPackagePacks: [], malformedPackagePacks: 0,
    replacedBy: null, widened: [], addedActions: [], errors: []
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

  // Applies a pack; returns { added, removed } grant counts.
  function apply(pack, label, fromCore) {
    const before = ceilingsOf(grants);
    const actionsBefore = actionsOf(grants);
    const converted = grantsOf(pack, label);
    const counts = { added: converted.length, removed: 0 };
    if (!fromCore && pack.mode === 'replace') {
      counts.removed = grants.length;
      warnings.push('Pack "' + label + '" replaced every pack before it (' + summary.packs.join(', ') + ')');
      grants = converted;
      summary.packs = [label];
      summary.replacedBy = label;
    } else {
      grants = grants.concat(converted);
      summary.packs.push(label);
    }
    if (fromCore) {
      return counts;
    }
    const after = ceilingsOf(grants);
    after.forEach(function(entry, key) {
      const prior = before.get(key);
      const had = prior !== undefined;
      if (!had || rank(entry.ceiling) > rank(prior.ceiling)) {
        const unlimited = entry.ceiling === null || entry.ceiling === undefined;
        const to = unlimited ? null : entry.ceiling;
        const from = had ? prior.ceiling : null;
        const fromText = !had ? 'none' : (from === null || from === undefined ? 'no ceiling' : from);
        const directory = DIRECTORY_RESOURCES.includes(entry.resource);
        summary.widened.push({ role: entry.role, resource: entry.resource, from: from, to: to, unlimited: unlimited, by: label, directory: directory });
        const what = directory ? 'may see of ' + entry.resource : 'may reach of the ' + entry.resource + ' resource type';
        warnings.push('Pack "' + label + '" widens what role "' + entry.role + '" ' + what +
          ' (confidentiality ceiling ' + fromText + ' -> ' + (unlimited ? 'no ceiling' : to) + ')');
      }
    });
    // A new action on a pair already granted leaves every ceiling where it
    // was, so widened cannot see it: list each new [role, resource, action].
    // A replace pack starts from an empty list, so everything it grants would
    // be "new" and the list would repeat widened; its "replaced every pack
    // before it" warning and widened already cover it, so it is not listed.
    if (pack.mode !== 'replace') {
      actionsOf(grants).forEach(function(entry, key) {
        if (actionsBefore.has(key)) {
          return;
        }
        const directory = DIRECTORY_RESOURCES.includes(entry.resource);
        summary.addedActions.push({ role: entry.role, resource: entry.resource, action: entry.action, directory: directory, by: label });
        warnings.push(directory
          ? 'Pack "' + label + '" lets role "' + entry.role + '" ' + entry.action + ' ' + entry.resource + ' (a directory resource)'
          : 'Pack "' + label + '" adds action "' + entry.action + '" for role "' + entry.role + '" on ' + entry.resource);
      });
    }
    return counts;
  }

  function grantCount(count) {
    return count + (count === 1 ? ' grant' : ' grants');
  }

  const coreCheck = validatePack(input && input.core, 'core');
  if (coreCheck.ok) {
    apply(input.core, input.core.name, true);
  } else {
    warnings.push('The core pack is malformed and was not loaded: ' + coreCheck.problems.join('; '));
  }
  if (grants.length === 0) {
    warnings.push('The core pack yields no grants: every role is refused unless a later pack grants it');
  }

  // One package owns policy.
  const packagePacks = [];
  ((input && input.packagePacks) || []).forEach(function(pack) {
    const check = validatePack(pack, 'package');
    if (!check.ok) {
      summary.malformedPackagePacks += 1;
      const named = pack && typeof pack === 'object' ? pack : {};
      const who = (typeof named.name === 'string' ? ' "' + named.name + '"' : '') +
        (typeof named.package === 'string' ? ' from package ' + named.package : '');
      warnings.push('A package pack' + who + ' was dropped: ' + check.problems.join('; '));
    } else if (packagePacks.some(function(seen) { return seen.package === pack.package; })) {
      warnings.push('Pack "' + pack.name + '" from package ' + pack.package + ' is a duplicate of an earlier pack from that package and was dropped');
    } else {
      packagePacks.push(pack);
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
      const tie = 'zIndex tie between packages ' + packagePacks[0].package + ' and ' + packagePacks[1].package +
        '; ' + packagePacks[0].package + ' supplies the access policy (decided by name)';
      warnings.push(tie);
      summary.errors.push(tie);
    }
    packagePacks.slice(1).forEach(function(pack) {
      summary.ignoredPackagePacks.push(pack.name);
      warnings.push('Pack "' + pack.name + '" from package ' + pack.package + ' was ignored: ' + owner.package + ' owns the access policy');
    });
  }
  if (owner) {
    const counts = apply(owner, owner.name, false);
    // A package pack is never applied without a line in the log.
    warnings.push('Package ' + owner.package + ' supplies access-policy pack "' + owner.name + '" (' +
      (owner.mode === 'replace' ? 'replaces core: ' + grantCount(grants.length) + ' in force' : 'adds ' + grantCount(counts.added)) + ')');
    summary.owner = owner.package;
    summary.mode = owner.mode;
    summary.locked = owner.locked === true;
  }

  const seenSettings = new Set();
  ((input && input.settingsPacks) || []).forEach(function(pack) {
    const check = validatePack(pack, 'settings');
    if (!check.ok) {
      warnings.push('A settings pack was dropped: ' + check.problems.join('; '));
      return;
    }
    if (seenSettings.has(pack.name)) {
      warnings.push('Settings pack "' + pack.name + '" is a duplicate of an earlier settings pack and was dropped');
      return;
    }
    seenSettings.add(pack.name);
    if (summary.malformedPackagePacks > 0) {
      summary.ignoredSettingsPacks.push(pack.name);
      warnings.push('Settings pack "' + pack.name + '" was ignored: a package\'s pack could not be read, so it is not known whether that package locks the access policy');
      return;
    }
    if (summary.locked) {
      summary.ignoredSettingsPacks.push(pack.name);
      warnings.push('Settings pack "' + pack.name + '" was ignored: the pack from ' + summary.owner + ' is locked');
      return;
    }
    const counts = apply(pack, pack.name, false);
    const countText = ' (adds ' + grantCount(counts.added) +
      (pack.mode === 'replace' ? ', removes ' + grantCount(counts.removed) : '') + ')';
    warnings.push('The settings pack "' + pack.name + '" is modifying the access policy' +
      (owner ? ' supplied by package ' + summary.owner : '') + countText);
    summary.settingsPacksApplied.push(pack.name);
  });

  summary.grants = grants.length;
  summary.roles = Array.from(new Set(grants.map(function(grant) { return grant.role; }))).sort();
  return { grants: grants, summary: summary, warnings: warnings };
}

module.exports = { DIRECTORY_RESOURCES, validatePack, resolvePacks };
