// npmPackages/provider-directory/server/methods.readiness.js
//
// providerDirectory.readiness gathers the facts and hands them to the pure
// evaluation in ../lib/directoryReadiness.mjs. The client guard
// (client/DirectoryConfigurationGuard.jsx) shows the directory only when the
// result says ready.
//
// providerDirectory.loadTerminology is the fix action for the `terminology`
// requirement.

import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';

import { CodeSystems } from '/imports/lib/schemas/SimpleSchemas/CodeSystems';
import { ValueSets } from '/imports/lib/schemas/SimpleSchemas/ValueSets';

import { DIRECTORY_RESOURCES } from '../lib/DirectoryCollections.js';
import { evaluateReadiness, PICKER_SETS, isTerminologyId } from '../lib/directoryReadiness.mjs';
import { getDirectoryState, readDirectoryCounts, readTempDirFacts } from './methods.directory.js';
import { readSearchIndexStatus } from './methods.searchIndex.js';
import { readLinkageStats } from './methods.linkage.js';
import { Endpoints as CoreEndpoints } from '/imports/lib/schemas/SimpleSchemas/Endpoints.js';
import { loadTerminology } from './terminologyLoader.js';
import { requireSysadmin, userIsSysadmin } from './requireSysadmin.js';

const log = (Meteor.Logger ? Meteor.Logger.for('provider-directory') : console);

const PICKER_COLLECTIONS = { ValueSets: ValueSets, CodeSystems: CodeSystems };

async function readPickerSets() {
  const result = [];
  for (const set of PICKER_SETS) {
    // Terminology resources are identified by their FHIR id.
    const found = await PICKER_COLLECTIONS[set.collection].findOneAsync({ id: set.id }, { fields: { _id: 1 } });
    result.push({ collection: set.collection, id: set.id, present: Boolean(found) });
  }
  return result;
}

function jobErrors(resources) {
  const errors = {};
  Object.keys(resources || {}).forEach(function (name) {
    if (get(resources, [name, 'phase']) === 'error') {
      errors[name] = get(resources, [name, 'error'], 'failed');
    }
  });
  return errors;
}

// Endpoint resolution is the Lantern package's job, and it is optional. This
// package never imports it: it only notices whether it is loaded, and counts
// the endpoints Lantern tagged in the core Endpoints collection.
function lanternIsLoaded() {
  return typeof Package !== 'undefined' && Boolean(Package['@orbital/lantern']);
}

async function readLanternFacts() {
  if (!lanternIsLoaded()) {
    return null;
  }
  let endpointCount = 0;
  try {
    endpointCount = await CoreEndpoints.rawCollection().countDocuments(
      { 'meta.tag.code': 'lantern' }, { maxTimeMS: 5000 });
  } catch (error) {
    log.warn('could not count Lantern endpoints', { error: error.message });
  }
  return { loaded: true, endpointCount: endpointCount };
}

// The vendor lists (Epic, Oracle Health) are fetched and checked by Lantern.
// As above, nothing is imported from it: the endpoints are counted by the tag
// Lantern gave them, and a running check is read from the progress Lantern
// writes to ServerConfiguration after every batch.
const VENDOR_COHORT_TAGS = { epic: 'epic-open', cerner: 'cerner-ignite' };
// A check that stopped without saying so (a restart mid-run) leaves
// `sweeping: true` behind. Progress older than this is taken as stopped.
const SWEEP_PROGRESS_STALE_MS = 10 * 60 * 1000;

async function countVendorCohort(tag) {
  const raw = CoreEndpoints.rawCollection();
  const selector = { 'meta.tag.code': tag };
  function count(extra) {
    return raw.countDocuments(Object.assign({}, selector, extra), { maxTimeMS: 5000 }).catch(function (error) {
      log.warn('could not count vendor endpoints', { tag: tag, error: error.message });
      return -1;
    });
  }
  const [total, probed, patientLaunchable] = await Promise.all([
    count({}),
    count({ 'conformance.lastProbedAt': { $exists: true } }),
    count({ 'conformance.patientLaunchable': true })
  ]);
  return { total: total, probed: probed, patientLaunchable: patientLaunchable };
}

async function readVendorSweeping() {
  const ServerConfiguration = get(global, 'Collections.ServerConfiguration');
  if (!ServerConfiguration) {
    return false;
  }
  const doc = await ServerConfiguration.findOneAsync({ configType: 'lanternConformance' });
  const progress = get(doc, 'data.progress', null);
  if (get(progress, 'sweeping') !== true) {
    return false;
  }
  const tags = get(progress, 'tags', []);
  const vendorTags = Object.values(VENDOR_COHORT_TAGS);
  if (!Array.isArray(tags) || !tags.some(function (tag) { return vendorTags.includes(tag); })) {
    return false;
  }
  const updatedAt = get(doc, 'updatedAt') ? new Date(get(doc, 'updatedAt')).getTime() : 0;
  return (Date.now() - updatedAt) < SWEEP_PROGRESS_STALE_MS;
}

async function readVendorFacts() {
  if (!lanternIsLoaded()) {
    return null;
  }
  const [epic, cerner, sweeping] = await Promise.all([
    countVendorCohort(VENDOR_COHORT_TAGS.epic),
    countVendorCohort(VENDOR_COHORT_TAGS.cerner),
    readVendorSweeping()
  ]);
  return { epic: epic, cerner: cerner, sweeping: sweeping };
}

Meteor.ServerMethods.define('providerDirectory.readiness', {
  description: 'Whether the Provider Directory is ready to use, as a checklist (four items, seven when the Lantern package is installed) plus what the caller may fix.',
  requireAuth: true,
  positionalParams: [],
  schemaObject: { type: 'object', properties: {} }
}, async function (params, context) {
  const state = getDirectoryState();
  const tempFacts = readTempDirFacts();
  const startedAt = Date.now();
  const lanternLoaded = lanternIsLoaded();
  // Side by side: these are independent reads, and in sequence they added up
  // to a long blank wait before the setup page appeared.
  const [lantern, vendor, counts, searchIndex, pickerSets, linkage] = await Promise.all([
    readLanternFacts(),
    readVendorFacts(),
    readDirectoryCounts(),
    readSearchIndexStatus(),
    readPickerSets(),
    lanternLoaded ? readLinkageStats({ includeLaunchable: false }) : Promise.resolve(null)
  ]);
  log.debug('readiness facts gathered', { ms: Date.now() - startedAt });

  const evaluation = evaluateReadiness({
    enabled: state.enabled,
    resourceNames: DIRECTORY_RESOURCES.map(function (entry) { return entry.resourceName; }),
    counts: counts,
    searchIndex: searchIndex,
    pickerSets: pickerSets,
    job: { active: state.job.active, errors: jobErrors(state.job.resources) },
    // While a job runs the files on disk are still being written or read.
    downloaded: state.job.active ? [] : tempFacts.downloaded,
    disk: { freeBytes: tempFacts.freeBytes, totalBytes: tempFacts.totalBytes, neededBytes: null },
    releaseDate: tempFacts.releaseDate,
    lantern: lantern,
    vendor: vendor,
    linkage: lantern ? linkage : null
  });

  const canFix = await userIsSysadmin(context.userId);
  const user = await Meteor.users.findOneAsync({ _id: context.userId }, { fields: { workstationGrants: 1 } });
  const roleSource = (canFix && get(user, 'workstationGrants.sysadmin')) ? 'single-user-workstation' : null;

  return Object.assign({}, evaluation, {
    canFix: canFix,
    roleSource: roleSource,
    progress: state.job,
    tempDir: state.tempDir
  });
});

const TERMINOLOGY_COLLECTIONS = { ValueSet: ValueSets, CodeSystem: CodeSystems };

Meteor.ServerMethods.define('providerDirectory.terminologySet', {
  description: 'Return one value set or code system by its FHIR id, for the directory pickers. Published terminology, no patient data.',
  requireAuth: true,
  schemaObject: {
    type: 'object',
    properties: { resourceType: { type: 'string' }, id: { type: 'string' } },
    required: ['resourceType', 'id']
  }
}, async function (params, context) {
  const collection = TERMINOLOGY_COLLECTIONS[get(params, 'resourceType')];
  const id = get(params, 'id');
  if (!collection) {
    throw new Meteor.Error('invalid-resource-type', 'resourceType must be ValueSet or CodeSystem.');
  }
  if (!isTerminologyId(id)) {
    throw new Meteor.Error('invalid-id', 'That is not a valid value set or code system id.');
  }
  // Terminology resources are identified by their FHIR id.
  const resource = await collection.findOneAsync({ id: id });
  return resource || null;
});

Meteor.ServerMethods.define('providerDirectory.loadTerminology', {
  description: 'Load the bundled VhDir code systems, VhDir value sets and the six picker sets (sysadmin only).',
  requireAuth: true,
  positionalParams: [],
  schemaObject: { type: 'object', properties: {} }
}, async function (params, context) {
  await requireSysadmin(context);
  const result = await loadTerminology();
  log.info('terminology loaded from the setup page', result);
  return result;
});
