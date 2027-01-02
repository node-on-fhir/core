// npmPackages/provider-directory/tests/directoryReadiness.test.mjs
// Run from the repo root: node --test npmPackages/provider-directory/tests/directoryReadiness.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  PICKER_SETS,
  DISK_HEADROOM,
  isDiskShort,
  isTerminologyId,
  evaluateReadiness,
  nextSequenceStep,
  pickLinkedCount
} from '../lib/directoryReadiness.mjs';

const RESOURCES = ['Practitioner', 'PractitionerRole', 'Organization', 'OrganizationAffiliation', 'Location', 'Endpoint'];

function readyFacts() {
  const counts = {};
  RESOURCES.forEach(function(name) { counts[name] = 10; });
  return {
    enabled: true,
    resourceNames: RESOURCES.slice(),
    counts: counts,
    searchIndex: {
      running: false,
      collections: [
        { collection: 'Directory.Organizations', total: 10, missing: 0 },
        { collection: 'Directory.Practitioners', total: 10, missing: 0 }
      ]
    },
    pickerSets: PICKER_SETS.map(function(set) {
      return { collection: set.collection, id: set.id, present: true };
    }),
    job: { active: null, errors: {} },
    disk: { freeBytes: 100, neededBytes: null },
    releaseDate: '2026-05-07',
    linkage: null
  };
}

function item(result, key) {
  return result.items.find(function(entry) { return entry.key === key; });
}

test('PICKER_SETS names the six sets the classic pickers read', function() {
  assert.deepEqual(PICKER_SETS.map(function(set) { return set.collection + '/' + set.id; }), [
    'ValueSets/us-core-usps-state',
    'ValueSets/country',
    'ValueSets/IndividualAndGroupSpecialtiesVS',
    'CodeSystems/resource-types',
    'CodeSystems/endpoint-connection-type',
    'CodeSystems/insurance-plan-type'
  ]);
});

test('everything in place is ready, with four items in a fixed order and no actions', function() {
  const result = evaluateReadiness(readyFacts());
  assert.equal(result.ready, true);
  assert.deepEqual(result.items.map(function(entry) { return entry.key; }),
    ['enabled', 'terminology', 'recordSets', 'searchIndex']);
  for (const entry of result.items) {
    assert.equal(entry.state, 'ready');
    assert.equal(entry.action, null);
    assert.equal(entry.blocked, false);
    assert.equal(typeof entry.detail, 'string');
  }
});

test('a disabled setting blocks every other item and offers no actions', function() {
  const facts = readyFacts();
  facts.enabled = false;
  facts.counts.Practitioner = 0;
  const result = evaluateReadiness(facts);
  assert.equal(result.ready, false);
  assert.equal(item(result, 'enabled').state, 'missing');
  assert.equal(item(result, 'enabled').action, null);
  assert.match(item(result, 'enabled').detail, /settings\.private\.directory\.enabled/);
  for (const key of ['recordSets', 'searchIndex', 'terminology']) {
    assert.equal(item(result, key).blocked, true, key);
    assert.equal(item(result, key).action, null, key);
  }
});

test('one empty record set makes recordSets missing and names it', function() {
  const facts = readyFacts();
  facts.counts.Location = 0;
  const result = evaluateReadiness(facts);
  assert.equal(result.ready, false);
  assert.equal(item(result, 'recordSets').state, 'missing');
  assert.equal(item(result, 'recordSets').action, 'fetchAndInstall');
  assert.match(item(result, 'recordSets').detail, /5 of 6/);
  assert.match(item(result, 'recordSets').detail, /Location/);
});

test('a count that is absent is treated as zero', function() {
  const facts = readyFacts();
  delete facts.counts.Endpoint;
  assert.equal(item(evaluateReadiness(facts), 'recordSets').state, 'missing');
});

test('a running fetch or install shows recordSets in progress with no action', function() {
  for (const active of ['fetch', 'install']) {
    const facts = readyFacts();
    facts.counts.Location = 0;
    facts.job.active = active;
    const entry = item(evaluateReadiness(facts), 'recordSets');
    assert.equal(entry.state, 'inProgress', active);
    assert.equal(entry.action, null, active);
  }
});

test('a failed job returns recordSets to missing and carries the error', function() {
  const facts = readyFacts();
  facts.counts.Practitioner = 0;
  facts.job.errors = { Practitioner: 'Download failed: 503' };
  const entry = item(evaluateReadiness(facts), 'recordSets');
  assert.equal(entry.state, 'missing');
  assert.match(entry.detail, /Download failed: 503/);
});

test('rows without the search field make searchIndex missing', function() {
  const facts = readyFacts();
  facts.searchIndex.collections[1].missing = 250;
  const result = evaluateReadiness(facts);
  assert.equal(result.ready, false);
  assert.equal(item(result, 'searchIndex').state, 'missing');
  assert.equal(item(result, 'searchIndex').action, 'backfillSearchIndex');
  assert.match(item(result, 'searchIndex').detail, /Directory\.Practitioners/);
});

test('a count that timed out (-1) is not ready', function() {
  const facts = readyFacts();
  facts.searchIndex.collections[0].missing = -1;
  assert.equal(item(evaluateReadiness(facts), 'searchIndex').state, 'missing');
});

test('a running index build shows searchIndex in progress', function() {
  const facts = readyFacts();
  facts.searchIndex.collections[0].missing = 5;
  facts.searchIndex.running = true;
  const entry = item(evaluateReadiness(facts), 'searchIndex');
  assert.equal(entry.state, 'inProgress');
  assert.equal(entry.action, null);
});

test('one absent picker set makes terminology missing and names it', function() {
  const facts = readyFacts();
  facts.pickerSets[1].present = false;
  const result = evaluateReadiness(facts);
  assert.equal(result.ready, false);
  assert.equal(item(result, 'terminology').state, 'missing');
  assert.equal(item(result, 'terminology').action, 'loadTerminology');
  assert.match(item(result, 'terminology').detail, /country/);
});

test('info never changes ready', function() {
  const facts = readyFacts();
  facts.disk = { freeBytes: 1, neededBytes: 1000 };
  facts.releaseDate = null;
  const result = evaluateReadiness(facts);
  assert.equal(result.ready, true);
  assert.equal(result.info.disk.short, true);
  assert.equal(result.info.releaseDate, null);
});

test('isDiskShort applies the 1.5 headroom rule and reports unknown as null', function() {
  assert.equal(DISK_HEADROOM, 1.5);
  assert.equal(isDiskShort(149, 100), true);
  assert.equal(isDiskShort(150, 100), false);
  assert.equal(isDiskShort(null, 100), null);
  assert.equal(isDiskShort(100, null), null);
  assert.equal(isDiskShort(100, 0), null);
});

test('nextSequenceStep waits while a job is active', function() {
  assert.deepEqual(nextSequenceStep('fetching', { active: 'fetch', resources: {} }, ['Practitioner']), { step: 'wait', errors: [] });
  assert.deepEqual(nextSequenceStep('installing', { active: 'install', resources: {} }, ['Practitioner']), { step: 'wait', errors: [] });
});

test('nextSequenceStep does not act on progress from before the job was seen to start', function() {
  // This is what the page holds right after starting a download: the last
  // readiness it read, from before the click. Nothing is active and nothing
  // has an error, but nothing has been downloaded either.
  assert.deepEqual(nextSequenceStep('fetching', { active: null, resources: {} }, ['Practitioner', 'Location']), { step: 'wait', errors: [] });
  // Same for the second half: 'downloaded' is not 'installed'.
  const downloaded = { active: null, resources: { Practitioner: { phase: 'downloaded' }, Location: { phase: 'downloaded' } } };
  assert.deepEqual(nextSequenceStep('installing', downloaded, ['Practitioner', 'Location']), { step: 'wait', errors: [] });
});

test('nextSequenceStep waits until every requested record set is downloaded', function() {
  const partial = { active: null, resources: { Practitioner: { phase: 'downloaded' } } };
  assert.deepEqual(nextSequenceStep('fetching', partial, ['Practitioner', 'Location']), { step: 'wait', errors: [] });
});

test('nextSequenceStep moves from a finished fetch to install, then to done', function() {
  const downloaded = { active: null, resources: { Practitioner: { phase: 'downloaded' }, Location: { phase: 'downloaded' } } };
  assert.deepEqual(nextSequenceStep('fetching', downloaded, ['Practitioner', 'Location']), { step: 'install', errors: [] });
  const installed = { active: null, resources: { Practitioner: { phase: 'installed' }, Location: { phase: 'installed' } } };
  assert.deepEqual(nextSequenceStep('installing', installed, ['Practitioner', 'Location']), { step: 'done', errors: [] });
});

test('nextSequenceStep stops on an error in a requested record set and lists it', function() {
  const failed = {
    active: null,
    resources: {
      Practitioner: { phase: 'downloaded' },
      Location: { phase: 'error', error: 'Download failed: 503' }
    }
  };
  assert.deepEqual(nextSequenceStep('fetching', failed, ['Practitioner', 'Location']),
    { step: 'failed', errors: ['Location: Download failed: 503'] });
});

test('nextSequenceStep ignores a stale error on a record set that was not requested', function() {
  const progress = {
    active: null,
    resources: { Practitioner: { phase: 'installed' }, Endpoint: { phase: 'error', error: 'old failure' } }
  };
  assert.deepEqual(nextSequenceStep('installing', progress, ['Practitioner']), { step: 'done', errors: [] });
});

test('nextSequenceStep with no sequence is done', function() {
  assert.deepEqual(nextSequenceStep(null, { active: null, resources: {} }, ['Practitioner']), { step: 'done', errors: [] });
});

test('record sets that are already downloaded offer install, not another download', function() {
  const facts = readyFacts();
  facts.counts.Location = 0;
  facts.counts.Endpoint = 0;
  facts.downloaded = ['Location', 'Endpoint', 'Practitioner'];
  const entry = item(evaluateReadiness(facts), 'recordSets');
  assert.equal(entry.state, 'missing');
  assert.equal(entry.action, 'install');
  assert.deepEqual(entry.resourceNames, ['Location', 'Endpoint']);
  assert.match(entry.detail, /already downloaded/);
});

test('a record set that is missing and not downloaded still needs the download', function() {
  const facts = readyFacts();
  facts.counts.Location = 0;
  facts.counts.Endpoint = 0;
  facts.downloaded = ['Location'];
  const entry = item(evaluateReadiness(facts), 'recordSets');
  assert.equal(entry.action, 'fetchAndInstall');
  assert.deepEqual(entry.resourceNames, RESOURCES);
});

test('disk info carries the total size when it is known', function() {
  const facts = readyFacts();
  facts.disk = { freeBytes: 40, totalBytes: 100, neededBytes: null };
  assert.equal(evaluateReadiness(facts).info.disk.totalBytes, 100);
  assert.equal(evaluateReadiness(readyFacts()).info.disk.totalBytes, null);
});

test('isTerminologyId accepts FHIR ids and OIDs and nothing else', function() {
  for (const good of ['country', 'us-core-usps-state', 'IndividualAndGroupSpecialtiesVS', '2.16.840.1.114222.4.11.1066']) {
    assert.equal(isTerminologyId(good), true, good);
  }
  for (const bad of ['', null, undefined, 7, 'a b', 'a/b', '$where', '{"$ne":1}', 'x'.repeat(65)]) {
    assert.equal(isTerminologyId(bad), false, String(bad));
  }
});

// ---- Endpoint steps: only when the Lantern package is installed ----------

function lanternFacts() {
  const facts = readyFacts();
  facts.lantern = { loaded: true, endpointCount: 89000 };
  facts.vendor = {
    epic: { total: 446, probed: 446, patientLaunchable: 421 },
    cerner: { total: 1320, probed: 1320, patientLaunchable: 1320 },
    sweeping: false
  };
  facts.linkage = { running: false, linked: 4200, lastRunAt: '2026-11-28T12:00:00Z' };
  return facts;
}

test('without Lantern there are exactly four steps and no endpoint work', function() {
  for (const lantern of [undefined, null, { loaded: false, endpointCount: 0 }]) {
    const facts = readyFacts();
    facts.lantern = lantern;
    facts.linkage = { running: false, linked: 0, lastRunAt: null };
    const result = evaluateReadiness(facts);
    assert.deepEqual(result.items.map(function(entry) { return entry.key; }),
      ['enabled', 'terminology', 'recordSets', 'searchIndex']);
    assert.equal(result.ready, true);
  }
});

test('with Lantern there are seven steps, and all seven must be ready', function() {
  const result = evaluateReadiness(lanternFacts());
  assert.deepEqual(result.items.map(function(entry) { return entry.key; }),
    ['enabled', 'terminology', 'recordSets', 'searchIndex', 'lanternEndpoints', 'vendorEndpoints', 'endpointLinkage']);
  assert.equal(result.ready, true);
  assert.match(item(result, 'vendorEndpoints').detail, /446 Epic and 1,320 Oracle Health endpoints are loaded; 1,741 accept patient sign-in\./);
  assert.equal(item(result, 'vendorEndpoints').action, null);
});

test('a vendor list that is not downloaded offers the download and holds linkage back', function() {
  const facts = lanternFacts();
  facts.vendor.cerner = { total: 0, probed: 0, patientLaunchable: 0 };
  facts.linkage = { running: false, linked: 0, lastRunAt: null };
  const result = evaluateReadiness(facts);
  assert.equal(result.ready, false);
  assert.equal(item(result, 'vendorEndpoints').state, 'missing');
  assert.equal(item(result, 'vendorEndpoints').action, 'syncVendorEndpoints');
  assert.match(item(result, 'vendorEndpoints').detail, /Not downloaded yet: Oracle Health\./);
  assert.equal(item(result, 'endpointLinkage').blocked, true);
});

test('vendor lists that were downloaded but never checked offer the check', function() {
  const facts = lanternFacts();
  facts.vendor.epic = { total: 446, probed: 0, patientLaunchable: 0 };
  const result = evaluateReadiness(facts);
  assert.equal(result.ready, false);
  assert.equal(item(result, 'vendorEndpoints').state, 'missing');
  assert.equal(item(result, 'vendorEndpoints').action, 'sweepVendorEndpoints');
});

test('a running vendor check shows in progress with no action', function() {
  const facts = lanternFacts();
  facts.vendor.epic = { total: 446, probed: 200, patientLaunchable: 190 };
  facts.vendor.sweeping = true;
  const result = evaluateReadiness(facts);
  assert.equal(item(result, 'vendorEndpoints').state, 'inProgress');
  assert.equal(item(result, 'vendorEndpoints').action, null);
  assert.match(item(result, 'vendorEndpoints').detail, /1,520 of 1,766 checked/);
});

test('endpoints added by a later refresh do not close the directory, and can still be checked', function() {
  const facts = lanternFacts();
  facts.vendor.epic = { total: 450, probed: 446, patientLaunchable: 421 };
  const result = evaluateReadiness(facts);
  assert.equal(result.ready, true);
  assert.equal(item(result, 'vendorEndpoints').state, 'ready');
  assert.equal(item(result, 'vendorEndpoints').action, 'sweepVendorEndpoints');
  assert.match(item(result, 'vendorEndpoints').detail, /4 have not been checked yet/);
});

test('vendor counts that could not be read are reported as unreadable', function() {
  for (const vendor of [undefined, { epic: { total: -1, probed: -1 }, cerner: { total: 1320, probed: 1320 }, sweeping: false }]) {
    const facts = lanternFacts();
    facts.vendor = vendor;
    const entry = item(evaluateReadiness(facts), 'vendorEndpoints');
    assert.equal(entry.state, 'missing');
    assert.equal(entry.action, null);
    assert.match(entry.detail, /could not be read/);
  }
});

test('with Lantern and no endpoint list, the download is offered and linkage waits on it', function() {
  const facts = lanternFacts();
  facts.lantern.endpointCount = 0;
  facts.linkage = { running: false, linked: 0, lastRunAt: null };
  const result = evaluateReadiness(facts);
  assert.equal(result.ready, false);
  assert.equal(item(result, 'lanternEndpoints').state, 'missing');
  assert.equal(item(result, 'lanternEndpoints').action, 'syncLanternEndpoints');
  assert.equal(item(result, 'endpointLinkage').state, 'missing');
  assert.equal(item(result, 'endpointLinkage').action, null);
  assert.equal(item(result, 'endpointLinkage').blocked, true);
});

test('linkage waits on the record sets too', function() {
  const facts = lanternFacts();
  facts.counts.Organization = 0;
  facts.linkage = { running: false, linked: 0, lastRunAt: null };
  const entry = item(evaluateReadiness(facts), 'endpointLinkage');
  assert.equal(entry.blocked, true);
  assert.equal(entry.action, null);
});

test('with endpoints and record sets in place, linkage is offered', function() {
  const facts = lanternFacts();
  facts.linkage = { running: false, linked: 0, lastRunAt: null };
  const entry = item(evaluateReadiness(facts), 'endpointLinkage');
  assert.equal(entry.state, 'missing');
  assert.equal(entry.action, 'linkEndpoints');
  assert.equal(entry.blocked, false);
});

test('a running linkage shows in progress with no action', function() {
  const facts = lanternFacts();
  facts.linkage = { running: true, linked: 10, lastRunAt: null };
  const entry = item(evaluateReadiness(facts), 'endpointLinkage');
  assert.equal(entry.state, 'inProgress');
  assert.equal(entry.action, null);
});

test('a finished run that linked nothing is not ready, and says so', function() {
  const facts = lanternFacts();
  facts.linkage = { running: false, linked: 0, lastRunAt: '2026-11-28T12:00:00Z' };
  const entry = item(evaluateReadiness(facts), 'endpointLinkage');
  assert.equal(entry.state, 'missing');
  assert.equal(entry.action, 'linkEndpoints');
  assert.match(entry.detail, /linked no organizations/);
});

test('a link count that could not be read is not ready', function() {
  const facts = lanternFacts();
  facts.linkage = { running: false, linked: -1, lastRunAt: '2026-11-28T12:00:00Z' };
  assert.equal(item(evaluateReadiness(facts), 'endpointLinkage').state, 'missing');
});

test('a disabled import blocks the endpoint steps as well', function() {
  const facts = lanternFacts();
  facts.enabled = false;
  const result = evaluateReadiness(facts);
  for (const key of ['lanternEndpoints', 'vendorEndpoints', 'endpointLinkage']) {
    assert.equal(item(result, key).blocked, true, key);
    assert.equal(item(result, key).action, null, key);
  }
});

test('pickLinkedCount prefers the live count and falls back to the last finished run', function() {
  assert.equal(pickLinkedCount(57967, null), 57967);
  assert.equal(pickLinkedCount(0, { phase: 'done', linked: 9 }), 0);
  assert.equal(pickLinkedCount(-1, { phase: 'done', linked: 57967, dryRun: false }), 57967);
  assert.equal(pickLinkedCount(-1, { phase: 'done', linked: 57967, dryRun: true }), -1);
  assert.equal(pickLinkedCount(-1, { phase: 'scan', linked: 12 }), -1);
  assert.equal(pickLinkedCount(-1, null), -1);
});

test('an unreadable link count is reported as unreadable, not as nothing linked', function() {
  const facts = lanternFacts();
  facts.linkage = { running: false, linked: -1, lastRunAt: '2026-11-28T12:00:00Z' };
  const item = evaluateReadiness(facts).items.find(function(entry) { return entry.key === 'endpointLinkage'; });
  assert.equal(item.state, 'missing');
  assert.match(item.detail, /could not be read/);
});

test('a count that timed out does not ask for a rebuild when the last build finished', function() {
  const facts = readyFacts();
  facts.searchIndex.collections[0].missing = -1;
  facts.searchIndex.progress = { running: false, phase: 'done', error: null };
  const result = evaluateReadiness(facts);
  assert.equal(item(result, 'searchIndex').state, 'ready');
  assert.equal(item(result, 'searchIndex').action, null);
  assert.match(item(result, 'searchIndex').detail, /too slow to recount/);
  assert.equal(result.ready, true);
});

test('a timed-out count still blocks when the last build failed or never ran', function() {
  const failed = readyFacts();
  failed.searchIndex.collections[0].missing = -1;
  failed.searchIndex.progress = { running: false, phase: 'Directory.Endpoints', error: 'boom' };
  assert.equal(item(evaluateReadiness(failed), 'searchIndex').state, 'missing');

  const never = readyFacts();
  never.searchIndex.collections[0].missing = -1;
  never.searchIndex.progress = null;
  assert.equal(item(evaluateReadiness(never), 'searchIndex').state, 'missing');
});

test('rows known to be missing block even when the last build finished', function() {
  const facts = readyFacts();
  facts.searchIndex.collections[0].missing = -1;
  facts.searchIndex.collections[1].missing = 12;
  facts.searchIndex.progress = { running: false, phase: 'done', error: null };
  const entry = item(evaluateReadiness(facts), 'searchIndex');
  assert.equal(entry.state, 'missing');
  assert.match(entry.detail, /Directory\.Practitioners/);
  assert.doesNotMatch(entry.detail, /Directory\.Organizations/);
});
