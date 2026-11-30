// tests/unit/imports/lib/labPanelCore.test.mjs
// Run: node --experimental-detect-module --test tests/unit/imports/lib/labPanelCore.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const panels = require('../../../../imports/lib/labPanelCore.js');

function obs(id, code, display, value, unit, extra) {
  return Object.assign({
    resourceType: 'Observation',
    id: id,
    code: { coding: [{ system: 'http://loinc.org', code: code, display: display }], text: display },
    valueQuantity: value === undefined ? undefined : { value: value, unit: unit },
    effectiveDateTime: '2024-03-01T09:00:00Z'
  }, extra || {});
}

test('a report is identified by its LOINC code, then by its name', function() {
  const byCode = { code: { coding: [{ system: 'http://loinc.org', code: '24323-8' }] } };
  assert.equal(panels.identifyReportPanel(byCode).id, 'metabolic');
  assert.equal(panels.identifyReportPanel({ code: { text: 'Lipid Profile' } }).id, 'lipid');
  assert.equal(panels.identifyReportPanel({ code: { text: 'CBC W AUTO DIFF' } }).id, 'cbc-diff');
  assert.equal(panels.identifyReportPanel({ code: { text: 'Complete blood count' } }).id, 'cbc');
  assert.equal(panels.identifyReportPanel({ code: { text: 'Basic Metabolic Panel' } }).id, 'metabolic');
  assert.equal(panels.identifyReportPanel({ code: { text: 'Urinalysis' } }), null);
});

test('analytes match by code before name, and similar names stay apart', function() {
  const lipid = panels.getPanelDefinition('lipid');
  const label = function(observation) {
    const index = panels.matchAnalyteIndex(lipid, observation);
    return index === -1 ? null : lipid.analytes[index].label;
  };
  assert.equal(label(obs('a', '2093-3', 'Cholesterol [Mass/volume] in Serum or Plasma')), 'Total cholesterol');
  assert.equal(label(obs('b', 'x', 'Cholesterol in HDL')), 'HDL');
  assert.equal(label(obs('c', 'x', 'LDL Cholesterol')), 'LDL');
  assert.equal(label(obs('d', 'x', 'VLDL Cholesterol')), 'VLDL');
  assert.equal(label(obs('e', 'x', 'Triglycerides')), 'Triglycerides');
  // A code match wins even when the name would suggest something else.
  assert.equal(label(obs('f', '2085-9', 'Cholesterol')), 'HDL');
  assert.equal(label(obs('g', 'x', 'Sodium')), null);

  const metabolic = panels.getPanelDefinition('metabolic');
  const m = function(name) {
    const index = panels.matchAnalyteIndex(metabolic, obs('z', 'x', name));
    return index === -1 ? null : metabolic.analytes[index].label;
  };
  assert.equal(m('Urea nitrogen'), 'BUN');
  assert.equal(m('BUN/Creatinine Ratio'), 'BUN/Creatinine');
  assert.equal(m('Creatinine'), 'Creatinine');
  assert.equal(m('Albumin'), 'Albumin');
  assert.equal(m('Albumin/Globulin Ratio'), 'A/G ratio');
});

test('rows follow the panel order, carry the FHIR id, and flag out-of-range values', function() {
  const members = [
    obs('o-k', '2823-3', 'Potassium', 5.9, 'mmol/L', { referenceRange: [{ low: { value: 3.5 }, high: { value: 5.1 } }] }),
    obs('o-other', '9999-9', 'Something else', 1, 'u'),
    obs('o-glu', '2345-7', 'Glucose', 92, 'mg/dL', { referenceRange: [{ low: { value: 70 }, high: { value: 99 } }] }),
    obs('o-na', '2951-2', 'Sodium', 140, 'mmol/L', { interpretation: [{ coding: [{ code: 'H' }] }] })
  ];
  const rows = panels.buildPanelRows(members, panels.getPanelDefinition('metabolic'));
  assert.deepEqual(rows.map(function(r) { return r.analyte; }), ['Glucose', 'Sodium', 'Potassium', 'Something else']);
  assert.deepEqual(rows.map(function(r) { return r.id; }), ['o-glu', 'o-na', 'o-k', 'o-other']);
  assert.equal(rows[0].reference, 'Observation/o-glu');
  assert.equal(rows[0].flagged, false);
  assert.equal(rows[1].flagged, true, 'an interpretation code flags the row');
  assert.equal(rows[2].flagged, true, 'above the reference range');
  assert.equal(rows[2].low, 3.5);
  assert.equal(rows[2].high, 5.1);
});

test('a generic panel keeps the given order and names', function() {
  const rows = panels.buildPanelRows([obs('1', 'a', 'Zeta', 1, 'u'), obs('2', 'b', 'Alpha', 2, 'u')], null);
  assert.deepEqual(rows.map(function(r) { return r.analyte; }), ['Zeta', 'Alpha']);
});

test('blood pressure reads as systolic/diastolic and trends on systolic', function() {
  const bp = {
    resourceType: 'Observation', id: 'bp1',
    code: { coding: [{ system: 'http://loinc.org', code: '85354-9', display: 'Blood pressure panel' }] },
    effectiveDateTime: '2024-03-01',
    component: [
      { code: { coding: [{ code: '8480-6' }] }, valueQuantity: { value: 128, unit: 'mm[Hg]' } },
      { code: { coding: [{ code: '8462-4' }] }, valueQuantity: { value: 82, unit: 'mm[Hg]' } }
    ]
  };
  const reading = panels.readValue(bp);
  assert.equal(reading.text, '128/82');
  assert.equal(reading.value, 128);
  assert.equal(panels.isVitalSign(bp), true);
  const rows = panels.buildPanelRows([bp], panels.getPanelDefinition('vitals'));
  assert.equal(rows[0].analyte, 'Blood pressure');
});

test('non-numeric values are shown as text', function() {
  assert.equal(panels.readValue({ valueString: 'Negative' }).text, 'Negative');
  assert.equal(panels.readValue({ valueCodeableConcept: { text: 'Trace' } }).text, 'Trace');
  assert.equal(panels.readValue({}).text, '');
});

test('the trend holds earlier results of the same code, oldest first, up to this one', function() {
  const earlier = obs('g1', '2345-7', 'Glucose', 88, 'mg/dL', { effectiveDateTime: '2022-01-01' });
  const current = obs('g2', '2345-7', 'Glucose', 95, 'mg/dL', { effectiveDateTime: '2023-01-01' });
  const later = obs('g3', '2345-7', 'Glucose', 110, 'mg/dL', { effectiveDateTime: '2024-01-01' });
  const index = panels.buildHistoryIndex([later, current, earlier, obs('s', '2951-2', 'Sodium', 140, 'mmol/L')]);
  const rows = panels.buildPanelRows([current], panels.getPanelDefinition('metabolic'), index);
  assert.deepEqual(rows[0].trend.map(function(p) { return p.value; }), [88, 95]);
  assert.deepEqual(rows[0].trend.map(function(p) { return p.id; }), ['g1', 'g2']);
});

test('loose observations are matched to a panel with a distinct-analyte count', function() {
  const loose = [obs('1', '2093-3', 'Cholesterol'), obs('2', '2085-9', 'HDL'), obs('3', '2571-8', 'Triglycerides'), obs('4', '2951-2', 'Sodium'), obs('5', '2085-9', 'HDL')];
  const match = panels.matchObservations(panels.getPanelDefinition('lipid'), loose);
  assert.equal(match.members.length, 4);
  assert.equal(match.distinctCount, 3);
});

test('the survey groups reports by code and shows which have no definition', function() {
  const byId = {
    a: obs('a', '2345-7', 'Glucose'), b: obs('b', '2951-2', 'Sodium'),
    c: obs('c', '5811-5', 'Specific gravity of Urine'), d: obs('d', '99999-1', 'Mystery analyte')
  };
  const resolve = function(reference) { return byId[String(reference).split('/').pop()]; };
  const reports = [
    { code: { coding: [{ system: 'http://loinc.org', code: '51990-0', display: 'Basic metabolic panel' }] }, result: [{ reference: 'Observation/a' }, { reference: 'Observation/b' }, { reference: 'Observation/d' }] },
    { code: { coding: [{ system: 'http://loinc.org', code: '51990-0', display: 'Basic metabolic panel' }] }, result: [{ reference: 'Observation/a' }] },
    { code: { coding: [{ system: 'http://loinc.org', code: '24356-8', display: 'Urinalysis complete panel' }] }, result: [{ reference: 'Observation/c' }] }
  ];
  const survey = panels.surveyPanels(reports, resolve);
  assert.equal(survey.length, 2);
  assert.equal(survey[0].code, '51990-0');
  assert.equal(survey[0].reportCount, 2);
  assert.equal(survey[0].definitionId, 'metabolic');
  assert.equal(survey[0].members[0].code, '2345-7');
  assert.equal(survey[0].members[0].count, 2);
  assert.equal(survey[0].members[0].analyte, 'Glucose');
  assert.equal(survey[0].unnamedMemberCount, 1, 'the mystery analyte is not in the definition');
  assert.equal(survey[1].definitionId, null);
  assert.equal(survey[1].members[0].name, 'Specific gravity of Urine');
});

test('panel height depends only on the row count', function() {
  assert.equal(panels.panelHeight(4) - panels.panelHeight(3), panels.PANEL_ROW_HEIGHT);
  assert.equal(panels.panelHeight(0), panels.panelHeight(1));
});
