// cookbook/scripts/harvestSettingsFsh.mjs
//
// One-time harvest of the retired FHIR IG's Settings logical model
// (cookbook/legacy-ig/input/fsh/Settings.fsh) into a JSON seed for the settings schema.
// Only paths, FSH types and descriptions are taken. The FSH types are known
// to be unreliable (most are "string"); the schema work takes real types
// from code and from the example files in settings/.
//
//   node cookbook/scripts/harvestSettingsFsh.mjs [path/to/Settings.fsh]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ELEMENT_RE = /^(\s*)\*\s+(\S+)\s+(\d+\.\.(?:\d+|\*))\s+(?:(?:SU|MS|TU|N|D|\?!)\s+)*(\S+)\s+"(.*)"/;

export function parseFshElements(text) {
  const elements = [];
  const stack = [];   // [{ indent, path }] of the lines an indented line can nest under
  text.split('\n').forEach(function(line) {
    const match = line.match(ELEMENT_RE);
    if (!match) { return; }
    const indent = match[1].length;
    while (stack.length > 0 && stack[stack.length - 1].indent >= indent) { stack.pop(); }
    const parent = stack.length > 0 ? stack[stack.length - 1].path : '';
    const elementPath = parent ? parent + '.' + match[2] : match[2];
    stack.push({ indent: indent, path: elementPath });
    elements.push({
      path: elementPath,
      cardinality: match[3],
      fshType: match[4],
      description: match[5].trim(),
      deprecated: /deprecated/i.test(match[5])
    });
  });
  // A child of a deprecated element is deprecated too.
  const deprecatedRoots = elements.filter(function(e) { return e.deprecated; }).map(function(e) { return e.path + '.'; });
  elements.forEach(function(e) {
    if (deprecatedRoots.some(function(root) { return e.path.indexOf(root) === 0; })) { e.deprecated = true; }
  });
  return elements;
}

function main() {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const source = process.argv[2] || 'cookbook/legacy-ig/input/fsh/Settings.fsh';
  const elements = parseFshElements(fs.readFileSync(path.resolve(repoRoot, source), 'utf8'));
  elements.sort(function(a, b) { return a.path < b.path ? -1 : (a.path > b.path ? 1 : 0); });
  const seed = {
    source: 'cookbook/legacy-ig/input/fsh/Settings.fsh (retired FHIR IG)',
    harvested: '2026-12-30',
    elements: elements
  };
  const outDir = path.join(repoRoot, 'cookbook', 'reference', 'seeds');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'settingsFshSeed.json'), JSON.stringify(seed, null, 2) + '\n');
  const described = elements.filter(function(e) { return e.description !== ''; }).length;
  const deprecated = elements.filter(function(e) { return e.deprecated; }).length;
  console.log('elements: ' + elements.length + ', described: ' + described + ', deprecated: ' + deprecated);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) { main(); }
