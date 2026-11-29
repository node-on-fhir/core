// npmPackages/pacio-core/lib/patientFetchRun.test.mjs
// Run: node --test npmPackages/pacio-core/lib/patientFetchRun.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  LAUNCH_NOTE_MAX_AGE_MS,
  IMPORT_RUN_TAG_SYSTEM,
  IMPORT_TYPE_TAG_SYSTEM,
  buildLaunchNote,
  readLaunchNote,
  keepProvenanceTags,
  attachmentSourceFor
} from './patientFetchRun.mjs';

const NOW = 1000000000000;

test('a launch note round-trips for the same launch and account', function() {
  const raw = buildLaunchNote({ state: 's1', patientMongoId: 'p1', userId: 'u1', now: NOW });
  assert.equal(readLaunchNote(raw, { state: 's1', userId: 'u1', now: NOW + 60000 }), 'p1');
});

test('a launch note holds only the id, the launch and the account', function() {
  const note = JSON.parse(buildLaunchNote({ state: 's1', patientMongoId: 'p1', userId: 'u1', now: NOW, name: 'Someone' }));
  assert.deepEqual(Object.keys(note).sort(), ['createdAt', 'patientMongoId', 'state', 'userId']);
});

test('no note is written without a selected patient, launch or account', function() {
  assert.equal(buildLaunchNote({ state: 's1', userId: 'u1' }), null);
  assert.equal(buildLaunchNote({ patientMongoId: 'p1', userId: 'u1' }), null);
  assert.equal(buildLaunchNote({ state: 's1', patientMongoId: 'p1' }), null);
  assert.equal(buildLaunchNote(null), null);
});

test('a note from a different launch is ignored', function() {
  const raw = buildLaunchNote({ state: 's1', patientMongoId: 'p1', userId: 'u1', now: NOW });
  assert.equal(readLaunchNote(raw, { state: 's2', userId: 'u1', now: NOW }), null);
});

test('a note written by a different account is ignored', function() {
  const raw = buildLaunchNote({ state: 's1', patientMongoId: 'p1', userId: 'u1', now: NOW });
  assert.equal(readLaunchNote(raw, { state: 's1', userId: 'u2', now: NOW }), null);
});

test('an expired or future-dated note is ignored', function() {
  const raw = buildLaunchNote({ state: 's1', patientMongoId: 'p1', userId: 'u1', now: NOW });
  assert.equal(readLaunchNote(raw, { state: 's1', userId: 'u1', now: NOW + LAUNCH_NOTE_MAX_AGE_MS + 1 }), null);
  assert.equal(readLaunchNote(raw, { state: 's1', userId: 'u1', now: NOW - 1 }), null);
});

test('garbage in storage is ignored', function() {
  assert.equal(readLaunchNote('not json', { state: 's1', userId: 'u1', now: NOW }), null);
  assert.equal(readLaunchNote('', { state: 's1', userId: 'u1', now: NOW }), null);
  assert.equal(readLaunchNote('{"state":"s1"}', { state: 's1', userId: 'u1', now: NOW }), null);
  assert.equal(readLaunchNote(null, { state: 's1', userId: 'u1', now: NOW }), null);
});

test('an update keeps the run tags the stored record already has', function() {
  const existing = [
    { system: IMPORT_RUN_TAG_SYSTEM, code: 'run-1' },
    { system: IMPORT_TYPE_TAG_SYSTEM, code: 'rest-api' },
    { system: 'http://example.org/other', code: 'dropped' }
  ];
  const incoming = [{ system: 'http://hospital.example/tag', code: 'kept' }];
  assert.deepEqual(keepProvenanceTags(existing, incoming), [
    { system: 'http://hospital.example/tag', code: 'kept' },
    { system: IMPORT_RUN_TAG_SYSTEM, code: 'run-1' },
    { system: IMPORT_TYPE_TAG_SYSTEM, code: 'rest-api' }
  ]);
});

test('keeping run tags does not duplicate one already present or change its input', function() {
  const tag = { system: IMPORT_RUN_TAG_SYSTEM, code: 'run-1' };
  const incoming = [tag];
  assert.deepEqual(keepProvenanceTags([tag], incoming), [tag]);
  assert.equal(incoming.length, 1);
  assert.deepEqual(keepProvenanceTags(undefined, undefined), []);
});

test('the attachment source says how the run found its patient', function() {
  assert.equal(attachmentSourceFor({ linked: true, patientCreated: true }), 'selected');
  assert.equal(attachmentSourceFor({ linked: false, patientCreated: true }), 'payload-created');
  assert.equal(attachmentSourceFor({}), 'unlinked');
  assert.equal(attachmentSourceFor(null), 'unlinked');
});
