// cookbook/tests/openRpcSnapshot.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { PUBLIC_TITLE, isInternal, normalizeDocument, serialize, diffDocuments, countGaps, checkRatchet, fetchLiveDocument, assessReplacement, LiveFetchError } from '../scripts/openRpcSnapshot.mjs';

function method(name, extra) {
  return Object.assign({
    name: name, summary: '', tags: [{ name: name.split('.')[0] }],
    params: [{ name: 'params', required: true, schema: { type: 'object' } }],
    result: { name: 'result', schema: {} }, errors: [],
    'x-streaming': false, 'x-phi': false, 'x-auth': { level: 'undeclared', declared: false }, 'x-internal': false
  }, extra || {});
}
const LIVE = {
  openrpc: '1.3.2',
  info: { title: 'Care Commons', version: '1.2.3' },
  methods: [
    method('pacio.listBeds'),
    method('rpcTest.mintLoginToken', { 'x-internal': true }),
    method('consents.save'),
    method('rpcTest.echo'),
    method('admin.tool', { 'x-internal': true })
  ]
};

test('isInternal: the flag, or the reserved prefix on an older server', function() {
  assert.equal(isInternal(method('a.b', { 'x-internal': true })), true);
  assert.equal(isInternal(method('rpcTest.echo')), true);
  assert.equal(isInternal(method('rpcTesting.real')), false);
  assert.equal(isInternal(method('a.b')), false);
});

test('normalizeDocument strips fixtures, sorts, and fixes the title', function() {
  const doc = normalizeDocument(LIVE);
  assert.equal(doc.info.title, PUBLIC_TITLE);
  assert.equal(doc.info.title, 'NodeOnFHIR (Quantum)');
  assert.equal(doc.info.version, '1.2.3');
  assert.deepEqual(doc.methods.map(function(m) { return m.name; }), ['consents.save', 'pacio.listBeds']);
  assert.equal(LIVE.methods.length, 5);   // input not mutated
});

test('serialize is stable and ends with a newline', function() {
  const text = serialize(normalizeDocument(LIVE));
  assert.equal(text, serialize(normalizeDocument(LIVE)));
  assert.equal(text.slice(-2), '}\n');
  assert.equal(text.indexOf('rpcTest'), -1);
});

test('diffDocuments reports added, removed, changed', function() {
  const committed = normalizeDocument(LIVE);
  const next = normalizeDocument({
    openrpc: '1.3.2', info: LIVE.info,
    methods: [method('pacio.listBeds', { summary: 'List beds' }), method('dicom.upload')]
  });
  const diff = diffDocuments(committed, next);
  assert.deepEqual(diff.added, ['dicom.upload']);
  assert.deepEqual(diff.removed, ['consents.save']);
  assert.deepEqual(diff.changed, ['pacio.listBeds']);
  assert.equal(diff.same, false);
  assert.equal(diffDocuments(committed, normalizeDocument(LIVE)).same, true);
});

test('diffDocuments notices an info change on its own', function() {
  const committed = normalizeDocument(LIVE);
  const bumped = normalizeDocument(Object.assign({}, LIVE, { info: { title: 'x', version: '9.9.9' } }));
  const diff = diffDocuments(committed, bumped);
  assert.equal(diff.infoChanged, true);
  assert.equal(diff.same, false);
});

test('countGaps counts untyped params, missing results, undeclared access', function() {
  const doc = {
    methods: [
      method('a.untyped'),
      method('a.typed', { params: [{ name: 'params', required: true, schema: { type: 'object', properties: { id: { type: 'string' } } } }] }),
      method('a.takesNothing', { params: [{ name: 'params', required: true, schema: { type: 'object', properties: {}, additionalProperties: false } }] }),
      method('a.withResult', { result: { name: 'result', schema: { type: 'boolean' } }, 'x-auth': { level: 'admin', declared: true } })
    ]
  };
  assert.deepEqual(countGaps(doc), { methods: 4, untypedParams: 2, missingResult: 3, undeclaredAccess: 3 });
});

test('checkRatchet fails on growth and notes improvement', function() {
  const baseline = { untypedParams: 10, missingResult: 20, undeclaredAccess: 5 };
  assert.deepEqual(checkRatchet(baseline, { methods: 30, untypedParams: 10, missingResult: 20, undeclaredAccess: 5 }), { failures: [], improvements: [] });
  const worse = checkRatchet(baseline, { methods: 31, untypedParams: 11, missingResult: 20, undeclaredAccess: 5 });
  assert.equal(worse.failures.length, 1);
  assert.match(worse.failures[0], /untypedParams rose from 10 to 11/);
  const better = checkRatchet(baseline, { methods: 30, untypedParams: 10, missingResult: 18, undeclaredAccess: 5 });
  assert.equal(better.failures.length, 0);
  assert.match(better.improvements[0], /missingResult fell from 20 to 18/);
});

test('checkRatchet holds only the counts the baseline names', function() {
  const partial = { _readme: 'text', untypedParams: 10 };
  const verdict = checkRatchet(partial, { methods: 30, untypedParams: 10, missingResult: 999, undeclaredAccess: 999 });
  assert.deepEqual(verdict, { failures: [], improvements: [] });
});

test('checkRatchet: a baseline key the tool does not produce is a failure, not a pass', function() {
  const missing = checkRatchet({ untypedParams: 3, misspeled: 2 }, { untypedParams: 3 });
  assert.equal(missing.failures.length, 1);
  assert.match(missing.failures[0], /misspeled/);
  assert.match(missing.failures[0], /does not produce/);
  const nan = checkRatchet({ methods: 1 }, { methods: NaN });
  assert.equal(nan.failures.length, 1);
  assert.match(nan.failures[0], /methods/);
});

function fakeFetch(response) {
  return async function() { return response; };
}

test('fetchLiveDocument: a network failure names the server', async function() {
  const failing = async function() { throw new Error('connect ECONNREFUSED'); };
  await assert.rejects(fetchLiveDocument('http://localhost:3999', failing), /http:\/\/localhost:3999/);
});

test('fetchLiveDocument: a non-OK status names the status and the URL', async function() {
  const bad = fakeFetch({ ok: false, status: 502, json: async function() { return {}; } });
  await assert.rejects(fetchLiveDocument('http://h:1', bad), function(error) {
    return /502/.test(error.message) && /http:\/\/h:1/.test(error.message);
  });
});

test('fetchLiveDocument: a body that is not JSON is reported with the URL', async function() {
  const html = fakeFetch({ ok: true, status: 200, json: async function() { throw new SyntaxError('Unexpected token <'); } });
  await assert.rejects(fetchLiveDocument('http://h:1', html), function(error) {
    return /not JSON/.test(error.message) && /http:\/\/h:1/.test(error.message);
  });
});

test('fetchLiveDocument: a null or non-object JSON body is a fetch failure naming the URL', async function() {
  for (const value of [null, 42, 'text']) {
    const odd = async function() { return { ok: true, status: 200, json: async function() { return value; } }; };
    await assert.rejects(fetchLiveDocument('http://h:1', odd), function(error) {
      return error instanceof LiveFetchError && /http:\/\/h:1\/api\/rpc/.test(error.message);
    });
  }
});

test('fetchLiveDocument: a result without an openrpc version is a fetch failure', async function() {
  for (const openrpc of [undefined, '', 3]) {
    const noVersion = async function() { return { ok: true, status: 200, json: async function() { return { result: { openrpc: openrpc, methods: [] } }; } }; };
    await assert.rejects(fetchLiveDocument('http://h:1', noVersion), function(error) {
      return error instanceof LiveFetchError && /http:\/\/h:1\/api\/rpc/.test(error.message);
    });
  }
});

test('isInternal: the test namespace is internal, similar names are not', function() {
  assert.equal(isInternal({ name: 'test.removeMeasureBundle' }), true);
  assert.equal(isInternal({ name: 'testing.real' }), false);
  assert.equal(isInternal({ name: 'tests.list' }), false);
});

test('fetchLiveDocument: returns the result when the response is good', async function() {
  const good = fakeFetch({ ok: true, status: 200, json: async function() { return { result: { openrpc: '1.3.2', methods: [] } }; } });
  assert.deepEqual(await fetchLiveDocument('http://h:1', good), { openrpc: '1.3.2', methods: [] });
});

test('assessReplacement: empty is never allowed, even forced', function() {
  assert.equal(assessReplacement(493, 0, false).ok, false);
  assert.equal(assessReplacement(493, 0, true).ok, false);
  assert.equal(assessReplacement(0, 0, true).ok, false);
  assert.equal(typeof assessReplacement(493, 0, false).reason, 'string');
});

test('assessReplacement: a drop below half needs force', function() {
  assert.equal(assessReplacement(100, 49, false).ok, false);
  assert.equal(assessReplacement(100, 49, true).ok, true);
  assert.equal(assessReplacement(100, 50, false).ok, true);
});

test('assessReplacement: a first snapshot is fine', function() {
  assert.equal(assessReplacement(0, 5, false).ok, true);
  assert.equal(assessReplacement(493, 500, false).ok, true);
});
