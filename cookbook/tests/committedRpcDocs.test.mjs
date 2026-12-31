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

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const snapshotText = fs.readFileSync(path.join(repoRoot, 'cookbook', 'reference', 'openrpc.json'), 'utf8');
const snapshot = JSON.parse(snapshotText);
const legacy = JSON.parse(fs.readFileSync(path.join(repoRoot, 'cookbook', 'reference', 'legacyMethodFiles.json'), 'utf8'));
const pagesDir = path.join(repoRoot, 'cookbook', 'reference', 'rpc');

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

test('snapshot and rendered pages contain no private identifiers', function() {
  assert.deepEqual(findPrivateIdentifiers(snapshotText), []);
  fs.readdirSync(pagesDir).forEach(function(file) {
    assert.deepEqual(findPrivateIdentifiers(fs.readFileSync(path.join(pagesDir, file), 'utf8')), [], file);
  });
});

test('ratchet: undocumented counts may only go down', function() {
  const baseline = JSON.parse(fs.readFileSync(path.join(repoRoot, 'cookbook', 'reference', 'openrpc-ratchet.json'), 'utf8'));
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
