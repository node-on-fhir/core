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

  // Files that are already downloaded do not need downloading again.
  const downloaded = Array.isArray(facts.downloaded) ? facts.downloaded : [];
  const readyToInstall = empty.length > 0 && empty.every(function(name) { return downloaded.indexOf(name) !== -1; });

  let detail = (names.length - empty.length) + ' of ' + names.length + ' record sets are loaded. Missing: ' + empty.join(', ') + '.';
  if (readyToInstall) {
    detail += ' The files are already downloaded and ready to install.';
  }
  const errors = (facts.job && facts.job.errors) || {};
  const errorNames = Object.keys(errors);
  if (errorNames.length > 0) {
    detail += ' Last attempt failed: ' + errorNames.map(function(name) {
      return name + ': ' + errors[name];
    }).join('; ') + '.';
  }
  return {
    key: 'recordSets',
    state: 'missing',
    detail: detail,
    action: readyToInstall ? 'install' : 'fetchAndInstall',
    resourceNames: readyToInstall ? empty : names,
    blocked: false
  };
}

// True when the most recent index build ran to the end without an error.
export function lastSearchIndexBuildFinished(status) {
  const progress = (status && status.progress) || {};
  return Boolean(status) && status.running !== true && progress.running !== true &&
    progress.phase === 'done' && !progress.error;
}

function searchIndexItem(facts) {
  const status = facts.searchIndex || {};
  const collections = Array.isArray(status.collections) ? status.collections : [];
  // A count that timed out comes back negative. That says nothing about the
  // index, so it must not send someone back to rebuild one that is complete:
  // when the last build finished cleanly, that collection is taken as covered.
  // (The count has to read every record that has no name to index, and on a
  // cold cache that can outlast the time limit.)
  const lastBuildFinished = lastSearchIndexBuildFinished(status);
  const behind = collections.filter(function(entry) {
    if (entry.missing < 0) {
      return !lastBuildFinished;
    }
    return entry.missing !== 0;
  });

  if (behind.length === 0 && collections.length > 0) {
    const uncounted = collections.some(function(entry) { return entry.missing < 0; });
    const detail = uncounted
      ? 'The search index was built. One collection was too slow to recount just now.'
      : 'The search index covers every record.';
    return { key: 'searchIndex', state: 'ready', detail: detail, action: null, blocked: false };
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

// The three endpoint steps exist only when the Lantern package is installed.
// The Provider Directory by itself is the NPPES enumeration (practitioners,
// organizations, locations) and is complete without them; resolving which
// FHIR endpoint an organization answers on is Lantern's job.
function lanternEndpointsItem(facts) {
  const count = facts.lantern && facts.lantern.endpointCount;
  if (isPositiveNumber(count)) {
    return { key: 'lanternEndpoints', state: 'ready', detail: Number(count).toLocaleString('en-US') + ' Lantern endpoints are loaded.', action: null, blocked: false };
  }
  return {
    key: 'lanternEndpoints',
    state: 'missing',
    detail: 'The Lantern endpoint list has not been downloaded.',
    action: 'syncLanternEndpoints',
    blocked: false
  };
}

function formatCount(value) {
  return Number(value).toLocaleString('en-US');
}

// The Epic and Oracle Health lists are published by the vendors themselves and
// are separate from the Lantern list. They are the strongest evidence the
// linker has, and it prefers an endpoint that accepts patient sign-in, which
// is only known once the endpoint has been checked. So this step is both:
// the two lists downloaded, and each checked at least once.
//
// Endpoints that arrive in a later refresh of a list do not close the
// directory again: the step stays ready and offers the check as a button.
function vendorEndpointsItem(facts) {
  const vendor = facts.vendor || {};
  const cohorts = [
    { label: 'Epic', facts: vendor.epic || {} },
    { label: 'Oracle Health', facts: vendor.cerner || {} }
  ];
  const key = 'vendorEndpoints';

  const unreadable = cohorts.some(function(cohort) {
    return typeof cohort.facts.total !== 'number' || cohort.facts.total < 0 ||
      typeof cohort.facts.probed !== 'number' || cohort.facts.probed < 0;
  });
  if (vendor.sweeping === true) {
    const probed = cohorts.reduce(function(sum, cohort) { return sum + Math.max(0, cohort.facts.probed || 0); }, 0);
    const total = cohorts.reduce(function(sum, cohort) { return sum + Math.max(0, cohort.facts.total || 0); }, 0);
    return { key: key, state: 'inProgress', detail: 'Checking the vendor endpoints: ' + formatCount(probed) + ' of ' + formatCount(total) + ' checked.', action: null, blocked: false };
  }
  if (unreadable) {
    return { key: key, state: 'missing', detail: 'The vendor endpoint counts could not be read. Check again in a moment.', action: null, blocked: false };
  }

  const absent = cohorts.filter(function(cohort) { return cohort.facts.total === 0; });
  if (absent.length > 0) {
    return {
      key: key,
      state: 'missing',
      detail: 'Not downloaded yet: ' + absent.map(function(cohort) { return cohort.label; }).join(' and ') + '.',
      action: 'syncVendorEndpoints',
      blocked: false
    };
  }

  const loaded = cohorts.map(function(cohort) {
    return formatCount(cohort.facts.total) + ' ' + cohort.label;
  }).join(' and ') + ' endpoints are loaded';
  const neverChecked = cohorts.filter(function(cohort) { return cohort.facts.probed === 0; });
  if (neverChecked.length > 0) {
    return {
      key: key,
      state: 'missing',
      detail: loaded + '. Not checked yet: ' + neverChecked.map(function(cohort) { return cohort.label; }).join(' and ') + '.',
      action: 'sweepVendorEndpoints',
      blocked: false
    };
  }

  const unchecked = cohorts.reduce(function(sum, cohort) { return sum + Math.max(0, cohort.facts.total - cohort.facts.probed); }, 0);
  const launchable = cohorts.reduce(function(sum, cohort) {
    return sum + (isPositiveNumber(cohort.facts.patientLaunchable) ? cohort.facts.patientLaunchable : 0);
  }, 0);
  let detail = loaded + '; ' + formatCount(launchable) + ' accept patient sign-in.';
  if (unchecked > 0) {
    detail += ' ' + formatCount(unchecked) + ' have not been checked yet.';
  }
  return { key: key, state: 'ready', detail: detail, action: unchecked > 0 ? 'sweepVendorEndpoints' : null, blocked: false };
}

// How many organizations are linked: the live count when it answered, else
// what the last finished (non-dry) run reported writing. A count that timed
// out comes back negative and must not read as "nothing linked".
export function pickLinkedCount(counted, lastProgress) {
  if (typeof counted === 'number' && counted >= 0) {
    return counted;
  }
  const progress = lastProgress || {};
  if (progress.phase === 'done' && progress.dryRun !== true && typeof progress.linked === 'number') {
    return progress.linked;
  }
  return -1;
}

function endpointLinkageItem(facts, prerequisitesReady) {
  const linkage = facts.linkage || {};
  if (linkage.running === true) {
    return { key: 'endpointLinkage', state: 'inProgress', detail: 'Linking organizations to their endpoints.', action: null, blocked: false };
  }
  if (isPositiveNumber(linkage.linked)) {
    return { key: 'endpointLinkage', state: 'ready', detail: Number(linkage.linked).toLocaleString('en-US') + ' organizations are linked to an endpoint.', action: null, blocked: false };
  }
  if (!prerequisitesReady) {
    return { key: 'endpointLinkage', state: 'missing', detail: 'Needs the record sets and the endpoint lists first.', action: null, blocked: true };
  }
  let detail = 'Organizations have not been linked to their endpoints yet.';
  if (typeof linkage.linked === 'number' && linkage.linked < 0) {
    detail = 'The link count could not be read. Check again in a moment.';
  } else if (linkage.lastRunAt) {
    detail = 'The last run linked no organizations to an endpoint.';
  }
  return { key: 'endpointLinkage', state: 'missing', detail: detail, action: 'linkEndpoints', blocked: false };
}

export function evaluateReadiness(facts) {
  const input = facts || {};
  const enabled = enabledItem(input);
  const recordSets = recordSetsItem(input);
  // Value sets and code systems come second: they are bundled with the app,
  // load in a moment, and do not wait on the national download.
  let others = [terminologyItem(input), recordSets, searchIndexItem(input)];

  if (input.lantern && input.lantern.loaded === true) {
    const lanternEndpoints = lanternEndpointsItem(input);
    const vendorEndpoints = vendorEndpointsItem(input);
    others.push(lanternEndpoints);
    others.push(vendorEndpoints);
    others.push(endpointLinkageItem(input, recordSets.state === 'ready' &&
      lanternEndpoints.state === 'ready' && vendorEndpoints.state === 'ready'));
  }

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
        totalBytes: typeof disk.totalBytes === 'number' ? disk.totalBytes : null,
        neededBytes: typeof disk.neededBytes === 'number' ? disk.neededBytes : null,
        short: isDiskShort(disk.freeBytes, disk.neededBytes)
      },
      releaseDate: input.releaseDate || null
    }
  };
}

// The setup page runs "download, then install" as two server jobs. Given which
// half it is waiting on, the server's job progress and the record sets it
// asked for, say what to do next.
//
// A half counts as finished only when every requested record set has reached
// that half's end phase ('downloaded' or 'installed'). "No job is active" is
// not enough: that is also what progress looks like before the job has been
// seen to start, and acting on it then abandons the sequence.
export function nextSequenceStep(sequence, progress, resourceNames) {
  if (!sequence) {
    return { step: 'done', errors: [] };
  }
  const state = progress || {};
  if (state.active) {
    return { step: 'wait', errors: [] };
  }
  const resources = state.resources || {};
  const names = (Array.isArray(resourceNames) && resourceNames.length > 0) ? resourceNames : Object.keys(resources);
  const errors = names
    .filter(function(name) { return resources[name] && resources[name].phase === 'error'; })
    .map(function(name) { return name + ': ' + (resources[name].error || 'failed'); });
  if (errors.length > 0) {
    return { step: 'failed', errors: errors };
  }
  const endPhase = sequence === 'fetching' ? 'downloaded' : 'installed';
  const finished = names.length > 0 && names.every(function(name) {
    return resources[name] && resources[name].phase === endPhase;
  });
  if (!finished) {
    return { step: 'wait', errors: [] };
  }
  return { step: sequence === 'fetching' ? 'install' : 'done', errors: [] };
}
