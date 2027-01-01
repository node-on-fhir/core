// cookbook/scripts/openRpcSnapshot.mjs
//
// The committed RPC snapshot (cookbook/reference/openrpc.json): how it is produced from a
// booted server's rpc.discover, and how the `check` command compares it with a running server.
//
//   RPC_BASE_URL=http://localhost:3100 node cookbook/scripts/openRpcSnapshot.mjs write
//   RPC_BASE_URL=http://localhost:3100 node cookbook/scripts/openRpcSnapshot.mjs check
//   node cookbook/scripts/openRpcSnapshot.mjs import docs/openrpc.json
//
// Exit codes: 0 success; 1 the snapshot is out of date (check), or a write or
// import was refused; 2 usage; 3 the live document could not be fetched;
// 4 an unexpected error.
// `write` and `import` refuse an empty method list, and a list under half the
// size of the existing snapshot unless --force is among the arguments.
//
// `import` normalizes an OpenRPC file already on disk, for when no server is
// booted. It reads the file and never changes it.
//
// The server must be booted with the documented profile:
//   EXTRA_WORKFLOWS="$(node cookbook/scripts/distributionProfile.mjs)" TEST_RUN=true \
//     meteor run --settings settings/settings.honeycomb.tdd.json --port 3100

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const PUBLIC_TITLE = 'NodeOnFHIR (Quantum)';
// The `test` namespace is, like `rpcTest`, registered only on non-production boots.
const INTERNAL_PREFIXES = ['rpcTest.', 'test.'];

// Test fixtures never reach the public snapshot. The prefix check covers a
// server that predates the x-internal flag.
export function isInternal(method) {
  if (method['x-internal'] === true) { return true; }
  return INTERNAL_PREFIXES.some(function(prefix) { return method.name.indexOf(prefix) === 0; });
}

export function normalizeDocument(live) {
  const methods = (live.methods || [])
    .filter(function(m) { return !isInternal(m); })
    .sort(function(a, b) { return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0); });
  return {
    openrpc: live.openrpc,
    info: { title: PUBLIC_TITLE, version: String((live.info && live.info.version) || '0.0.0') },
    methods: methods
  };
}

export function serialize(doc) { return JSON.stringify(doc, null, 2) + '\n'; }

function indexByName(methods) {
  const index = {};
  (methods || []).forEach(function(m) { index[m.name] = JSON.stringify(m); });
  return index;
}

export function diffDocuments(committed, live) {
  const before = indexByName(committed.methods);
  const after = indexByName(live.methods);
  const added = Object.keys(after).filter(function(name) { return before[name] === undefined; }).sort();
  const removed = Object.keys(before).filter(function(name) { return after[name] === undefined; }).sort();
  const changed = Object.keys(after).filter(function(name) { return before[name] !== undefined && before[name] !== after[name]; }).sort();
  const infoChanged = JSON.stringify(committed.info) !== JSON.stringify(live.info) || committed.openrpc !== live.openrpc;
  return { added: added, removed: removed, changed: changed, infoChanged: infoChanged, same: added.length + removed.length + changed.length === 0 && !infoChanged };
}

function paramsAreTyped(method) {
  const schema = (method.params && method.params[0] && method.params[0].schema) || {};
  return schema.properties !== undefined || schema.additionalProperties === false;
}

export function countGaps(doc) {
  const methods = doc.methods || [];
  return {
    methods: methods.length,
    untypedParams: methods.filter(function(m) { return !paramsAreTyped(m); }).length,
    missingResult: methods.filter(function(m) { return Object.keys((m.result && m.result.schema) || {}).length === 0; }).length,
    undeclaredAccess: methods.filter(function(m) { return m['x-auth'] && m['x-auth'].level === 'undeclared'; }).length
  };
}

export function checkRatchet(baseline, counts) {
  const failures = [];
  const improvements = [];
  Object.keys(baseline).filter(function(key) { return typeof baseline[key] === 'number'; }).forEach(function(key) {
    if (!Number.isFinite(counts[key])) {
      failures.push(key + ' is in the baseline but the tool does not produce a count by that name: fix the key in cookbook/reference/openrpc-ratchet.json');
    } else if (counts[key] > baseline[key]) {
      failures.push(key + ' rose from ' + baseline[key] + ' to ' + counts[key] + ': describe the new methods instead of raising the baseline');
    } else if (counts[key] < baseline[key]) {
      improvements.push(key + ' fell from ' + baseline[key] + ' to ' + counts[key] + ': lower it in cookbook/reference/openrpc-ratchet.json');
    }
  });
  return { failures: failures, improvements: improvements };
}

export class LiveFetchError extends Error {}

export async function fetchLiveDocument(baseUrl, fetchImpl) {
  const doFetch = fetchImpl || fetch;
  const url = baseUrl + '/api/rpc';
  let response;
  try {
    response = await doFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'rpc.discover', params: {} }),
      signal: AbortSignal.timeout(30000)
    });
  } catch (error) {
    throw new LiveFetchError('could not reach ' + baseUrl + ': ' + error.message);
  }
  if (!response.ok) { throw new LiveFetchError(url + ' answered HTTP ' + response.status); }
  let body;
  try {
    body = await response.json();
  } catch (error) {
    throw new LiveFetchError('the response from ' + url + ' is not JSON: ' + error.message);
  }
  if (body === null || typeof body !== 'object') { throw new LiveFetchError('the response from ' + url + ' is not a JSON object'); }
  if (body.error) { throw new LiveFetchError('rpc.discover failed at ' + url + ': ' + body.error.code + ' ' + body.error.message); }
  if (!body.result || !Array.isArray(body.result.methods)) { throw new LiveFetchError('rpc.discover at ' + url + ' returned no methods array'); }
  if (typeof body.result.openrpc !== 'string' || body.result.openrpc === '') { throw new LiveFetchError('rpc.discover at ' + url + ' returned no openrpc version'); }
  return body.result;
}

// Whether a freshly built snapshot may replace the committed one.
export function assessReplacement(existingCount, newCount, force) {
  if (newCount === 0) {
    return { ok: false, reason: 'the new method list is empty; refusing to overwrite the snapshot (--force does not override this)' };
  }
  if (existingCount > 0 && newCount * 2 < existingCount && !force) {
    return { ok: false, reason: 'the new method list has ' + newCount + ' methods against ' + existingCount + ' in the snapshot (under half); pass --force if that is intended' };
  }
  return { ok: true, reason: '' };
}

function existingMethodCount(snapshotPath) {
  if (!fs.existsSync(snapshotPath)) { return 0; }
  return (JSON.parse(fs.readFileSync(snapshotPath, 'utf8')).methods || []).length;
}

function writeSnapshot(snapshotPath, doc, force) {
  const verdict = assessReplacement(existingMethodCount(snapshotPath), doc.methods.length, force);
  if (!verdict.ok) {
    console.error('not written: ' + verdict.reason);
    process.exit(1);
  }
  fs.mkdirSync(path.dirname(snapshotPath), { recursive: true });
  fs.writeFileSync(snapshotPath, serialize(doc));
}

async function main() {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const snapshotPath = path.join(repoRoot, 'cookbook', 'reference', 'openrpc.json');
  const baseUrl = process.env.RPC_BASE_URL || 'http://localhost:3000';
  const force = process.argv.slice(2).indexOf('--force') !== -1;
  const args = process.argv.slice(2).filter(function(arg) { return arg !== '--force'; });
  const command = args[0];
  if (command !== 'write' && command !== 'check' && command !== 'import') {
    console.error('usage: node cookbook/scripts/openRpcSnapshot.mjs write|check|import <file> [--force]');
    console.error('exit codes: 0 ok; 1 stale snapshot or refused write; 2 usage; 3 fetch failure; 4 unexpected error');
    process.exit(2);
  }
  if (command === 'import') {
    if (!args[1]) {
      console.error('usage: node cookbook/scripts/openRpcSnapshot.mjs import <file> [--force]');
      process.exit(2);
    }
    const imported = normalizeDocument(JSON.parse(fs.readFileSync(path.resolve(repoRoot, args[1]), 'utf8')));
    writeSnapshot(snapshotPath, imported, force);
    console.log('wrote cookbook/reference/openrpc.json from ' + args[1], countGaps(imported));
    return;
  }
  let fetched;
  try {
    fetched = await fetchLiveDocument(baseUrl);
  } catch (error) {
    if (error instanceof LiveFetchError) {
      console.error(error.message);
      process.exit(3);
    }
    throw error;
  }
  const live = normalizeDocument(fetched);
  const counts = countGaps(live);
  if (command === 'write') {
    writeSnapshot(snapshotPath, live, force);
    console.log('wrote cookbook/reference/openrpc.json from ' + baseUrl, counts);
    return;
  }
  const committed = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
  const diff = diffDocuments(committed, live);
  if (diff.same) {
    console.log('cookbook/reference/openrpc.json matches the live registry', counts);
    return;
  }
  console.error('cookbook/reference/openrpc.json is out of date.');
  if (diff.added.length > 0) { console.error('  not in the snapshot (' + diff.added.length + '): ' + diff.added.join(', ')); }
  if (diff.removed.length > 0) { console.error('  no longer registered (' + diff.removed.length + '): ' + diff.removed.join(', ')); }
  if (diff.changed.length > 0) { console.error('  changed (' + diff.changed.length + '): ' + diff.changed.join(', ')); }
  if (diff.infoChanged) { console.error('  info or openrpc version changed'); }
  console.error('Regenerate: boot the documented profile, then run `npm --prefix cookbook run rpc:snapshot && npm --prefix cookbook run rpc:render` and commit the result.');
  process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(function(error) {
    console.error(error.message);
    process.exit(4);
  });
}
