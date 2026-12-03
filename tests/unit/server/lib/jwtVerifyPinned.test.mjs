// tests/unit/server/lib/jwtVerifyPinned.test.mjs
//
// Every jwt.verify() call in server code names the algorithms it accepts.
// A source scan: an unpinned call lets the token's own header choose among
// every algorithm the key type allows. Dependency-free (node builtins only).

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const ROOTS = ['server', 'imports'];
const SKIP_DIRS = new Set(['node_modules', '.meteor', 'deprecated']);

function sourceFiles(dir, found) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) { sourceFiles(path.join(dir, entry.name), found); }
    } else if (/\.(js|jsx|cjs|mjs)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
      found.push(path.join(dir, entry.name));
    }
  }
  return found;
}

// The text of the call starting at `jwt.verify(`, up to its matching ")".
function callText(source, start) {
  let depth = 0;
  for (let i = source.indexOf('(', start); i < source.length; i++) {
    if (source[i] === '(') { depth++; }
    if (source[i] === ')') { depth--; if (depth === 0) { return source.slice(start, i + 1); } }
  }
  return source.slice(start);
}

function unpinnedCalls() {
  const unpinned = [];
  let total = 0;
  for (const root of ROOTS) {
    for (const file of sourceFiles(path.join(repoRoot, root), [])) {
      const source = fs.readFileSync(file, 'utf8');
      const pattern = /jwt\.verify\(/g;
      let match;
      while ((match = pattern.exec(source)) !== null) {
        const lineStart = source.lastIndexOf('\n', match.index) + 1;
        if (source.slice(lineStart, match.index).trim().startsWith('//')) { continue; }
        total++;
        if (!/algorithms\s*:/.test(callText(source, match.index))) {
          const line = source.slice(0, match.index).split('\n').length;
          unpinned.push(path.relative(repoRoot, file) + ':' + line);
        }
      }
    }
  }
  return { unpinned, total };
}

test('every jwt.verify call pins its algorithms', function() {
  const { unpinned, total } = unpinnedCalls();
  assert.ok(total >= 5, 'the scan should find the known jwt.verify calls, found ' + total);
  assert.deepEqual(unpinned, []);
});
