// tests/unit/server/lib/consentGrants.test.mjs
//
//   node --test tests/unit/server/lib/consentGrants.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { consentToGrant, LABEL_CODES } = require('../../../../server/lib/consentGrants.js');

function consent(nested, extra) {
  return Object.assign({
    resourceType: 'Consent', id: 'c1', status: 'active',
    category: [{ coding: [{ code: 'IDSCL' }] }],
    provision: { type: 'deny', provision: nested === undefined ? [] : [nested] }
  }, extra || {});
}
const providerPatient = {
  type: 'permit',
  actor: [{ role: { coding: [{ code: 'PROV', display: 'healthcare provider' }] } }],
  action: [{ coding: [{ code: 'access' }, { code: 'correct' }] }],
  securityLabel: [{ code: 'N', display: 'normal' }],
  class: [{ code: 'Patient' }]
};

test('a seeded-shape consent becomes one grant', function() {
  assert.deepEqual(consentToGrant(consent(providerPatient)), {
    ok: true,
    grant: { id: 'c1', role: 'healthcare provider', resource: 'Patient', action: ['access', 'correct'], attributes: ['*'], maxConfidentiality: 'N' }
  });
});

test('the label is read from securityLabel and from the older securityLevel shape', function() {
  const olderShape = Object.assign({}, providerPatient);
  delete olderShape.securityLabel;
  olderShape.securityLevel = [{ coding: [{ code: 'R', display: 'restricted' }] }];
  assert.equal(consentToGrant(consent(olderShape)).grant.maxConfidentiality, 'R');
  const byDisplay = Object.assign({}, providerPatient, { securityLabel: [{ display: 'Very Restricted' }] });
  assert.equal(consentToGrant(consent(byDisplay)).grant.maxConfidentiality, 'V');
});

test('several labels mean up to the highest', function() {
  const two = Object.assign({}, providerPatient, { securityLabel: [{ code: 'U' }, { code: 'N' }] });
  assert.equal(consentToGrant(consent(two)).grant.maxConfidentiality, 'N');
});

test('no label stated is no limit from the consent', function() {
  const none = Object.assign({}, providerPatient);
  delete none.securityLabel;
  assert.equal(consentToGrant(consent(none)).grant.maxConfidentiality, null);
});

test('an unknown label is a problem, not a silent grant', function() {
  const odd = Object.assign({}, providerPatient, { securityLabel: [{ code: 'TOPSECRET' }] });
  const result = consentToGrant(consent(odd));
  assert.equal(result.ok, false);
  assert.match(result.problem, /label/);
});

test('provision may be an array', function() {
  const asArray = consent(providerPatient);
  asArray.provision = [asArray.provision];
  assert.equal(consentToGrant(asArray).ok, true);
});

test('action defaults to access', function() {
  const noAction = Object.assign({}, providerPatient);
  delete noAction.action;
  assert.deepEqual(consentToGrant(consent(noAction)).grant.action, ['access']);
});

test('malformed consents are reported', function() {
  assert.match(consentToGrant(consent()).problem, /nested provision/);
  assert.match(consentToGrant(consent(Object.assign({}, providerPatient, { type: 'deny' }))).problem, /permit/);
  assert.match(consentToGrant(consent(Object.assign({}, providerPatient, { actor: [] }))).problem, /role/);
  assert.match(consentToGrant(consent(Object.assign({}, providerPatient, { class: [] }))).problem, /resource type/);
  assert.match(consentToGrant(consent(Object.assign({}, providerPatient, { class: [{ code: 'patient$' }] }))).problem, /resource type/);
  assert.match(consentToGrant(consent(providerPatient, { status: 'inactive' })).problem, /active/);
  assert.match(consentToGrant(consent(providerPatient, { resourceType: 'Patient' })).problem, /Consent/);
  assert.match(consentToGrant(consent(providerPatient, { id: '' })).problem, /id/);
  assert.equal(consentToGrant(null).ok, false);
});

test('more than one nested provision or class is refused: one consent, one grant', function() {
  const twoNested = consent(providerPatient);
  twoNested.provision.provision.push(providerPatient);
  assert.match(consentToGrant(twoNested).problem, /one nested provision/);
  const twoClasses = Object.assign({}, providerPatient, { class: [{ code: 'Patient' }, { code: 'Observation' }] });
  assert.match(consentToGrant(consent(twoClasses)).problem, /one resource type/);
});

test('label codes are the HL7 confidentiality scale in order', function() {
  assert.deepEqual(LABEL_CODES, ['U', 'L', 'M', 'N', 'R', 'V']);
});

// ---- Fix round 1: refuse what cannot be read ----

function withNested(changes) {
  return consent(Object.assign({}, providerPatient, changes));
}
function withLabel(coding) {
  return withNested({ securityLabel: [coding] });
}
function assertProblem(result, pattern) {
  assert.equal(result.ok, false);
  assert.equal(result.grant, undefined);
  if (pattern) {
    assert.match(result.problem, pattern);
  }
}

test('display names that are Object.prototype keys are not labels', function() {
  ['constructor', '__proto__', 'toString', 'hasOwnProperty'].forEach(function(name) {
    assertProblem(consentToGrant(withLabel({ display: name })), /label/);
  });
});

test('a code decides; the display is no fallback for an unreadable code', function() {
  assertProblem(consentToGrant(withLabel({ code: 'TOPSECRET', display: 'normal' })), /label/);
  assertProblem(consentToGrant(withLabel({ code: 'N', display: 'restricted' })), /label/);
  assert.equal(consentToGrant(withLabel({ code: 'N', display: 'normal' })).grant.maxConfidentiality, 'N');
  assert.equal(consentToGrant(withLabel({ code: 'n' })).grant.maxConfidentiality, 'N');
  assert.equal(consentToGrant(withLabel({ display: 'Normal' })).grant.maxConfidentiality, 'N');
  assertProblem(consentToGrant(withLabel('R')), /label/);
  assertProblem(consentToGrant(withLabel(null)), /label/);
});

test('malformed label containers are problems, empty arrays are no label', function() {
  assertProblem(consentToGrant(withNested({ securityLabel: { code: 'R' } })), /label/);
  assertProblem(consentToGrant(withNested({ securityLabel: 'R' })), /label/);
  const level = function(securityLevel) {
    const nested = Object.assign({}, providerPatient, { securityLevel: securityLevel });
    delete nested.securityLabel;
    return consent(nested);
  };
  assertProblem(consentToGrant(level({ coding: [{ code: 'R' }] })), /label/);
  assertProblem(consentToGrant(level([{ coding: { code: 'R' } }])), /label/);
  assertProblem(consentToGrant(level([{}])), /label/);
  assertProblem(consentToGrant(level(['R'])), /label/);
  assert.equal(consentToGrant(level([])).grant.maxConfidentiality, null);
  assert.equal(consentToGrant(withNested({ securityLabel: [] })).grant.maxConfidentiality, null);
});

test('elements that narrow the nested provision are refused, naming the key', function() {
  const values = {
    period: { start: '2026-01-01' }, dataPeriod: { start: '2026-01-01' },
    purpose: [{ code: 'TREAT' }], data: [{ meaning: 'related' }],
    code: [{ coding: [{ code: 'x' }] }], provision: [{ type: 'deny' }]
  };
  Object.keys(values).forEach(function(key) {
    const change = {};
    change[key] = values[key];
    assertProblem(consentToGrant(withNested(change)), new RegExp(key));
  });
  const twoActors = providerPatient.actor.concat(providerPatient.actor);
  assertProblem(consentToGrant(withNested({ actor: twoActors })), /actor/);
});

test('the top-level provision is a bare deny base', function() {
  const keys = {
    period: {}, dataPeriod: {}, purpose: [], data: [], code: [], actor: [],
    action: [], class: [], securityLabel: []
  };
  Object.keys(keys).forEach(function(key) {
    const c = consent(providerPatient);
    c.provision[key] = keys[key];
    assertProblem(consentToGrant(c), new RegExp(key));
  });
  const two = consent(providerPatient);
  two.provision = [two.provision, two.provision];
  assertProblem(consentToGrant(two), /provision/);
});

test('the base must be a deny', function() {
  const c = consent(providerPatient);
  c.provision.type = 'permit';
  assertProblem(consentToGrant(c), /deny/);
  const none = consent(providerPatient);
  delete none.provision.type;
  assertProblem(consentToGrant(none), /deny/);
});

test('actions must be readable codes when stated', function() {
  assertProblem(consentToGrant(withNested({ action: [] })), /action/);
  assertProblem(consentToGrant(withNested({ action: [{ coding: [] }] })), /action/);
  assertProblem(consentToGrant(withNested({ action: [{ coding: [{ code: 'Access' }] }] })), /action/);
  assertProblem(consentToGrant(withNested({ action: [{ coding: [{ code: '$where' }] }] })), /action/);
  assertProblem(consentToGrant(withNested({ action: 'access' })), /action/);
  assertProblem(consentToGrant(withNested({ action: [{ coding: [{ code: 'access' }, {}] }] })), /action/);
  const noAction = Object.assign({}, providerPatient);
  delete noAction.action;
  assert.deepEqual(consentToGrant(consent(noAction)).grant.action, ['access']);
});
