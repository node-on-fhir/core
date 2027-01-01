// tests/unit/npmPackages/international-patient-summary/ipsPromptBuilder.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NARRATIVE_FORMATS,
  NARRATIVE_LANGUAGES,
  formatPatientDisplayName,
  calculateAge,
  buildIpsPrompt,
  rehydrateDeidentifiedNarrative
} from '../../../../npmPackages/international-patient-summary/lib/ipsPromptBuilder.js';

const SAMPLE_COMPARTMENT = {
  Patient: {
    resourceType: 'Patient',
    _id: 'pat-1',
    id: 'pat-fhir-1',
    name: [{ given: ['Camila', 'Maria'], family: 'Lopez' }],
    birthDate: '1987-09-12',
    gender: 'female',
    identifier: [{ type: { coding: [{ code: 'MR' }] }, value: 'MRN-998877' }],
    address: [{ city: 'Denver', state: 'CO', country: 'US' }]
  },
  Conditions: [
    {
      resourceType: 'Condition',
      _id: 'cond-1',
      code: { coding: [{ display: 'Essential hypertension' }] },
      clinicalStatus: { coding: [{ code: 'active' }] },
      onsetDateTime: '2021-04-10'
    },
    {
      resourceType: 'Condition',
      _id: 'cond-2',
      code: { text: 'Appendicitis' },
      clinicalStatus: { coding: [{ code: 'resolved' }] },
      onsetDateTime: '2014-06-01'
    }
  ],
  AllergyIntolerances: [
    {
      resourceType: 'AllergyIntolerance',
      _id: 'alg-1',
      code: { coding: [{ display: 'Penicillin' }] },
      criticality: 'high',
      reaction: [{ manifestation: [{ coding: [{ display: 'Anaphylaxis' }] }], severity: 'severe' }]
    }
  ],
  MedicationStatements: [
    {
      resourceType: 'MedicationStatement',
      _id: 'ms-1',
      status: 'active',
      medicationCodeableConcept: { coding: [{ display: 'Lisinopril 10 mg' }] },
      dosage: [{ text: 'Take 1 tablet daily' }]
    }
  ],
  MedicationRequests: [
    {
      resourceType: 'MedicationRequest',
      _id: 'mr-1',
      status: 'active',
      medicationCodeableConcept: { coding: [{ display: 'Lisinopril 10 mg' }] },
      dosageInstruction: [{ text: '10 mg PO daily' }]
    },
    {
      resourceType: 'MedicationRequest',
      _id: 'mr-2',
      status: 'active',
      medicationCodeableConcept: { coding: [{ display: 'Atorvastatin 20 mg' }] },
      dosageInstruction: [{ text: 'Take 1 tablet at bedtime' }],
      authoredOn: '2026-02-15'
    }
  ],
  Immunizations: [
    {
      resourceType: 'Immunization',
      _id: 'imm-1',
      status: 'completed',
      vaccineCode: { coding: [{ display: 'Influenza vaccine' }] },
      occurrenceDateTime: '2025-10-14'
    }
  ],
  Observations: [
    {
      resourceType: 'Observation',
      _id: 'obs-1',
      category: [{ coding: [{ code: 'vital-signs' }] }],
      code: { coding: [{ display: 'Heart rate' }] },
      valueQuantity: { value: 72, unit: 'bpm' },
      effectiveDateTime: '2026-03-01'
    },
    {
      resourceType: 'Observation',
      _id: 'obs-2',
      category: [{ coding: [{ code: 'laboratory' }] }],
      code: { coding: [{ display: 'Hemoglobin A1c' }] },
      valueQuantity: { value: 5.7, unit: '%' },
      interpretation: [{ coding: [{ display: 'Normal' }] }],
      effectiveDateTime: '2026-02-20'
    }
  ],
  Procedures: [
    {
      resourceType: 'Procedure',
      _id: 'proc-1',
      status: 'completed',
      code: { coding: [{ display: 'Appendectomy' }] },
      performedDateTime: '2014-06-02'
    }
  ],
  Devices: [
    {
      resourceType: 'Device',
      _id: 'dev-1',
      status: 'active',
      deviceName: [{ name: "Camila's iPhone" }]
    }
  ]
};

test('narrative formats include clinical prose, IPS headed prose, TOC, and plain language', function() {
  const ids = NARRATIVE_FORMATS.map(function(f) { return f.id; });
  assert.deepEqual(ids, ['clinical', 'structured', 'toc', 'plain']);
  assert.ok(NARRATIVE_LANGUAGES.includes('English'));
  assert.ok(NARRATIVE_LANGUAGES.includes('Spanish'));
});

test('calculateAge accounts for month and day accurately (no off-by-one before birthday)', function() {
  assert.equal(calculateAge('1987-09-12', new Date('2026-09-11T12:00:00Z')), 38);
  assert.equal(calculateAge('1987-09-12', new Date('2026-09-12T12:00:00Z')), 39);
  assert.equal(calculateAge('1987-09-12', new Date('2026-12-31T12:00:00Z')), 39);
  assert.equal(calculateAge('invalid', new Date('2026-12-31T12:00:00Z')), null);
  assert.equal(calculateAge('', new Date('2026-12-31T12:00:00Z')), null);
});

test('buildIpsPrompt merges MedicationRequests + MedicationStatements, partitions Observations, and splits active/past problems', function() {
  const built = buildIpsPrompt(SAMPLE_COMPARTMENT, {
    format: 'structured',
    language: 'English',
    deidentify: false,
    now: new Date('2026-10-01T00:00:00Z')
  });

  assert.equal(built.patientDisplayName, 'Camila Maria Lopez');
  assert.equal(built.resourceCounts.activeProblems, 1);
  assert.equal(built.resourceCounts.pastProblems, 1);
  assert.equal(built.resourceCounts.medications, 2); // Lisinopril deduped + Atorvastatin from MedicationRequest
  assert.equal(built.resourceCounts.allergies, 1);
  assert.equal(built.resourceCounts.immunizations, 1);
  assert.equal(built.resourceCounts.vitalSigns, 1);
  assert.equal(built.resourceCounts.labs, 1);
  assert.equal(built.resourceCounts.procedures, 1);

  assert.ok(built.userPrompt.includes('Atorvastatin 20 mg'));
  assert.ok(built.userPrompt.includes('Penicillin — high criticality, reaction: Anaphylaxis (severe)'));
  assert.ok(built.userPrompt.includes('Hemoglobin A1c: 5.7 % [Normal]'));
  assert.ok(built.userPrompt.includes('Heart rate: 72 bpm'));
  assert.ok(built.userPrompt.includes('Influenza vaccine (2025-10-14)'));
  assert.ok(built.userPrompt.includes('Appendectomy (2014-06-02)'));
  assert.ok(built.userPrompt.includes('Age: 39 years'));
  // Defensive omission-aware system prompt rules are always present
  assert.ok(built.systemPrompt.includes('NEVER assert completeness'));
  assert.ok(built.systemPrompt.includes('source-bounded'));
  assert.ok(built.emptySections.includes('Plan of Care'));
});

test('deidentify mode removes name, MRN, address, exact DOB, and personal device hardware names', function() {
  const built = buildIpsPrompt(SAMPLE_COMPARTMENT, {
    format: 'toc',
    language: 'Spanish',
    deidentify: true,
    now: new Date('2026-10-01T00:00:00Z')
  });

  assert.equal(built.deidentified, true);
  assert.equal(built.userPrompt.includes('Camila'), false);
  assert.equal(built.userPrompt.includes('Lopez'), false);
  assert.equal(built.userPrompt.includes('MRN-998877'), false);
  assert.equal(built.userPrompt.includes('Denver'), false);
  assert.equal(built.userPrompt.includes('1987-09-12'), false);
  assert.ok(built.userPrompt.includes('[PATIENT]'));
  assert.ok(built.userPrompt.includes('Consumer wearable / mobile device'));
  assert.ok(built.systemPrompt.includes('Transitions of Care (TOC)'));
  assert.ok(built.systemPrompt.includes('Spanish'));
});

test('Safe Harbor groups ages >= 90 as 90+ when deidentify is true', function() {
  const elderly = {
    Patient: { name: [{ text: 'Eleanor Vance' }], birthDate: '1932-01-15', gender: 'female' }
  };
  const built = buildIpsPrompt(elderly, { deidentify: true, now: new Date('2026-06-01T00:00:00Z') });
  assert.ok(built.userPrompt.includes('Age: 90+ years'));
  assert.equal(built.userPrompt.includes('94'), false);
});

test('rehydrateDeidentifiedNarrative replaces [PATIENT] placeholder cleanly and formatPatientDisplayName prefers given+family', function() {
  assert.equal(
    rehydrateDeidentifiedNarrative('Based on records for [PATIENT], [PATIENT] takes Lisinopril.', 'Camila Lopez'),
    'Based on records for Camila Lopez, Camila Lopez takes Lisinopril.'
  );
  assert.equal(formatPatientDisplayName({ name: [{ text: 'Marina, Wilma', given: ['Wilma'], family: 'Marina' }] }), 'Wilma Marina');
  assert.equal(formatPatientDisplayName({ name: [{ text: 'Jane Doe' }] }), 'Jane Doe');
});

test('DocumentReferences include metadata only and never binary attachment data', function() {
  const withDoc = Object.assign({}, SAMPLE_COMPARTMENT, {
    DocumentReferences: [{
      resourceType: 'DocumentReference',
      description: 'Lab Report 2026',
      date: '2026-04-01',
      content: [{ attachment: { contentType: 'application/pdf', data: 'JVBERi0xLjQKSECRET_BASE64' } }]
    }]
  });
  const built = buildIpsPrompt(withDoc, { format: 'clinical' });
  assert.ok(built.userPrompt.includes('Lab Report 2026 [application/pdf] (2026-04-01)'));
  assert.equal(built.userPrompt.includes('JVBERi0xLjQK'), false);
});
