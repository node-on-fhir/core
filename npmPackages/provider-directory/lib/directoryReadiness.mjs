// npmPackages/provider-directory/lib/directoryReadiness.mjs
//
// Decides whether the Provider Directory is ready to use. Pure: it is handed
// facts and returns the checklist. The server method that gathers the facts is
// server/methods.readiness.js; the page that renders the checklist is
// client/DirectorySetupPage.jsx. No Meteor or npm imports: runs under
// node --test (tests/directoryReadiness.test.mjs).

// The six sets the classic page's pickers read.
export const PICKER_SETS = Object.freeze([
  Object.freeze({ collection: 'ValueSets', id: 'us-core-usps-state' }),
  Object.freeze({ collection: 'ValueSets', id: 'country' }),
  Object.freeze({ collection: 'ValueSets', id: 'IndividualAndGroupSpecialtiesVS' }),
  Object.freeze({ collection: 'CodeSystems', id: 'resource-types' }),
  Object.freeze({ collection: 'CodeSystems', id: 'endpoint-connection-type' }),
  Object.freeze({ collection: 'CodeSystems', id: 'insurance-plan-type' })
]);

// A FHIR id as the terminology lookups accept it (letters, digits, dot, dash).
export function isTerminologyId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9.-]{1,64}$/.test(value);
}

// Free space must be at least the download size times this (the rule the
// download itself enforces in server/methods.directory.js).
export const DISK_HEADROOM = 1.5;

function isPositiveNumber(value) {
  return typeof value === 'number' && isFinite(value) && value > 0;
}

export function isDiskShort(freeBytes, neededBytes) {
  if (typeof freeBytes !== 'number' || !isFinite(freeBytes) || !isPositiveNumber(neededBytes)) {
    return null;
  }
  return freeBytes < neededBytes * DISK_HEADROOM;
}

function enabledItem(facts) {
  if (facts.enabled === true) {
    return { key: 'enabled', state: 'ready', detail: 'Set by settings.private.directory.enabled.', action: null, blocked: false };
  }
  return {
    key: 'enabled',
    state: 'missing',
    detail: 'The National Directory import is switched off. Set settings.private.directory.enabled to true in the settings file and restart the server.',
    action: null,
    blocked: false
  };
}

function recordSetsItem(facts) {
  const names = Array.isArray(facts.resourceNames) ? facts.resourceNames : [];
  const counts = facts.counts || {};
  const empty = names.filter(function(name) { return !isPositiveNumber(counts[name]); });
  const active = facts.job && facts.job.active;

  if (empty.length === 0 && names.length > 0) {
    return { key: 'recordSets', state: 'ready', detail: 'All ' + names.length + ' record sets are loaded.', action: null, blocked: false };
  }
  if (active === 'fetch' || active === 'install') {
    return {
      key: 'recordSets',
      state: 'inProgress',
      detail: active === 'fetch' ? 'Downloading the national record sets.' : 'Installing the downloaded record sets.',
      action: null,
      blocked: false
    };
  }

  let detail = (names.length - empty.length) + ' of ' + names.length + ' record sets are loaded. Missing: ' + empty.join(', ') + '.';
  const errors = (facts.job && facts.job.errors) || {};
  const errorNames = Object.keys(errors);
  if (errorNames.length > 0) {
    detail += ' Last attempt failed: ' + errorNames.map(function(name) {
      return name + ': ' + errors[name];
    }).join('; ') + '.';
  }
  return { key: 'recordSets', state: 'missing', detail: detail, action: 'fetchAndInstall', blocked: false };
}

function searchIndexItem(facts) {
  const status = facts.searchIndex || {};
  const collections = Array.isArray(status.collections) ? status.collections : [];
  const behind = collections.filter(function(entry) { return entry.missing !== 0; });

  if (behind.length === 0 && collections.length > 0) {
    return { key: 'searchIndex', state: 'ready', detail: 'The search index covers every record.', action: null, blocked: false };
  }
  if (status.running === true) {
    return { key: 'searchIndex', state: 'inProgress', detail: 'Building the search index.', action: null, blocked: false };
  }
  const detail = collections.length === 0
    ? 'The search index has not been checked yet.'
    : 'The search index is incomplete for: ' + behind.map(function(entry) {
      return entry.missing < 0 ? entry.collection + ' (could not be counted)' : entry.collection;
    }).join(', ') + '.';
  return { key: 'searchIndex', state: 'missing', detail: detail, action: 'backfillSearchIndex', blocked: false };
}

function terminologyItem(facts) {
  const sets = Array.isArray(facts.pickerSets) ? facts.pickerSets : [];
  const absent = sets.filter(function(set) { return set.present !== true; });
  if (absent.length === 0 && sets.length > 0) {
    return { key: 'terminology', state: 'ready', detail: 'The value sets and code systems the pickers use are loaded.', action: null, blocked: false };
  }
  const detail = sets.length === 0
    ? 'The picker value sets have not been checked yet.'
    : 'Missing value sets or code systems: ' + absent.map(function(set) { return set.id; }).join(', ') + '.';
  return { key: 'terminology', state: 'missing', detail: detail, action: 'loadTerminology', blocked: false };
}

export function evaluateReadiness(facts) {
  const input = facts || {};
  const enabled = enabledItem(input);
  let others = [recordSetsItem(input), searchIndexItem(input), terminologyItem(input)];

  if (enabled.state !== 'ready') {
    // Nothing else can be fixed until the feature is switched on.
    others = others.map(function(entry) {
      return Object.assign({}, entry, { action: null, blocked: true });
    });
  }

  const items = [enabled].concat(others);
  const disk = input.disk || {};
  return {
    ready: items.every(function(entry) { return entry.state === 'ready'; }),
    items: items,
    info: {
      disk: {
        freeBytes: typeof disk.freeBytes === 'number' ? disk.freeBytes : null,
        neededBytes: typeof disk.neededBytes === 'number' ? disk.neededBytes : null,
        short: isDiskShort(disk.freeBytes, disk.neededBytes)
      },
      releaseDate: input.releaseDate || null,
      linkage: input.linkage || null
    }
  };
}

// The setup page runs "download, then install" as two server jobs. Given which
// half it is waiting on and the server's job progress, say what to do next.
export function nextSequenceStep(sequence, progress) {
  if (!sequence) {
    return { step: 'done', errors: [] };
  }
  const state = progress || {};
  if (state.active) {
    return { step: 'wait', errors: [] };
  }
  const resources = state.resources || {};
  const errors = Object.keys(resources)
    .filter(function(name) { return resources[name] && resources[name].phase === 'error'; })
    .map(function(name) { return name + ': ' + (resources[name].error || 'failed'); });
  if (errors.length > 0) {
    return { step: 'failed', errors: errors };
  }
  return { step: sequence === 'fetching' ? 'install' : 'done', errors: [] };
}
