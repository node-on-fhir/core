// tests/unit/server/lib/writeAuthorization.test.mjs
//
// Who may create, update, patch or delete through the FHIR REST API
// (security sweep 2026-12-22, C-3).

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rules = require('../../../../server/lib/writeAuthorization.js');

const patient = { role: 'patient', userId: 'u1', patientId: 'pat-1' };
const mine = { resourceType: 'Observation', subject: { reference: 'Patient/pat-1' } };
const theirs = { resourceType: 'Observation', subject: { reference: 'Patient/pat-9' } };

function decide(overrides) {
  return rules.authorizeWrite(Object.assign({
    authorizationContext: patient, resourceType: 'Observation', interaction: 'create',
    incomingRecord: mine, practitionerFullAccess: true, roleHasAccess: true
  }, overrides));
}

// ---- compartment ----------------------------------------------------------

test('a record is in the write compartment when it names the caller\'s patient', function() {
  assert.equal(rules.recordInWriteCompartment(mine, patient, 'Observation'), true);
  assert.equal(rules.recordInWriteCompartment({ subject: { reference: 'urn:uuid:pat-1' } }, patient, 'Observation'), true);
  assert.equal(rules.recordInWriteCompartment({ patient: { reference: 'Patient/pat-1' } }, patient, 'Immunization'), true);
  assert.equal(rules.recordInWriteCompartment({ beneficiary: { reference: 'Patient/pat-1' } }, patient, 'Coverage'), true);
  assert.equal(rules.recordInWriteCompartment({ for: { reference: 'Patient/pat-1' } }, patient, 'Task'), true);
});

test('a record that names another patient, or none, is outside it', function() {
  assert.equal(rules.recordInWriteCompartment(theirs, patient, 'Observation'), false);
  assert.equal(rules.recordInWriteCompartment({ code: { text: 'x' } }, patient, 'Observation'), false);
  assert.equal(rules.recordInWriteCompartment({ subject: {} }, patient, 'Observation'), false);
  assert.equal(rules.recordInWriteCompartment({ subject: { display: 'Me' } }, patient, 'Observation'), false);
  assert.equal(rules.recordInWriteCompartment({ subject: { reference: 'Patient/pat-10' } }, patient, 'Observation'), false);
  assert.equal(rules.recordInWriteCompartment({ subject: { reference: 'https://x/Patient/pat-1' } }, patient, 'Observation'), false);
  assert.equal(rules.recordInWriteCompartment(null, patient, 'Observation'), false);
});

test('every patient reference on the record must be the caller\'s own', function() {
  const mixed = { subject: { reference: 'Patient/pat-1' }, patient: { reference: 'Patient/pat-9' } };
  assert.equal(rules.recordInWriteCompartment(mixed, patient, 'Observation'), false);
  const mixedFor = { subject: { reference: 'Patient/pat-1' }, for: { reference: 'Patient/pat-9' } };
  assert.equal(rules.recordInWriteCompartment(mixedFor, patient, 'Task'), false);
  const both = { subject: { reference: 'Patient/pat-1' }, patient: { reference: 'urn:uuid:pat-1' } };
  assert.equal(rules.recordInWriteCompartment(both, patient, 'Observation'), true);
});

test('an unrestricted security label does not open a record for writing', function() {
  const labelled = { subject: { reference: 'Patient/pat-9' }, meta: { security: [{ display: 'unrestricted' }] } };
  assert.equal(rules.recordInWriteCompartment(labelled, patient, 'Observation'), false);
});

test('a Patient resource is in the compartment only when it is the caller\'s patient', function() {
  assert.equal(rules.recordInWriteCompartment({ id: 'pat-1' }, patient, 'Patient'), true);
  assert.equal(rules.recordInWriteCompartment({ id: 'pat-9' }, patient, 'Patient'), false);
  assert.equal(rules.recordInWriteCompartment({ id: 'pat-9', generalPractitioner: [{ reference: 'Practitioner/prac-1' }] }, Object.assign({ practitionerId: 'prac-1' }, patient), 'Patient'), false);
});

test('a caller with no patient has no write compartment', function() {
  for (const context of [{ role: 'patient' }, { role: 'patient', patientId: '' }, { role: 'patient', patientId: null }, null]) {
    assert.equal(rules.recordInWriteCompartment({ subject: { reference: 'Patient/' } }, context, 'Observation'), false);
    assert.equal(rules.recordInWriteCompartment({ subject: { reference: 'Patient/undefined' } }, context, 'Observation'), false);
    assert.equal(rules.recordInWriteCompartment({ id: '' }, context, 'Patient'), false);
  }
});

// ---- scopes ---------------------------------------------------------------

test('write scopes: SMART v1 words and v2 letters', function() {
  const allows = function(scope, interaction) { return rules.writeScopesFor(scope, 'Observation', interaction).length > 0; };
  assert.equal(allows('patient/Observation.write', 'create'), true);
  assert.equal(allows('patient/Observation.*', 'delete'), true);
  assert.equal(allows('patient/*.write', 'update'), true);
  assert.equal(allows('patient/Observation.cruds', 'create'), true);
  assert.equal(allows('patient/Observation.cu', 'update'), true);
  assert.equal(allows('patient/Observation.cu', 'delete'), false);
  assert.equal(allows('patient/Observation.d', 'delete'), true);
  assert.equal(allows('user/*.cruds', 'create'), true);
  assert.equal(allows('system/Observation.c', 'create'), true);
});

test('read scopes, other types and non-resource scopes allow no write', function() {
  const none = function(scope) {
    for (const interaction of ['create', 'update', 'delete']) {
      assert.deepEqual(rules.writeScopesFor(scope, 'Observation', interaction), [], scope + ' ' + interaction);
    }
  };
  none('patient/Observation.read');
  none('patient/Observation.rs');
  none('patient/*.read');
  none('patient/Condition.cruds');
  none('openid fhirUser launch/patient offline_access');
  none('patient/Observation.search');
  none('Observation.write');
  none('');
  none(undefined);
  assert.deepEqual(rules.writeScopesFor('patient/Observation.cruds', 'Observation', 'read'), []);
});

test('a write scope limited by a query grants no write', function() {
  assert.deepEqual(rules.writeScopesFor('patient/Observation.cruds?category=vital-signs', 'Observation', 'create'), []);
  assert.equal(rules.writeScopesFor('patient/Observation.cruds?category=vital-signs patient/Observation.c', 'Observation', 'create').length, 1);
});

test('an OAuth token without a write scope is refused before anything else', function() {
  const token = { role: 'patient', patientId: 'pat-1', isOAuthToken: true, scope: 'patient/Observation.rs' };
  const refused = decide({ authorizationContext: token });
  assert.equal(refused.allowed, false);
  assert.equal(refused.status, 403);
  // not even with access control switched off
  assert.equal(decide({ authorizationContext: token, accessControlDisabled: true }).allowed, false);
});

test('an OAuth token with a write scope still has to stay inside its patient', function() {
  const token = { role: 'patient', patientId: 'pat-1', isOAuthToken: true, scope: 'patient/Observation.cruds' };
  assert.equal(decide({ authorizationContext: token }).allowed, true);
  assert.equal(decide({ authorizationContext: token, incomingRecord: theirs }).allowed, false);
  assert.equal(decide({ authorizationContext: token, resourceType: 'Condition', incomingRecord: { subject: { reference: 'Patient/pat-1' } } }).allowed, false);
  const userScope = { role: 'patient', patientId: 'pat-1', isOAuthToken: true, scope: 'user/*.cruds' };
  assert.equal(decide({ authorizationContext: userScope, incomingRecord: theirs }).allowed, false, 'a user/ scope is not a way out of the compartment');
});

// ---- privilege ------------------------------------------------------------

test('SYSTEM, noauth, clinicians and signed-in administrators are not held to a compartment', function() {
  for (const context of [{ role: 'SYSTEM' }, { role: 'noauth' }, { role: 'healthcare practitioner' }, { role: 'healthcare provider' }, { role: 'patient', isAdmin: true }]) {
    const decision = decide({ authorizationContext: context, incomingRecord: theirs, roleHasAccess: false });
    assert.deepEqual(decision, { allowed: true, via: 'privileged' }, JSON.stringify(context));
  }
});

test('clinicians lose that when practitionerFullAccess is off', function() {
  const clinician = { role: 'healthcare practitioner', patientId: 'pat-1' };
  assert.equal(decide({ authorizationContext: clinician, incomingRecord: theirs, practitionerFullAccess: false }).allowed, false);
  assert.equal(decide({ authorizationContext: clinician, incomingRecord: mine, practitionerFullAccess: false }).allowed, true);
});

test('an OAuth token is never an administrator, and is privileged only through a system write scope', function() {
  const forged = { role: 'patient', patientId: 'pat-1', isOAuthToken: true, isAdmin: true, scope: 'patient/Observation.cruds' };
  assert.equal(decide({ authorizationContext: forged, incomingRecord: theirs }).allowed, false);

  const backend = { role: 'patient', patientId: '', isOAuthToken: true, scope: 'system/Observation.cruds' };
  assert.deepEqual(decide({ authorizationContext: backend, incomingRecord: theirs, roleHasAccess: false }), { allowed: true, via: 'privileged' });
  assert.equal(decide({ authorizationContext: backend, resourceType: 'Condition', incomingRecord: theirs }).allowed, false, 'no scope for Condition');

  const backendReadOnly = { role: 'patient', patientId: '', isOAuthToken: true, scope: 'system/*.rs' };
  assert.equal(decide({ authorizationContext: backendReadOnly, incomingRecord: theirs }).allowed, false);

  // a system READ scope beside a patient WRITE scope does not make the write privileged
  const mixed = { role: 'patient', patientId: 'pat-1', isOAuthToken: true, scope: 'system/*.rs patient/Observation.cruds' };
  assert.equal(decide({ authorizationContext: mixed, incomingRecord: theirs }).allowed, false);
  assert.equal(decide({ authorizationContext: mixed, incomingRecord: mine }).allowed, true);
});

test('isAdministratorRoles reads a user document\'s roles', function() {
  assert.equal(rules.isAdministratorRoles(['user', 'admin']), true);
  assert.equal(rules.isAdministratorRoles([{ _id: 'sysadmin' }]), true);
  for (const roles of [['user'], ['patient'], ['healthcare practitioner'], [], undefined, 'admin', ['Admin']]) {
    assert.equal(rules.isAdministratorRoles(roles), false, JSON.stringify(roles));
  }
});

// ---- the decision ---------------------------------------------------------

test('no caller: 401', function() {
  assert.deepEqual(decide({ authorizationContext: false }).status, 401);
  assert.deepEqual(decide({ authorizationContext: undefined }).status, 401);
});

test('a patient account needs the role\'s access grant for the type', function() {
  assert.equal(decide({ roleHasAccess: false }).allowed, false);
  assert.equal(decide({ roleHasAccess: undefined }).allowed, false);
  assert.equal(decide({ roleHasAccess: 'yes' }).allowed, false);
});

test('create: allowed on the caller\'s patient, refused on another or on none', function() {
  assert.deepEqual(decide({}), { allowed: true, via: 'compartment' });
  assert.equal(decide({ incomingRecord: theirs }).status, 403);
  assert.equal(decide({ incomingRecord: { resourceType: 'Organization', name: 'x' }, resourceType: 'Organization' }).status, 403);
  assert.equal(decide({ incomingRecord: undefined }).status, 403);
});

test('update: the stored record and the resulting record must both be the caller\'s', function() {
  assert.equal(decide({ interaction: 'update', existingRecord: mine, incomingRecord: mine }).allowed, true);
  assert.equal(decide({ interaction: 'update', existingRecord: theirs, incomingRecord: mine }).allowed, false, 'taking over another patient\'s record');
  assert.equal(decide({ interaction: 'update', existingRecord: mine, incomingRecord: theirs }).allowed, false, 'moving a record to another patient');
  assert.equal(decide({ interaction: 'update', existingRecord: null, incomingRecord: mine }).allowed, false);
});

test('delete: only the stored record matters', function() {
  assert.equal(decide({ interaction: 'delete', existingRecord: mine, incomingRecord: undefined }).allowed, true);
  assert.equal(decide({ interaction: 'delete', existingRecord: theirs, incomingRecord: undefined }).allowed, false);
  assert.equal(decide({ interaction: 'delete', existingRecord: null }).allowed, false);
});

test('an unknown interaction is refused', function() {
  for (const interaction of ['read', 'patch', '', undefined]) {
    assert.equal(decide({ interaction: interaction }).allowed, false, String(interaction));
  }
});

test('disabled access control lets a signed-in caller through, but not an unauthenticated one', function() {
  assert.equal(decide({ accessControlDisabled: true, incomingRecord: theirs, roleHasAccess: false }).allowed, true);
  assert.equal(decide({ accessControlDisabled: true, authorizationContext: false }).allowed, false);
});

// ---- patch helpers --------------------------------------------------------

test('forbiddenPatchKeys: identity, type, operators and prototype paths', function() {
  const bad = ['_id', 'id', 'resourceType', '_id.x', '$set', 'meta.$where', 'a.__proto__.b', 'constructor.prototype', 'prototype', '', 'a..b', 7, null];
  assert.deepEqual(rules.forbiddenPatchKeys(bad), bad);
  assert.deepEqual(rules.forbiddenPatchKeys(['status', 'subject.reference', 'code.coding.0.code', 'identifier', 'idea', 'meta.tag']), []);
  assert.deepEqual(rules.forbiddenPatchKeys(undefined), []);
});

test('previewPatch applies dotted paths without changing the stored record', function() {
  const existing = { status: 'final', subject: { reference: 'Patient/pat-1', display: 'Me' } };
  const preview = rules.previewPatch(existing, { status: 'amended', 'subject.reference': 'Patient/pat-9' });
  assert.deepEqual(preview, { status: 'amended', subject: { reference: 'Patient/pat-9', display: 'Me' } });
  assert.equal(existing.subject.reference, 'Patient/pat-1');
  assert.equal(rules.recordInWriteCompartment(preview, patient, 'Observation'), false, 'the preview is what gets authorized');
  assert.equal(rules.recordInWriteCompartment(rules.previewPatch(existing, { status: 'amended' }), patient, 'Observation'), true);
  // adding a second, foreign patient reference is caught too
  assert.equal(rules.recordInWriteCompartment(rules.previewPatch(existing, { 'patient.reference': 'Patient/pat-9' }), patient, 'Observation'), false);
});

test('previewUpdate keeps stored fields the body leaves out', function() {
  const existing = { id: 'o1', status: 'final', subject: { reference: 'Patient/pat-1' } };
  assert.deepEqual(rules.previewUpdate(existing, { status: 'amended' }), { id: 'o1', status: 'amended', subject: { reference: 'Patient/pat-1' } });
  assert.equal(rules.previewUpdate(existing, { subject: { reference: 'Patient/pat-9' } }).subject.reference, 'Patient/pat-9');
  assert.deepEqual(rules.previewUpdate(null, { status: 'final' }), { status: 'final' });
});

// ---- Patient.link ---------------------------------------------------------

test('a caller held to a compartment cannot change Patient.link', function() {
  const own = { id: 'pat-1', name: [{ family: 'Me' }] };
  const linked = { id: 'pat-1', name: [{ family: 'Me' }], link: [{ other: { reference: 'Patient/pat-9' }, type: 'seealso' }] };
  const patientUpdate = function(existing, incoming) {
    return decide({ resourceType: 'Patient', interaction: 'update', existingRecord: existing, incomingRecord: incoming });
  };
  assert.equal(patientUpdate(own, Object.assign({}, own, { name: [{ family: 'Renamed' }] })).allowed, true, 'other fields may change');
  assert.equal(patientUpdate(own, linked).allowed, false, 'adding a link');
  assert.equal(patientUpdate(linked, own).allowed, false, 'removing a link');
  assert.equal(patientUpdate(linked, Object.assign({}, linked, { link: [{ other: { reference: 'Patient/pat-8' }, type: 'seealso' }] })).allowed, false, 'changing a link');
  assert.equal(patientUpdate(linked, Object.assign({}, linked, { name: [{ family: 'Renamed' }] })).allowed, true, 'an untouched link is fine');
  assert.equal(patientUpdate(own, Object.assign({}, own, { link: [] })).allowed, true, 'an empty list is still no links');
  // update-as-create of the caller's own id
  assert.equal(decide({ resourceType: 'Patient', interaction: 'create', incomingRecord: linked }).allowed, false);
  assert.equal(decide({ resourceType: 'Patient', interaction: 'create', incomingRecord: own }).allowed, true);
});

test('privileged writers may change Patient.link; other types are unaffected by the rule', function() {
  const own = { id: 'pat-1' };
  const linked = { id: 'pat-1', link: [{ other: { reference: 'Patient/pat-9' }, type: 'seealso' }] };
  for (const context of [{ role: 'healthcare practitioner' }, { role: 'SYSTEM' }, { role: 'patient', patientId: 'pat-1', isAdmin: true }]) {
    assert.equal(decide({ authorizationContext: context, resourceType: 'Patient', interaction: 'update', existingRecord: own, incomingRecord: linked }).allowed, true);
  }
  const withLinkField = Object.assign({ link: [{ target: 'https://example.org' }] }, mine);
  assert.equal(decide({ interaction: 'update', existingRecord: mine, incomingRecord: withLinkField }).allowed, true);
});
