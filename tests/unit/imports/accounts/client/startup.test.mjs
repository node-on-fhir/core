// tests/unit/imports/accounts/client/startup.test.mjs
//
// Login-service configuration (Google, GitHub, Facebook client ids and
// secrets) is written by the server only. From Meteor 3.5.5 a browser cannot
// write to the ServiceConfiguration collection, and it never should have:
// the server publishes the non-secret part to clients by itself. A source
// scan over the client-side code (dependency-free).

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
const CLIENT_DIRECTORIES = ['client', 'imports/accounts/client', 'imports/startup/client'];
const WRITE = /ServiceConfiguration\s*\.\s*configurations\s*\.\s*(upsert|insert|update|remove)(Async)?\s*\(/;

function sourceFiles(dir, found) {
  if (!fs.existsSync(dir)) { return found; }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') { sourceFiles(path.join(dir, entry.name), found); }
    } else if (/\.(js|jsx|mjs|cjs)$/.test(entry.name)) {
      found.push(path.join(dir, entry.name));
    }
  }
  return found;
}

test('no client-side code writes login-service configuration', function() {
  const offenders = [];
  let scanned = 0;
  for (const directory of CLIENT_DIRECTORIES) {
    for (const file of sourceFiles(path.join(repoRoot, directory), [])) {
      scanned++;
      fs.readFileSync(file, 'utf8').split('\n').forEach(function(line, index) {
        if (!line.trim().startsWith('//') && WRITE.test(line)) {
          offenders.push(path.relative(repoRoot, file) + ':' + (index + 1));
        }
      });
    }
  }
  assert.ok(scanned > 5, 'the scan should cover the client code, scanned ' + scanned);
  assert.deepEqual(offenders, []);
});

test('the server configures the same three services', function() {
  const server = fs.readFileSync(path.join(repoRoot, 'imports/accounts/server/accounts-server.js'), 'utf8');
  for (const service of ['google', 'github', 'facebook']) {
    assert.ok(new RegExp("upsertAsync\\(\\s*\\{ service: '" + service + "' \\}").test(server), service + ' is configured on the server');
  }
});
