// tests/unit/imports/ui/profile/completionModel.test.mjs
//
// The My Profile checklist: the eight core steps, and steps contributed by
// packages.

import test from 'node:test';
import assert from 'node:assert/strict';

import { computeProfileCompletion, evaluateContributedSteps } from '../../../../../imports/ui/profile/completionModel.js';

const CORE_IDS = ['account', 'patient', 'email', 'photo', 'contact', 'linked', 'device', 'consent'];

function ids(completion) {
  return completion.steps.map(function(step) { return step.id; });
}

const LICENSE_STEP = { id: 'license', label: 'Confirm license', weight: 10, after: 'account', to: '/licensing', done: false };

test('with no contributed steps the list and the scores are the core ones', function() {
  const signedOut = computeProfileCompletion({});
  assert.deepEqual(ids(signedOut), CORE_IDS);
  assert.equal(signedOut.score, 0);

  const accountOnly = computeProfileCompletion({ user: { _id: 'u1' } });
  assert.equal(accountOnly.score, 15);

  const everything = computeProfileCompletion({
    user: { _id: 'u1', emails: [{ verified: true }] },
    patient: { photo: [{}], telecom: [{ system: 'phone', value: '555' }], address: [{}] },
    linkedRecords: [{}], devices: [{}], consents: [{}]
  });
  assert.equal(everything.score, 100);
  assert.deepEqual(everything.nextSteps, []);

  assert.deepEqual(ids(computeProfileCompletion({ extraSteps: [] })), CORE_IDS);
  assert.equal(computeProfileCompletion({ user: { _id: 'u1' }, patient: {}, extraSteps: undefined }).score, 40);
});

test('a contributed step sits directly after the step it names', function() {
  const completion = computeProfileCompletion({ user: { _id: 'u1' }, extraSteps: [LICENSE_STEP] });
  assert.deepEqual(ids(completion), ['account', 'license', 'patient', 'email', 'photo', 'contact', 'linked', 'device', 'consent']);
  const license = completion.steps[1];
  assert.equal(license.label, 'Confirm license');
  assert.equal(license.to, '/licensing');
  assert.equal(license.done, false);
  assert.equal(completion.nextSteps[0].id, 'license');
});

test('several steps sharing an anchor keep the order they were given', function() {
  const completion = computeProfileCompletion({
    extraSteps: [
      { id: 'first', label: 'First', weight: 0, after: 'account', done: false },
      { id: 'second', label: 'Second', weight: 0, after: 'account', done: false }
    ]
  });
  assert.deepEqual(ids(completion).slice(0, 4), ['account', 'first', 'second', 'patient']);
});

test('a step with an unknown anchor goes last; one reusing an id is dropped', function() {
  const completion = computeProfileCompletion({
    extraSteps: [
      { id: 'adrift', label: 'Adrift', weight: 0, after: 'nowhere', done: false },
      { id: 'patient', label: 'Impostor', weight: 50, after: 'account', done: true },
      { id: 'adrift', label: 'Adrift again', weight: 0, after: 'nowhere', done: false },
      null
    ]
  });
  assert.deepEqual(ids(completion), CORE_IDS.concat(['adrift']));
  assert.equal(completion.steps[1].label, 'Link a patient record');
  assert.equal(completion.score, 0);
});

test('the score is the done share of the total weight', function() {
  const notDone = computeProfileCompletion({ user: { _id: 'u1' }, extraSteps: [LICENSE_STEP] });
  assert.equal(notDone.score, Math.round((15 / 110) * 100));

  const done = computeProfileCompletion({ user: { _id: 'u1' }, extraSteps: [Object.assign({}, LICENSE_STEP, { done: true })] });
  assert.equal(done.score, Math.round((25 / 110) * 100));

  const weightless = computeProfileCompletion({ user: { _id: 'u1' }, extraSteps: [{ id: 'note', label: 'Note', after: 'account', done: true }] });
  assert.equal(weightless.score, 15);
});

test('evaluateContributedSteps asks each step whether it is done for this user', function() {
  const user = { _id: 'u1', profile: { licensing: { choice: 'free' } } };
  const seen = [];
  const evaluated = evaluateContributedSteps([
    { id: 'license', label: 'Confirm license', weight: 10, after: 'account', to: '/licensing', isDone: function(u) { seen.push(u); return true; } },
    { id: 'truthy', label: 'Truthy is not true', isDone: function() { return 'yes'; } },
    { id: 'nocheck', label: 'No check' }
  ], user);
  assert.deepEqual(seen, [user]);
  assert.deepEqual(evaluated, [
    { id: 'license', label: 'Confirm license', weight: 10, after: 'account', to: '/licensing', done: true },
    { id: 'truthy', label: 'Truthy is not true', weight: 0, after: null, to: null, done: false },
    { id: 'nocheck', label: 'No check', weight: 0, after: null, to: null, done: false }
  ]);
});

test('a step whose check throws is not done, and malformed entries are skipped', function(t) {
  const warnings = [];
  t.mock.method(console, 'warn', function() { warnings.push(Array.from(arguments).join(' ')); });
  const evaluated = evaluateContributedSteps([
    null,
    { label: 'No id', isDone: function() { return true; } },
    { id: 'broken', label: 'Broken', isDone: function() { throw new Error('boom'); } }
  ], {});
  assert.deepEqual(evaluated, [{ id: 'broken', label: 'Broken', weight: 0, after: null, to: null, done: false }]);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /broken/);

  for (const notAList of [undefined, null, 'steps', {}]) {
    assert.deepEqual(evaluateContributedSteps(notAList, {}), []);
  }
});
