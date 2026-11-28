// npmPackages/provider-directory/scripts/buildDirectoryBundles.mjs
//
// One-off builder. Rebuilds the bundled terminology in ../data from the files
// that stayed in deprecated/ when this package was migrated (2026-06-14).
// Run from the repo root:
//   node npmPackages/provider-directory/scripts/buildDirectoryBundles.mjs
//
// Output is committed. Re-run only to regenerate and compare.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
const dataDir = path.resolve(here, '../data');
const deprecatedData = path.join(repoRoot, 'deprecated/provider-directory/data');
const vhdirDir = path.join(deprecatedData, 'vhdir-definitions');

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function clean(resource) {
  const copy = Object.assign({}, resource);
  delete copy._id;
  return copy;
}

function writeBundle(fileName, resources) {
  const target = path.join(dataDir, fileName);
  fs.writeFileSync(target, JSON.stringify(resources, null, 1) + '\n');
  console.log(fileName + ': ' + resources.length + ' resources');
}

function collect(resourceType) {
  const prefix = resourceType + '-';
  const resources = fs.readdirSync(vhdirDir)
    .filter(function(name) { return name.indexOf(prefix) === 0 && name.endsWith('.json'); })
    .sort()
    .map(function(name) { return clean(readJson(path.join(vhdirDir, name))); });

  const seen = new Set();
  for (const resource of resources) {
    if (resource.resourceType !== resourceType || !resource.id) {
      throw new Error('Unexpected resource in ' + prefix + '* files: ' + JSON.stringify({ resourceType: resource.resourceType, id: resource.id }));
    }
    if (seen.has(resource.id)) {
      throw new Error('Duplicate ' + resourceType + ' id: ' + resource.id);
    }
    seen.add(resource.id);
  }
  return resources;
}

writeBundle('vhdir-codesystems.json', collect('CodeSystem'));
writeBundle('vhdir-valuesets.json', collect('ValueSet'));
writeBundle('vhdir-searchparameters.json', collect('SearchParameter'));
writeBundle('vhdir-structuredefinitions.json', collect('StructureDefinition'));

const pickerSources = [
  path.join(dataDir, 'sources/ValueSet-us-core-usps-state.json'),
  path.join(deprecatedData, 'ValueSet-countries.json'),
  path.join(deprecatedData, 'pdex-plannet-examples.json/ValueSet-IndividualAndGroupSpecialtiesVS.json'),
  path.join(repoRoot, 'private/CodeSystems/CodeSystem-resource-types.json'),
  path.join(deprecatedData, 'CodeSystem-endpoint-connection-type.json'),
  path.join(deprecatedData, 'CodeSystem-insurance-plan-type.json')
];
writeBundle('directory-picker-sets.json', pickerSources.map(function(filePath) {
  return clean(readJson(filePath));
}));
