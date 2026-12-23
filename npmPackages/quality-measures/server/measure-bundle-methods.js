// packages/quality-measures/server/measure-bundle-methods.js
//
// Import a FHIR measure bundle (Measure + Libraries with ELM + ValueSets),
// e.g. a MADiE export, so fqm-execution can calculate the measure.
// Libraries and ValueSets are tagged with _bundleMeasureId so
// assembleMeasureBundle (server/fqm-engine.js) can reassemble the bundle.
//
// importMeasureBundleInternal is shared by the Meteor method, the startup
// autoload directory (server/startup.js), and the eCQI package fetcher
// (server/vsac-methods.js) — one code path for every import channel.

import { Meteor } from 'meteor/meteor';
import { check } from 'meteor/check';
import { get } from 'lodash';
import { Random } from 'meteor/random';
import { measureBundleHasElm } from './fqm-engine';
import { methodAccess } from './methodAccess.js';

const log = (Meteor.Logger ? Meteor.Logger.for('quality-measures') : console);

const BUNDLE_COLLECTIONS = {
  Measure: 'Measures',
  Library: 'Libraries',
  ValueSet: 'ValueSets'
};

// ---------------------------------------------------------------------------
// Import rules shared by every import channel (CareCommons security assessment
// 2026-12-23, NF-2). A bundle is outside input: it names its own resource types
// and ids, and the import upserts by id. So:
//   - the id must look like a FHIR id (never an object, never a selector);
//   - the resource must not carry a Mongo operator key anywhere;
//   - an id that already exists in the target collection as a DIFFERENT kind of
//     record is refused, never overwritten;
//   - bookkeeping fields (_id, _bundleMeasureId, _document) are set here, never
//     taken from the bundle.
// Pure checks (no Meteor.MethodAccess): the startup autoload runs these too.
// ---------------------------------------------------------------------------

// FHIR id characters, plus the underscore some published bundles use.
const FHIR_ID_PATTERN = /^[A-Za-z0-9\-._]{1,64}$/;

function findOperatorKey(value, depth) {
  const level = typeof depth === 'number' ? depth : 0;
  if (level > 64) {
    return '(nested too deeply)';
  }
  if (value === null || typeof value !== 'object') {
    return null;
  }
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) {
      const found = findOperatorKey(value[index], level + 1);
      if (found) { return found; }
    }
    return null;
  }
  const keys = Object.keys(value);
  for (let index = 0; index < keys.length; index++) {
    if (keys[index].charAt(0) === '$') {
      return keys[index];
    }
    const found = findOperatorKey(value[keys[index]], level + 1);
    if (found) { return found; }
  }
  return null;
}

// Upsert one bundle resource into `collection` by its FHIR id.
// extraFields are server-set bookkeeping fields (e.g. _bundleMeasureId).
// Returns the stored _id; throws an Error (message safe to show) when refused.
export async function upsertBundleResource(collection, resource, extraFields) {
  const resourceType = get(resource, 'resourceType');
  if (typeof resourceType !== 'string' || !/^[A-Z][A-Za-z]+$/.test(resourceType)) {
    throw new Error('resource has no valid resourceType');
  }
  const suppliedId = get(resource, 'id');
  if (suppliedId !== undefined && suppliedId !== null && (typeof suppliedId !== 'string' || !FHIR_ID_PATTERN.test(suppliedId))) {
    throw new Error('resource id is not a valid FHIR id');
  }
  const operatorKey = findOperatorKey(resource);
  if (operatorKey) {
    throw new Error('resource may not contain ' + operatorKey);
  }

  const doc = Object.assign({}, resource);
  delete doc._id;
  delete doc._bundleMeasureId;
  delete doc._document;
  const docId = suppliedId || Random.id();
  doc.id = docId;
  Object.assign(doc, extraFields || {});

  const existing = await collection.findOneAsync({ _id: docId }, { fields: { resourceType: 1 } });
  // (A stored record with no resourceType at all is a seeded definition in
  // this same FHIR collection; the target collections are fixed by the caller.)
  if (existing && typeof get(existing, 'resourceType') === 'string' && existing.resourceType !== resourceType) {
    throw new Error('id is already used by a different kind of record; not overwritten');
  }

  await collection.updateAsync({ _id: docId }, { $set: doc }, { upsert: true });
  return docId;
}

// Shared import body. Throws Meteor.Error('invalid-bundle') on shape problems;
// returns { measureId, counts, skippedResourceTypes, hasElm, errors }.
export async function importMeasureBundleInternal(bundleJson) {
  if (get(bundleJson, 'resourceType') !== 'Bundle') {
    throw new Meteor.Error('invalid-bundle', 'Expected a FHIR Bundle resource');
  }

  const entries = get(bundleJson, 'entry', []);
  const measureEntries = entries.filter(function(entry) {
    return get(entry, 'resource.resourceType') === 'Measure';
  });

  if (measureEntries.length !== 1) {
    throw new Meteor.Error('invalid-bundle',
      'Measure bundle must contain exactly one Measure resource (found ' + measureEntries.length + ')');
  }

  const suppliedMeasureId = get(measureEntries[0], 'resource.id');
  if (suppliedMeasureId !== undefined && suppliedMeasureId !== null
    && (typeof suppliedMeasureId !== 'string' || !FHIR_ID_PATTERN.test(suppliedMeasureId))) {
    throw new Meteor.Error('invalid-bundle', 'The Measure resource id is not a valid FHIR id');
  }
  const measureId = suppliedMeasureId || Random.id();
  log.info('Importing measure bundle', { measureId: measureId });

  const counts = { Measure: 0, Library: 0, ValueSet: 0 };
  const skipped = [];
  const errors = [];

  for (const entry of entries) {
    const resource = get(entry, 'resource');
    if (!resource || !resource.resourceType) {
      continue;
    }

    const collectionName = BUNDLE_COLLECTIONS[resource.resourceType];
    if (!collectionName) {
      skipped.push(resource.resourceType);
      continue;
    }

    const collection = get(global, 'Collections.' + collectionName);
    if (!collection) {
      errors.push('Collection not registered: ' + collectionName);
      continue;
    }

    // The Measure keeps the id the Libraries / ValueSets are tagged with,
    // including when the bundle's Measure had no id and one was generated.
    const isMeasure = resource.resourceType === 'Measure';
    const toStore = isMeasure ? Object.assign({}, resource, { id: measureId }) : resource;

    try {
      await upsertBundleResource(collection, toStore, isMeasure ? {} : { _bundleMeasureId: measureId });
      counts[resource.resourceType]++;
    } catch (error) {
      errors.push(resource.resourceType + '/' + String(get(resource, 'id', '(no id)')).slice(0, 64) + ': ' + error.message);
    }
  }

  const hasElm = measureBundleHasElm(bundleJson);
  if (!hasElm) {
    console.warn('[qualityMeasures.importMeasureBundle] Bundle has no ELM JSON — measure will not be computable until re-exported with ELM (MADiE exports include it)');
  }

  console.log('[qualityMeasures.importMeasureBundle] Imported:', JSON.stringify(counts),
    'skipped:', skipped.length, 'errors:', errors.length);

  return {
    measureId: measureId,
    counts: counts,
    skippedResourceTypes: skipped,
    hasElm: hasElm,
    errors: errors
  };
}

// rpc-migration (Loop 1): converted to Meteor.ServerMethods.define (global
// registry). Guard deleted in favor of requireAuth (default true); check() ->
// schemaObject; this.userId path unused (importMeasureBundleInternal takes no
// user). Terminology/measure-bundle payload is NOT PHI.
//
// allow 'clinician': the Import dialog on /quality-measures (a clinician
// workflow page) is how a quality lead loads a MADiE export. The bundle can
// only reach the Measures / Libraries / ValueSets collections, holds no patient
// data, cannot overwrite a record of another kind, and each import is audited.
Meteor.ServerMethods.define('qualityMeasures.importMeasureBundle', {
  description: 'Import a FHIR measure Bundle (Measure + Libraries + ValueSets) for calculation',
  allow: 'clinician',
  positionalParams: ['bundleJson'],
  schemaObject: {
    type: 'object',
    properties: { bundleJson: { type: 'object' } },
    required: ['bundleJson']
  }
}, async function(params, context){
  const bundleJson = get(params, 'bundleJson');
  const result = await importMeasureBundleInternal(bundleJson);
  await methodAccess().audit(context, {
    method: 'qualityMeasures.importMeasureBundle',
    action: 'update',
    resourceType: 'Measure',
    resourceId: result.measureId,
    count: result.counts.Measure + result.counts.Library + result.counts.ValueSet,
    description: 'Measure bundle imported (Measure, Libraries, ValueSets)'
  });
  return result;
});

// Test-only cleanup: remove an imported measure bundle (Measure + tagged
// Libraries/ValueSets). Used by tests/nightwatch/measure-computability.test.js.
// Not registered in a production build or a deployment that calls itself
// production; and refused at call time in any production deployment unless
// settings.private.qualityMeasures.testFixtures is true. Same role as the
// import it undoes.
if (!Meteor.isProduction && get(Meteor, 'settings.public.environment') !== 'production') {
  Meteor.ServerMethods.define('test.removeMeasureBundle', {
    description: 'Test-only: remove an imported measure bundle and its tagged Libraries/ValueSets',
    allow: 'clinician',
    positionalParams: ['measureId'],
    schemaObject: {
      type: 'object',
      properties: { measureId: { type: 'string' } },
      required: ['measureId']
    }
  }, async function(params, context){
    const measureId = get(params, 'measureId');
    const access = methodAccess();
    access.requireDevOpsFeature('qualityMeasures.testFixtures', 'Removing an imported measure bundle (test fixture)');
    access.assertPlainId(measureId, 'measureId');

    const removed = { Measure: 0, Library: 0, ValueSet: 0 };
    const Measures = get(global, 'Collections.Measures');
    if (Measures) {
      removed.Measure = await Measures.removeAsync({ _id: measureId });
    }
    for (const collectionName of ['Libraries', 'ValueSets']) {
      const collection = get(global, 'Collections.' + collectionName);
      if (collection) {
        removed[collectionName === 'Libraries' ? 'Library' : 'ValueSet'] =
          await collection.removeAsync({ _bundleMeasureId: measureId });
      }
    }
    log.info('test.removeMeasureBundle removed a measure bundle', { measureId: measureId, removed: removed });
    await access.audit(context, {
      method: 'test.removeMeasureBundle',
      action: 'delete',
      resourceType: 'Measure',
      resourceId: measureId,
      description: 'Imported measure bundle removed (test fixture)'
    });
    return removed;
  });
}
