// npmPackages/provider-directory/server/terminologyLoader.js
//
// Loads the bundled terminology (../data/*.json) into the FHIR collections.
// One upsert keyed on the FHIR `id` field: an existing resource is updated in
// place by its Mongo _id, a new one is inserted. Running it twice is safe.
//
// Replaces the four init* bodies that read ~235 files through
// Assets.getTextAsync from a private/ folder that was not migrated.

import { Meteor } from 'meteor/meteor';
import { cloneDeep, get, set } from 'lodash';

import { CodeSystems } from '/imports/lib/schemas/SimpleSchemas/CodeSystems';
import { ValueSets } from '/imports/lib/schemas/SimpleSchemas/ValueSets';
import { SearchParameters } from '/imports/lib/schemas/SimpleSchemas/SearchParameters';
import { StructureDefinitions } from '/imports/lib/schemas/SimpleSchemas/StructureDefinitions';

import vhdirCodeSystems from '../data/vhdir-codesystems.json';
import vhdirValueSets from '../data/vhdir-valuesets.json';
import vhdirSearchParameters from '../data/vhdir-searchparameters.json';
import vhdirStructureDefinitions from '../data/vhdir-structuredefinitions.json';
import pickerSets from '../data/directory-picker-sets.json';

const log = (Meteor.Logger ? Meteor.Logger.for('provider-directory') : console);

export const TERMINOLOGY_SOURCE = {
  vhdir: 'urn:honeycomb:hydration:vhdir',
  pickers: 'urn:honeycomb:hydration:directory-pickers',
  nlm: 'urn:honeycomb:hydration:nlm-vsac'
};

const COLLECTIONS = {
  CodeSystem: CodeSystems,
  ValueSet: ValueSets,
  SearchParameter: SearchParameters,
  StructureDefinition: StructureDefinitions
};

// Store one terminology resource. Looked up by its FHIR id only.
export async function storeTerminologyResource(resource, sourceUri) {
  const resourceType = get(resource, 'resourceType');
  const collection = COLLECTIONS[resourceType];
  const fhirId = get(resource, 'id');
  if (!collection) {
    throw new Meteor.Error('unsupported-resource', 'Cannot store a ' + resourceType + ' as terminology.');
  }
  if (!fhirId) {
    throw new Meteor.Error('missing-id', 'A ' + resourceType + ' without an id cannot be stored.');
  }

  const doc = cloneDeep(resource);
  delete doc._id;
  if (sourceUri) {
    set(doc, 'meta.source', sourceUri);
  }

  const existing = await collection.findOneAsync({ id: fhirId }, { fields: { _id: 1 } });
  if (existing) {
    await collection.updateAsync({ _id: existing._id }, { $set: doc }, { filter: false, validate: false });
    return 'updated';
  }
  await collection.insertAsync(doc, { filter: false, validate: false });
  return 'inserted';
}

async function loadBundle(label, resources, sourceUri) {
  const result = { inserted: 0, updated: 0 };
  if (!Array.isArray(resources)) {
    log.error('terminology bundle did not import as an array', { bundle: label });
    throw new Meteor.Error('bundle-unreadable', 'The ' + label + ' bundle could not be read.');
  }
  for (const resource of resources) {
    const outcome = await storeTerminologyResource(resource, sourceUri);
    result[outcome] += 1;
  }
  log.info('terminology bundle loaded', Object.assign({ bundle: label }, result));
  return result;
}

export async function loadCodeSystems() {
  return await loadBundle('VhDir code systems', vhdirCodeSystems, TERMINOLOGY_SOURCE.vhdir);
}
export async function loadValueSets() {
  return await loadBundle('VhDir value sets', vhdirValueSets, TERMINOLOGY_SOURCE.vhdir);
}
export async function loadSearchParameters() {
  return await loadBundle('VhDir search parameters', vhdirSearchParameters, TERMINOLOGY_SOURCE.vhdir);
}
export async function loadStructureDefinitions() {
  return await loadBundle('VhDir structure definitions', vhdirStructureDefinitions, TERMINOLOGY_SOURCE.vhdir);
}
export async function loadPickerSets() {
  return await loadBundle('directory picker sets', pickerSets, TERMINOLOGY_SOURCE.pickers);
}

// What the setup page's "Load terminology" button runs.
export async function loadTerminology() {
  return {
    codeSystems: await loadCodeSystems(),
    valueSets: await loadValueSets(),
    pickerSets: await loadPickerSets()
  };
}
