// cookbook/scripts/distributionProfile.mjs
//
// The documented RPC profile: every tracked @node-on-fhir/* workflow package
// under npmPackages/. Prints the names comma-separated for EXTRA_WORKFLOWS.
//
//   EXTRA_WORKFLOWS="$(node cookbook/scripts/distributionProfile.mjs)" meteor run ...

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const WORKFLOW_FILE_RE = /^npmPackages\/([^/]+)\/workflow\.json$/;

export function listDistributionPackages(trackedFiles, readJson, exclusions) {
  const tracked = new Set(trackedFiles);
  const names = [];
  trackedFiles.forEach(function(file) {
    const match = file.match(WORKFLOW_FILE_RE);
    if (!match) { return; }
    const packageFile = 'npmPackages/' + match[1] + '/package.json';
    if (!tracked.has(packageFile)) { return; }
    const name = (readJson(packageFile) || {}).name;
    if (typeof name !== 'string' || name.indexOf('@node-on-fhir/') !== 0) { return; }
    if (exclusions && exclusions[name]) { return; }
    names.push(name);
  });
  return names.sort();
}

function main() {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const trackedFiles = execFileSync('git', ['ls-files', 'npmPackages'], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\n').filter(Boolean);
  const exclusions = JSON.parse(fs.readFileSync(path.join(repoRoot, 'cookbook', 'scripts', 'distributionProfile.exclusions.json'), 'utf8')).packages;
  const names = listDistributionPackages(trackedFiles, function(file) {
    return JSON.parse(fs.readFileSync(path.join(repoRoot, file), 'utf8'));
  }, exclusions);
  process.stdout.write(names.join(',') + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) { main(); }
