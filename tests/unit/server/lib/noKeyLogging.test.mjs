// tests/unit/server/lib/noKeyLogging.test.mjs
//
// No console call prints a private key or a freshly signed token. A source
// scan over server/, imports/ and npmPackages/ (dependency-free: node
// builtins only). Use the structured Logger and log facts about the event
// (who, which method, success), never the key or the token.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const ROOTS = ['server', 'imports', 'npmPackages'];
const SKIP_DIRS = new Set(['node_modules', '.meteor', 'deprecated', 'build', 'dist']);

// A console call on one line whose text names key material or a signed token.
const FORBIDDEN = [
  { name: 'private key', pattern: /console\.[a-z]+\(.*private_?key/i },
  { name: 'signed JWT', pattern: /console\.[a-z]+\(.*\b(signedJwt|Generated JWT)/ },
  { name: 'signed token', pattern: /console\.[a-z]+\(\s*['"]token['"]\s*,\s*token\s*\)/ }
];

function sourceFiles(dir, found) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) { continue; }
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) { sourceFiles(path.join(dir, entry.name), found); }
    } else if (/\.(js|jsx|cjs|mjs)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
      found.push(path.join(dir, entry.name));
    }
  }
  return found;
}

test('no console call prints a private key or a signed token', function() {
  const hits = [];
  let scanned = 0;
  for (const root of ROOTS) {
    for (const file of sourceFiles(path.join(repoRoot, root), [])) {
      scanned++;
      const lines = fs.readFileSync(file, 'utf8').split('\n');
      lines.forEach(function(line, index) {
        if (line.trim().startsWith('//')) { return; }
        for (const rule of FORBIDDEN) {
          if (rule.pattern.test(line)) {
            hits.push(path.relative(repoRoot, file) + ':' + (index + 1) + ' (' + rule.name + ')');
          }
        }
      });
    }
  }
  assert.ok(scanned > 500, 'the scan should cover the source tree, scanned ' + scanned);
  assert.deepEqual(hits, []);
});
