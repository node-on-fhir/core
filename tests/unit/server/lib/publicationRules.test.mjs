// tests/unit/server/lib/publicationRules.test.mjs
//
// What a PHI publication may send to a subscriber (security sweep 2026-12-22, C-2).

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rules = require('../../../../server/lib/publicationRules.js');

const patient = rules.describeCaller({ userId: 'u1', roles: ['user', 'patient'], memberPatientIds: ['pat-1', 'pat-1b'] });
const clinician = rules.describeCaller({ userId: 'u2', roles: ['healthcare practitioner'], practitionerId: 'prac-1' });
const admin = rules.describeCaller({ userId: 'u3', roles: ['admin'] });

test('describeCaller: who has full access', function() {
  assert.equal(patient.fullAccess, false);
  assert.equal(clinician.fullAccess, true);
  assert.equal(admin.fullAccess, true);
  assert.equal(admin.isAdministrator, true);
  assert.equal(clinician.isAdministrator, false);
  const restricted = rules.describeCaller({ userId: 'u2', roles: ['healthcare practitioner'], practitionerFullAccess: false });
  assert.equal(restricted.fullAccess, false, 'a clinician loses full access when practitionerFullAccess is off');
  assert.equal(rules.describeCaller({ userId: 'u3', roles: ['sysadmin'], practitionerFullAccess: false }).fullAccess, true);
  assert.equal(rules.describeCaller(undefined).fullAccess, false);
  assert.deepEqual(rules.describeCaller({ userId: 'u', memberPatientIds: ['', null, 'pat-1', 7] }).memberPatientIds, ['pat-1']);
});

test('patientScope: a patient account is held to its own set whatever it asks for', function() {
  assert.deepEqual(rules.patientScope(patient), { patientIds: ['pat-1', 'pat-1b'] });
  assert.deepEqual(rules.patientScope(patient, 'pat-1b'), { patientIds: ['pat-1b'] });
  assert.deepEqual(rules.patientScope(patient, 'pat-9'), { none: true });
  assert.deepEqual(rules.patientScope(patient, ''), { patientIds: ['pat-1', 'pat-1b'] });
});

test('patientScope: an operator object or other non-string id yields nothing', function() {
  for (const requested of [{ $ne: null }, ['pat-1'], 7, true, { $in: ['pat-9'] }]) {
    assert.deepEqual(rules.patientScope(patient, requested), { none: true }, JSON.stringify(requested));
    assert.deepEqual(rules.patientScope(clinician, requested), { none: true }, JSON.stringify(requested));
  }
});

test('patientScope: full access covers any patient; no account or no set covers none', function() {
  assert.deepEqual(rules.patientScope(clinician), { all: true });
  assert.deepEqual(rules.patientScope(clinician, 'pat-9'), { patientIds: ['pat-9'] });
  assert.deepEqual(rules.patientScope(admin, 'pat-9'), { patientIds: ['pat-9'] });
  assert.deepEqual(rules.patientScope(null, 'pat-1'), { none: true });
  assert.deepEqual(rules.patientScope(rules.describeCaller({ roles: ['admin'] }), 'pat-1'), { none: true }, 'no userId');
  assert.deepEqual(rules.patientScope(rules.describeCaller({ userId: 'u', roles: ['patient'] })), { none: true });
});

test('patientScopeSelector: references in every form, on every patient path', function() {
  const selector = rules.patientScopeSelector({ patientIds: ['pat-1'] });
  assert.deepEqual(selector.$or[0], { 'subject.reference': { $in: ['Patient/pat-1', 'urn:uuid:pat-1', 'pat-1'] } });
  assert.deepEqual(selector.$or.map(function(clause) { return Object.keys(clause)[0]; }), ['subject.reference', 'patient.reference', 'beneficiary.reference', 'for.reference']);
  assert.deepEqual(rules.patientScopeSelector({ patientIds: ['pat-1'] }, { paths: ['subject.reference'] }), { $or: [{ 'subject.reference': { $in: ['Patient/pat-1', 'urn:uuid:pat-1', 'pat-1'] } }] });
  assert.deepEqual(rules.patientScopeSelector({ patientIds: ['pat-1', 'pat-2'] }, { patientCollection: true }), { $or: [{ _id: { $in: ['pat-1', 'pat-2'] } }, { id: { $in: ['pat-1', 'pat-2'] } }] });
});

test('patientScopeSelector: all is unrestricted, everything doubtful matches nothing', function() {
  assert.deepEqual(rules.patientScopeSelector({ all: true }), {});
  for (const scope of [{ none: true }, { patientIds: [] }, { patientIds: ['', null] }, {}, null, undefined]) {
    assert.deepEqual(rules.patientScopeSelector(scope), rules.NOTHING, JSON.stringify(scope));
  }
});

test('andSelectors keeps each selector\'s own $or', function() {
  const scope = rules.patientScopeSelector({ patientIds: ['pat-1'] });
  const filter = { $or: [{ status: 'active' }, { status: 'on-hold' }] };
  assert.deepEqual(rules.andSelectors(filter, scope), { $and: [filter, scope] });
  assert.deepEqual(rules.andSelectors({}, scope), scope);
  assert.deepEqual(rules.andSelectors({ status: 'active' }, {}), { status: 'active' });
  assert.deepEqual(rules.andSelectors(), {});
  assert.deepEqual(rules.andSelectors({ a: 1 }, rules.NOTHING), { $and: [{ a: 1 }, rules.NOTHING] });
});

test('clampLimit never returns 0 or more than the maximum', function() {
  assert.equal(rules.clampLimit(25, 100, 1000), 25);
  assert.equal(rules.clampLimit(5000, 100, 1000), 1000);
  for (const value of [0, -5, 1.5, '0', 'all', null, undefined, {}, [], true, NaN, Infinity]) {
    assert.equal(rules.clampLimit(value, 100, 1000), 100, String(value));
  }
  assert.equal(rules.clampLimit(undefined, 5000, 1000), 1000, 'the fallback is capped too');
});

test('safeFindOptions rebuilds limit and sort and drops everything else', function() {
  const options = rules.safeFindOptions({ limit: 0, skip: 10, fields: { name: 1 }, hint: 'x', sort: { 'meta.lastUpdated': -1, '$where': 1, 'name': 'asc', '_id': 1 } }, { limit: 100, maxLimit: 500 });
  assert.deepEqual(options, { limit: 100, sort: { 'meta.lastUpdated': -1, '_id': 1 } });
  assert.deepEqual(rules.safeFindOptions(undefined, { limit: 50, sort: { sent: -1 } }), { limit: 50, sort: { sent: -1 } });
  assert.deepEqual(rules.safeFindOptions({ limit: 99999 }, { limit: 50, maxLimit: 200 }), { limit: 200 });
  assert.deepEqual(rules.safeFindOptions({ sort: [['name', 1]] }), { limit: 1000 });
});

test('isSafeClientQuery lets comparison operators through and nothing that runs code', function() {
  assert.equal(rules.isSafeClientQuery({}), true);
  assert.equal(rules.isSafeClientQuery({ $or: [{ 'name.text': { $regex: 'smi', $options: 'i' } }, { _id: 'abc' }] }), true);
  assert.equal(rules.isSafeClientQuery({ 'identifier.value': { $in: ['a', 'b'] }, active: true, birthDate: { $gte: '1990-01-01' } }), true);
  for (const query of [
    { $where: 'true' }, { $expr: { $eq: [1, 1] } }, { a: { $function: {} } }, { $or: [{ $where: 'sleep(1000)' }] },
    { $jsonSchema: {} }, { $text: { $search: 'x' } }, { $nor: [{}] }, { a: { $not: {} } }, { '__proto__.x': 1 },
    { 'constructor.prototype': 1 }, { 'a b': 1 }, { '': 1 }
  ]) {
    assert.equal(rules.isSafeClientQuery(query), false, JSON.stringify(query));
  }
  let deep = { a: 1 };
  for (let i = 0; i < 12; i++) { deep = { $and: [deep] }; }
  assert.equal(rules.isSafeClientQuery(deep), false, 'nesting is bounded');
  assert.equal(rules.isSafeClientQuery(function() {}), false);
});

test('pickEqualityFilters takes named plain values only', function() {
  assert.deepEqual(rules.pickEqualityFilters({ action: 'R', type: { $ne: null }, $where: 'true', outcome: 0, other: 'x' }, ['action', 'type', 'outcome']), { action: 'R', outcome: 0 });
  assert.deepEqual(rules.pickEqualityFilters(null, ['action']), {});
  assert.deepEqual(rules.pickEqualityFilters([{ action: 'R' }], ['action']), {});
});

test('isProductionDeployment: any one signal is enough', function() {
  assert.equal(rules.isProductionDeployment({ meteorIsProduction: true }), true);
  assert.equal(rules.isProductionDeployment({ nodeEnv: 'production' }), true);
  assert.equal(rules.isProductionDeployment({ settingsEnvironment: 'production' }), true);
  assert.equal(rules.isProductionDeployment({ meteorIsProduction: false, nodeEnv: 'test', settingsEnvironment: 'development' }), false);
  assert.equal(rules.isProductionDeployment({}), false);
  assert.equal(rules.isProductionDeployment(undefined), false);
});

test('autopublish: on in development and test, never in production unless an open sandbox is declared', function() {
  const dev = { isProduction: false, isDevelopment: true };
  assert.equal(rules.autopublishEnabled(Object.assign({ settingsFlag: true }, dev)), true);
  assert.equal(rules.autopublishEnabled(Object.assign({ environmentFlag: true }, dev)), true);
  assert.equal(rules.autopublishEnabled(Object.assign({}, dev)), false, 'nothing asked for it');
  assert.equal(rules.autopublishEnabled({ settingsFlag: true, isProduction: false, isDevelopment: false }), false, 'the settings flag needs development');
  assert.equal(rules.autopublishEnabled({ environmentFlag: true, isProduction: false, isDevelopment: false }), true, 'the environment flag also covers test');

  const production = { isProduction: true, isDevelopment: false };
  assert.equal(rules.autopublishEnabled(Object.assign({ settingsFlag: true }, production)), false);
  assert.equal(rules.autopublishEnabled(Object.assign({ environmentFlag: true }, production)), false, 'ENABLE_AUTOPUBLISH does not open production');
  assert.equal(rules.autopublishEnabled({ settingsFlag: true, environmentFlag: true, isDevelopment: true, isProduction: true }), false, 'production wins over a development signal');
  assert.equal(rules.autopublishEnabled(Object.assign({ environmentFlag: true, openSandbox: true }, production)), true);
  assert.equal(rules.autopublishEnabled(Object.assign({ openSandbox: true }, production)), false, 'a sandbox still has to ask for it');
  assert.equal(rules.autopublishEnabled(undefined), false);
});
