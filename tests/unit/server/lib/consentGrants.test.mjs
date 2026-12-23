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
