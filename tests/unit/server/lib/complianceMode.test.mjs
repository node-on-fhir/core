// tests/unit/server/lib/complianceMode.test.mjs
//
// HIPAA compliance mode: the floor-raising switch separating technical-prod
// (sandbox / Inferno, keeps Synthea + demo tooling) from clinical-prod
// (CareCommons security assessment 2026-12-23: P0-8, P0-2, P0-6).

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const cm = require('../../../../server/lib/complianceMode.js');

const hipaa = { private: { compliance: { hipaaMode: true } } };
const sandbox = {}; // nothing declared — default technical-sandbox posture

test('hipaaModeEnabled: only an explicit true counts', function() {
  assert.equal(cm.hipaaModeEnabled(hipaa), true);
  assert.equal(cm.hipaaModeEnabled(sandbox), false);
  assert.equal(cm.hipaaModeEnabled({ private: { compliance: { hipaaMode: 'yes' } } }), false);
  assert.equal(cm.hipaaModeEnabled(undefined), false);
});

test('syntheaEnabled: feature gate decides outside HIPAA; HIPAA forces off', function() {
  assert.equal(cm.syntheaEnabled({ public: { enableSyntheaDbUtils: true } }), true);
  assert.equal(cm.syntheaEnabled({ public: { enableSyntheaDbUtils: false } }), false);
  assert.equal(cm.syntheaEnabled(sandbox), false);
  // HIPAA mode overrides an enabled feature gate
  assert.equal(cm.syntheaEnabled({ private: { compliance: { hipaaMode: true } }, public: { enableSyntheaDbUtils: true } }), false);
});

test('devToolsAllowed: allowed unless HIPAA mode', function() {
  assert.equal(cm.devToolsAllowed(sandbox), true);
  assert.equal(cm.devToolsAllowed(hipaa), false);
});

test('effectiveUndeclaredAccess: HIPAA forces deny; else passthrough', function() {
  assert.equal(cm.effectiveUndeclaredAccess(hipaa), 'deny');
  assert.equal(cm.effectiveUndeclaredAccess({ private: { rpc: { undeclaredAccess: 'clinician' } } }), 'clinician');
  assert.equal(cm.effectiveUndeclaredAccess(sandbox), undefined);
  // HIPAA wins even over an explicit looser value
  assert.equal(cm.effectiveUndeclaredAccess({ private: { compliance: { hipaaMode: true }, rpc: { undeclaredAccess: 'authenticated' } } }), 'deny');
});

test('patientHardDeleteAllowed: HIPAA forbids; else follows the flag', function() {
  assert.equal(cm.patientHardDeleteAllowed({ public: { defaults: { allowPatientDeletion: true } } }), true);
  assert.equal(cm.patientHardDeleteAllowed({ public: { defaults: { allowPatientDeletion: false } } }), false);
  assert.equal(cm.patientHardDeleteAllowed(sandbox), false);
  assert.equal(cm.patientHardDeleteAllowed({ private: { compliance: { hipaaMode: true } }, public: { defaults: { allowPatientDeletion: true } } }), false);
});

test('effectiveDefaultRoles: HIPAA pins least-privilege; else configured', function() {
  assert.deepEqual(cm.effectiveDefaultRoles(hipaa), ['user', 'patient']);
  assert.deepEqual(
    cm.effectiveDefaultRoles({ private: { accounts: { defaultRole: ['clinician', 'healthcare practitioner'] } } }),
    ['clinician', 'healthcare practitioner']
  );
  // HIPAA ignores a permissive sandbox default
  assert.deepEqual(
    cm.effectiveDefaultRoles({ private: { compliance: { hipaaMode: true }, accounts: { defaultRole: ['clinician'] } } }),
    ['user', 'patient']
  );
});
