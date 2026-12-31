// cookbook/tests/committedRpcDocs.test.mjs
//
// Guards on the COMMITTED RPC documentation. No server needed: these read
// cookbook/reference/openrpc.json and cookbook/reference/rpc/ from the checkout. `npm --prefix cookbook run rpc:check` separately compares the snapshot with a live registry.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PUBLIC_TITLE, isInternal, countGaps, checkRatchet, normalizeDocument, serialize } from '../scripts/openRpcSnapshot.mjs';
import { renderAll, filterLegacyMethodFiles } from '../scripts/renderRpcReference.mjs';
import { findPrivateIdentifiers } from '../scripts/publicSurface.mjs';

const cookbookRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const snapshotText = fs.readFileSync(path.join(cookbookRoot, 'reference', 'openrpc.json'), 'utf8');
const snapshot = JSON.parse(snapshotText);
const legacy = JSON.parse(fs.readFileSync(path.join(cookbookRoot, 'reference', 'legacyMethodFiles.json'), 'utf8'));
const pagesDir = path.join(cookbookRoot, 'reference', 'rpc');

test('snapshot carries the public product title', function() {
  assert.equal(snapshot.info.title, PUBLIC_TITLE);
});

test('snapshot contains no test fixtures', function() {
  const internal = snapshot.methods.filter(isInternal).map(function(m) { return m.name; });
  assert.deepEqual(internal, [], 'fixture methods must be stripped: regenerate with npm --prefix cookbook run rpc:snapshot');
});

test('snapshot is in normalized form (sorted, canonical serialization)', function() {
  assert.equal(snapshotText, serialize(normalizeDocument(snapshot)), 'cookbook/reference/openrpc.json was edited by hand or written by another tool');
});

function listFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).reduce(function(all, entry) {
    const full = path.join(dir, entry.name);
    return all.concat(entry.isDirectory() ? listFiles(full) : [full]);
  }, []);
}

test('the published reference, recipes and README contain no private identifiers', function() {
  const files = listFiles(path.join(cookbookRoot, 'reference')).concat(listFiles(path.join(cookbookRoot, 'recipes')), [path.join(cookbookRoot, 'README.md')]);
  assert.ok(files.length > 0, 'no files found to scan');
  files.forEach(function(file) {
    assert.deepEqual(findPrivateIdentifiers(fs.readFileSync(file, 'utf8')), [], path.relative(cookbookRoot, file));
  });
});

test('ratchet: undocumented counts may only go down', function() {
  const baseline = JSON.parse(fs.readFileSync(path.join(cookbookRoot, 'reference', 'openrpc-ratchet.json'), 'utf8'));
  const verdict = checkRatchet(baseline, countGaps(snapshot));
  assert.deepEqual(verdict.failures, []);
  assert.deepEqual(verdict.improvements, [], 'a count fell: lower cookbook/reference/openrpc-ratchet.json to match');
});

test('rendered pages match the snapshot', function() {
  const expected = renderAll(snapshot, legacy.files);
  const actualFiles = fs.readdirSync(pagesDir).filter(function(file) { return file.slice(-3) === '.md'; }).sort();
  assert.deepEqual(actualFiles, Object.keys(expected).sort(), 'page list differs: run npm --prefix cookbook run rpc:render');
  actualFiles.forEach(function(file) {
    assert.equal(fs.readFileSync(path.join(pagesDir, file), 'utf8'), expected[file], file + ' is stale: run npm --prefix cookbook run rpc:render');
  });
});

test('legacy method list is sorted, and holds none of the excluded files', function() {
  assert.deepEqual(legacy.files, legacy.files.slice().sort());
  assert.deepEqual(filterLegacyMethodFiles(legacy.files), legacy.files);
});
