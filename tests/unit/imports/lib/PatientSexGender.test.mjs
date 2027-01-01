// tests/unit/imports/lib/PatientSexGender.test.mjs
//
// Unit tests for PatientSexGender pluckers and SNOMED CT / DataAbsentReason /
// SFCU code-to-label mappings used by the Patient Header and FhirDehydrator.
//
// Run: npm run test:patient-header-profiles

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  US_CORE_BIRTHSEX_URL,
  US_CORE_SEX_URL,
  US_CORE_INDIVIDUAL_SEX_URL,
  PATIENT_SPCU_URL,
  PATIENT_SEX_FOR_CLINICAL_USE_URL,
  pluckGender,
  pluckBirthSex,
  pluckSexForClinicalUse
} from '../../../../imports/lib/PatientSexGender.js';

test('pluckSexForClinicalUse: maps SNOMED CT codes on us-core-sex valueCode', function() {
  assert.deepEqual(
    pluckSexForClinicalUse({
      extension: [{ url: US_CORE_SEX_URL, valueCode: '184115007' }]
    }),
    { code: '184115007', label: 'Unknown', confirmed: true }
  );

  assert.deepEqual(
    pluckSexForClinicalUse({
      extension: [{ url: US_CORE_SEX_URL, valueCode: '248152002' }]
    }),
    { code: '248152002', label: 'Female', confirmed: true }
  );

  assert.deepEqual(
    pluckSexForClinicalUse({
      extension: [{ url: US_CORE_SEX_URL, valueCode: '248153007' }]
    }),
    { code: '248153007', label: 'Male', confirmed: true }
  );

  assert.deepEqual(
    pluckSexForClinicalUse({
      extension: [{ url: US_CORE_SEX_URL, valueCode: '32570681000036106' }]
    }),
    { code: '32570681000036106', label: 'Indeterminate', confirmed: true }
  );

  assert.deepEqual(
    pluckSexForClinicalUse({
      extension: [{ url: US_CORE_SEX_URL, valueCode: '32570691000036108' }]
    }),
    { code: '32570691000036108', label: 'Intersex', confirmed: true }
  );
});

test('pluckSexForClinicalUse: maps SNOMED CT codes on us-core-individual-sex valueCoding', function() {
  assert.deepEqual(
    pluckSexForClinicalUse({
      extension: [{
        url: US_CORE_INDIVIDUAL_SEX_URL,
        valueCoding: { system: 'http://snomed.info/sct', code: '248152002' }
      }]
    }),
    { code: '248152002', label: 'Female', confirmed: true }
  );

  assert.deepEqual(
    pluckSexForClinicalUse({
      extension: [{
        url: US_CORE_INDIVIDUAL_SEX_URL,
        valueCoding: { system: 'http://snomed.info/sct', code: '184115007', display: 'Patient sex unknown (finding)' }
      }]
    }),
    { code: '184115007', label: 'Unknown', confirmed: true }
  );
});

test('pluckSexForClinicalUse: maps DataAbsentReason, bare codes, SFCU, and complex SPCU extensions', function() {
  assert.deepEqual(
    pluckSexForClinicalUse({
      extension: [{ url: US_CORE_SEX_URL, valueCode: 'asked-declined' }]
    }),
    { code: 'asked-declined', label: 'Asked, Declined', confirmed: true }
  );

  assert.deepEqual(
    pluckSexForClinicalUse({
      extension: [{ url: US_CORE_SEX_URL, valueCode: 'female' }]
    }),
    { code: 'female', label: 'Female', confirmed: true }
  );

  assert.deepEqual(
    pluckSexForClinicalUse({
      extension: [{
        url: US_CORE_SEX_URL,
        valueCodeableConcept: { coding: [{ code: 'female-typical', display: 'female-typical' }] }
      }]
    }),
    { code: 'female-typical', label: 'Female (typical)', confirmed: true }
  );

  assert.deepEqual(
    pluckSexForClinicalUse({
      extension: [{
        url: PATIENT_SPCU_URL,
        extension: [{
          url: 'value',
          valueCodeableConcept: { coding: [{ code: 'male', display: 'Male' }] }
        }]
      }]
    }),
    { code: 'male', label: 'Male', confirmed: true }
  );

  assert.deepEqual(
    pluckSexForClinicalUse({
      extension: [{
        url: PATIENT_SEX_FOR_CLINICAL_USE_URL,
        extension: [{
          url: 'value',
          valueCodeableConcept: { coding: [{ code: 'female' }] }
        }]
      }]
    }),
    { code: 'female', label: 'Female', confirmed: true }
  );
});

test('pluckSexForClinicalUse: handles numeric SNOMED codes and unknown codes gracefully', function() {
  assert.deepEqual(
    pluckSexForClinicalUse({
      extension: [{ url: US_CORE_SEX_URL, valueCode: 184115007 }]
    }),
    { code: '184115007', label: 'Unknown', confirmed: true }
  );

  assert.deepEqual(
    pluckSexForClinicalUse({
      extension: [{
        url: US_CORE_SEX_URL,
        valueCodeableConcept: { coding: [{ code: 'custom-code', display: 'Custom Label' }] }
      }]
    }),
    { code: 'custom-code', label: 'Custom Label', confirmed: true }
  );

  assert.equal(pluckSexForClinicalUse({}), null);
});

test('pluckBirthSex and pluckGender: fall back to SNOMED CT sex descriptions when SNOMED codes appear', function() {
  assert.deepEqual(
    pluckBirthSex({ extension: [{ url: US_CORE_BIRTHSEX_URL, valueCode: '184115007' }] }),
    { code: '184115007', label: 'Unknown', confirmed: true }
  );

  assert.deepEqual(
    pluckBirthSex({ extension: [{ url: US_CORE_BIRTHSEX_URL, valueCode: 'F' }] }),
    { code: 'F', label: 'Female', confirmed: true }
  );

  assert.deepEqual(
    pluckGender({ gender: '248153007' }),
    { code: '248153007', label: 'Male', confirmed: true }
  );

  assert.deepEqual(
    pluckGender({ gender: 'female' }),
    { code: 'female', label: 'Female', confirmed: true }
  );
});
