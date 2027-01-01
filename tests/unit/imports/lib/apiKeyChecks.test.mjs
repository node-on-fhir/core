// tests/unit/imports/lib/apiKeyChecks.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHECK_STATES, CHECK_STATE_LABELS, isCheckableProvider, buildKeyCheckRequest, stateForOutcome
} from '../../../../imports/lib/apiKeyChecks.js';

const CHECKABLE = ['anthropic', 'openai', 'google', 'xai', 'umls'];
const SAMPLE = 'not-a-real-value';

test('the five built-in services are checkable; Maps, custom and unknown are not', function() {
  CHECKABLE.forEach(function(provider) { assert.equal(isCheckableProvider(provider), true, provider); });
  for (const provider of ['googleMaps', 'custom', 'mistral', '', undefined, null, 7, 'constructor', 'toString']) {
    assert.equal(isCheckableProvider(provider), false, String(provider));
  }
});

test('every check is a GET over https to a fixed address', function() {
  CHECKABLE.forEach(function(provider) {
    const request = buildKeyCheckRequest(provider, SAMPLE);
    assert.equal(request.method, 'GET', provider);
    assert.match(request.url, /^https:\/\/[a-z0-9.-]+\//, provider);
  });
});

test('the key is never part of the address', function() {
  CHECKABLE.forEach(function(provider) {
    const request = buildKeyCheckRequest(provider, SAMPLE);
    assert.equal(request.url.includes(SAMPLE), false, provider);
    assert.equal(request.url.includes('?'), false, provider);
  });
});

test('each service gets the key in the header it expects', function() {
  assert.deepEqual(buildKeyCheckRequest('anthropic', SAMPLE), {
    method: 'GET',
    url: 'https://api.anthropic.com/v1/models',
    headers: { 'x-api-key': SAMPLE, 'anthropic-version': '2023-06-01' }
  });
  assert.deepEqual(buildKeyCheckRequest('openai', SAMPLE), {
    method: 'GET', url: 'https://api.openai.com/v1/models', headers: { Authorization: 'Bearer ' + SAMPLE }
  });
  assert.deepEqual(buildKeyCheckRequest('google', SAMPLE), {
    method: 'GET', url: 'https://generativelanguage.googleapis.com/v1beta/models', headers: { 'x-goog-api-key': SAMPLE }
  });
  assert.deepEqual(buildKeyCheckRequest('xai', SAMPLE), {
    method: 'GET', url: 'https://api.grok.com/v1/models', headers: { Authorization: 'Bearer ' + SAMPLE }
  });
  assert.deepEqual(buildKeyCheckRequest('umls', SAMPLE), {
    method: 'GET',
    url: 'https://cts.nlm.nih.gov/fhir/ValueSet/2.16.840.1.114222.4.11.1066',
    headers: { Authorization: 'Basic ' + Buffer.from('apikey:' + SAMPLE).toString('base64'), Accept: 'application/fhir+json' }
  });
});

test('surrounding whitespace is trimmed off the key', function() {
  assert.equal(buildKeyCheckRequest('openai', '  ' + SAMPLE + '\n').headers.Authorization, 'Bearer ' + SAMPLE);
});

test('no request is built without a key or for an uncheckable service', function() {
  for (const key of ['', '   ', undefined, null, 42]) {
    assert.equal(buildKeyCheckRequest('openai', key), null, JSON.stringify(key));
  }
  assert.equal(buildKeyCheckRequest('googleMaps', SAMPLE), null);
  assert.equal(buildKeyCheckRequest('custom', SAMPLE), null);
});

test('a 2xx answer means the key is active', function() {
  CHECKABLE.forEach(function(provider) {
    assert.equal(stateForOutcome(provider, { status: 200 }), 'active', provider);
    assert.equal(stateForOutcome(provider, { status: 204 }), 'active', provider);
  });
});

test('401 and 403 mean the key was refused', function() {
  CHECKABLE.forEach(function(provider) {
    assert.equal(stateForOutcome(provider, { status: 401 }), 'rejected', provider);
    assert.equal(stateForOutcome(provider, { status: 403 }), 'rejected', provider);
  });
});

test('a 400 is a refusal only where the service documents it as one', function() {
  assert.equal(stateForOutcome('xai', { status: 400 }), 'rejected');
  for (const provider of ['anthropic', 'openai', 'google', 'umls']) {
    assert.equal(stateForOutcome(provider, { status: 400 }), 'inconclusive', provider);
  }
});

test('429 means recognised but limited', function() {
  CHECKABLE.forEach(function(provider) { assert.equal(stateForOutcome(provider, { status: 429 }), 'limited', provider); });
});

test('other client errors are inconclusive, not a verdict on the key', function() {
  for (const status of [402, 404, 405, 409, 418]) {
    assert.equal(stateForOutcome('anthropic', { status: status }), 'inconclusive', String(status));
  }
});

test('redirects, server errors, timeouts and network errors are no answer', function() {
  for (const status of [301, 302, 307, 500, 502, 503, 504]) {
    assert.equal(stateForOutcome('openai', { status: status }), 'unreachable', String(status));
  }
  for (const outcome of [{ error: new Error('ECONNREFUSED') }, { error: 'AbortError' }, {}, undefined, null, { status: '200' }]) {
    assert.equal(stateForOutcome('openai', outcome), 'unreachable', JSON.stringify(outcome));
  }
});

test('an uncheckable service is unsupported whatever the outcome', function() {
  assert.equal(stateForOutcome('googleMaps', { status: 200 }), 'unsupported');
  assert.equal(stateForOutcome('custom', { status: 401 }), 'unsupported');
  assert.equal(stateForOutcome(undefined, { status: 200 }), 'unsupported');
});

test('every state has a label, and every result is a known state', function() {
  CHECK_STATES.forEach(function(state) { assert.ok(CHECK_STATE_LABELS[state], state); });
  for (const status of [200, 400, 401, 404, 429, 302, 500]) {
    assert.ok(CHECK_STATES.includes(stateForOutcome('xai', { status: status })));
  }
});
