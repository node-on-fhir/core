// imports/lib/labPanelCore.js
//
// Clinical panels: which Observations belong together as one named panel
// (metabolic panel, lipid profile, blood count, vital signs), and how to turn
// a panel's Observations into display rows.
//
// Used by the panel card (imports/ui-modules/ClinicalPanelInstrument.jsx) and
// by chart pages that cluster Observations (the patient chart). Exposed to
// workflow packages as Meteor.InlineInstruments.LabPanels.
//
// Pure and dependency-free CommonJS, so it also runs under `node --test`
// (tests/unit/imports/lib/labPanelCore.test.mjs).
//
// Every row carries the FHIR id of the Observation it came from, so a reader
// can trace any value on screen back to its source record.

'use strict';

// ---------------------------------------------------------------------------
// Panel definitions
//
// reportCodes       LOINC codes a DiagnosticReport carries for this panel
// reportPattern     fallback: matched against the report's display name
// analytes          the panel's members in display order; an Observation
//                   matches by LOINC code first, then by name pattern
// minAnalytes       distinct members needed to call loose (report-less)
//                   Observations this panel
// category          'laboratory' | 'vital-signs'

const PANEL_DEFINITIONS = [
  {
    id: 'cbc-diff',
    title: 'CBC with differential',
    category: 'laboratory',
    reportCodes: ['57021-8', '69742-5', '57782-5'],
    reportPattern: /\b(cbc|complete blood count|hemogram)\b.*\bdiff/i,
    minAnalytes: 3,
    analytes: [
      { label: 'WBC', codes: ['6690-2', '26464-8'], pattern: /\b(wbc|leukocytes|white blood)/i },
      { label: 'RBC', codes: ['789-8', '26453-1'], pattern: /\b(rbc|erythrocytes|red blood c)/i },
      { label: 'Hemoglobin', codes: ['718-7'], pattern: /^h(a)?emoglobin\b(?!\s*a1c)/i },
      { label: 'Hematocrit', codes: ['4544-3', '20570-8'], pattern: /\bh(a)?ematocrit/i },
      { label: 'MCV', codes: ['787-2'], pattern: /\bmcv\b/i },
      { label: 'MCH', codes: ['785-6'], pattern: /\bmch\b/i },
      { label: 'MCHC', codes: ['786-4'], pattern: /\bmchc\b/i },
      { label: 'RDW', codes: ['788-0', '21000-5'], pattern: /\brdw\b/i },
      { label: 'Platelets', codes: ['777-3', '26515-7'], pattern: /\bplatelet/i },
      { label: 'MPV', codes: ['32623-1'], pattern: /\bmpv\b/i },
      { label: 'Neutrophils %', codes: ['770-8'], pattern: /\bneutrophils?\b.*(%|\/100)/i },
      { label: 'Lymphocytes %', codes: ['736-9'], pattern: /\blymphocytes?\b.*(%|\/100)/i },
      { label: 'Monocytes %', codes: ['5905-5'], pattern: /\bmonocytes?\b.*(%|\/100)/i },
      { label: 'Eosinophils %', codes: ['713-8'], pattern: /\beosinophils?\b.*(%|\/100)/i },
      { label: 'Basophils %', codes: ['706-2'], pattern: /\bbasophils?\b.*(%|\/100)/i },
      { label: 'Neutrophils #', codes: ['751-8'], pattern: /\bneutrophils?\b/i },
      { label: 'Lymphocytes #', codes: ['731-0'], pattern: /\blymphocytes?\b/i },
      { label: 'Monocytes #', codes: ['742-7'], pattern: /\bmonocytes?\b/i },
      { label: 'Eosinophils #', codes: ['711-2'], pattern: /\beosinophils?\b/i },
      { label: 'Basophils #', codes: ['704-7'], pattern: /\bbasophils?\b/i }
    ]
  },
  {
    id: 'cbc',
    title: 'Complete blood count',
    category: 'laboratory',
    reportCodes: ['58410-2'],
    reportPattern: /\b(cbc|complete blood count|hemogram)\b/i,
    minAnalytes: 3,
    analytesFrom: 'cbc-diff'
  },
  {
    id: 'metabolic',
    title: 'Metabolic panel',
    category: 'laboratory',
    reportCodes: ['24323-8', '51990-0', '24320-4', '24321-2'],
    reportPattern: /\bmetabolic\b|\b(bmp|cmp)\b/i,
    minAnalytes: 4,
    analytes: [
      { label: 'Glucose', codes: ['2345-7', '2339-0', '1558-6'], pattern: /^glucose\b/i },
      { label: 'BUN', codes: ['3094-0', '6299-2'], pattern: /\b(bun|urea nitrogen)\b(?!.*creat)/i },
      { label: 'Creatinine', codes: ['2160-0', '38483-4'], pattern: /^creatinine\b/i },
      { label: 'BUN/Creatinine', codes: ['3097-3'], pattern: /\b(bun|urea nitrogen)\b.*creat/i },
      { label: 'eGFR', codes: ['33914-3', '48642-3', '48643-1', '62238-1', '98979-8', '77147-7', '88293-6'], pattern: /\b(e?gfr|glomerular filtration)/i },
      { label: 'Sodium', codes: ['2951-2', '2947-0'], pattern: /^sodium\b/i },
      { label: 'Potassium', codes: ['2823-3', '6298-4'], pattern: /^potassium\b/i },
      { label: 'Chloride', codes: ['2075-0', '2069-3'], pattern: /^chloride\b/i },
      { label: 'CO2', codes: ['2028-9', '1963-8'], pattern: /\b(co2|carbon dioxide|bicarbonate)\b/i },
      { label: 'Anion gap', codes: ['33037-3', '1863-0'], pattern: /\banion gap\b/i },
      { label: 'Calcium', codes: ['17861-6', '49765-1'], pattern: /^calcium\b/i },
      { label: 'Total protein', codes: ['2885-2'], pattern: /^(total )?protein\b/i },
      { label: 'Albumin', codes: ['1751-7'], pattern: /^albumin\b(?!\/)/i },
      { label: 'Globulin', codes: ['10834-0'], pattern: /^globulin\b/i },
      { label: 'A/G ratio', codes: ['1759-0'], pattern: /\balbumin\/globulin\b|\ba\/g\b/i },
      { label: 'Bilirubin, total', codes: ['1975-2'], pattern: /\bbilirubin\b/i },
      { label: 'Alk phos', codes: ['6768-6'], pattern: /\balkaline phosphatase\b|\balk\.? phos/i },
      { label: 'AST', codes: ['1920-8'], pattern: /\b(ast|aspartate aminotransferase)\b/i },
      { label: 'ALT', codes: ['1742-6', '1743-4'], pattern: /\b(alt|alanine aminotransferase)\b/i }
    ]
  },
  {
    id: 'lipid',
    title: 'Lipid profile',
    category: 'laboratory',
    reportCodes: ['57698-3', '24331-1', '100898-6'],
    reportPattern: /\blipid\b/i,
    minAnalytes: 3,
    analytes: [
      { label: 'Total cholesterol', codes: ['2093-3'], pattern: /^cholesterol\b(?!.*(hdl|ldl|vldl))/i },
      { label: 'HDL', codes: ['2085-9'], pattern: /\bhdl\b(?!.*ratio)(?<!non.?hdl.*)/i },
      { label: 'LDL', codes: ['13457-7', '18262-6', '2089-1'], pattern: /(^|[^v])\bldl\b/i },
      { label: 'Triglycerides', codes: ['2571-8', '3043-7'], pattern: /\btriglyceride/i },
      { label: 'VLDL', codes: ['13458-5', '2091-7'], pattern: /\bvldl\b/i },
      { label: 'Non-HDL', codes: ['43396-1'], pattern: /\bnon.?hdl\b/i },
      { label: 'Chol/HDL ratio', codes: ['9830-1'], pattern: /\bcholesterol\b.*\bhdl\b.*ratio|\bchol\/hdl\b/i }
    ]
  },
  {
    id: 'vitals',
    title: 'Vital signs',
    category: 'vital-signs',
    reportCodes: ['85353-1', '8716-3'],
    reportPattern: /\bvital signs?\b/i,
    minAnalytes: 2,
    analytes: [
      { label: 'Blood pressure', codes: ['85354-9', '55284-4'], pattern: /\bblood pressure\b/i },
      { label: 'Systolic', codes: ['8480-6'], pattern: /\bsystolic\b/i },
      { label: 'Diastolic', codes: ['8462-4'], pattern: /\bdiastolic\b/i },
      { label: 'Heart rate', codes: ['8867-4'], pattern: /\b(heart rate|pulse)\b(?!.*ox)/i },
      { label: 'Respiratory rate', codes: ['9279-1'], pattern: /\brespiratory rate\b/i },
      { label: 'Temperature', codes: ['8310-5', '8331-1'], pattern: /\btemperature\b/i },
      { label: 'SpO2', codes: ['2708-6', '59408-5'], pattern: /\b(oxygen saturation|spo2|pulse ox)/i },
      { label: 'Height', codes: ['8302-2'], pattern: /\b(body )?height\b/i },
      { label: 'Weight', codes: ['29463-7', '3141-9'], pattern: /\b(body )?weight\b/i },
      { label: 'BMI', codes: ['39156-5'], pattern: /\b(bmi|body mass index)\b/i },
      { label: 'Head circumference', codes: ['9843-4', '8287-5'], pattern: /\bhead.*circumference\b/i },
      { label: 'Pain score', codes: ['72514-3', '38208-5'], pattern: /\bpain\b/i }
    ]
  }
];

const SYSTOLIC_CODE = '8480-6';
const DIASTOLIC_CODE = '8462-4';

// ---------------------------------------------------------------------------
// Small readers (no lodash here: this file must stay dependency-free)

function codingsOf(codeableConcept) {
  const codings = codeableConcept && codeableConcept.coding;
  return Array.isArray(codings) ? codings : [];
}

function codesOf(resource) {
  return codingsOf(resource && resource.code).map(function(coding) { return coding && coding.code; }).filter(Boolean);
}

function primaryCode(resource) {
  const codings = codingsOf(resource && resource.code);
  const loinc = codings.find(function(coding) { return coding && coding.system === 'http://loinc.org' && coding.code; });
  return (loinc && loinc.code) || (codings[0] && codings[0].code) || '';
}

function displayName(resource) {
  const code = (resource && resource.code) || {};
  if (code.text) { return String(code.text); }
  const withDisplay = codingsOf(code).find(function(coding) { return coding && coding.display; });
  return withDisplay ? String(withDisplay.display) : '';
}

function observationDate(observation) {
  if (!observation) { return ''; }
  return observation.effectiveDateTime
    || (observation.effectivePeriod && observation.effectivePeriod.start)
    || observation.effectiveInstant
    || observation.issued
    || '';
}

function analytesOf(definition) {
  if (!definition) { return []; }
  if (definition.analytes) { return definition.analytes; }
  const source = PANEL_DEFINITIONS.find(function(candidate) { return candidate.id === definition.analytesFrom; });
  return source ? source.analytes : [];
}

function getPanelDefinition(id) {
  return PANEL_DEFINITIONS.find(function(definition) { return definition.id === id; }) || null;
}

// ---------------------------------------------------------------------------
// Identification

// Index of the definition's analyte this Observation is, or -1. A LOINC code
// match on any analyte wins over every name match, so a coded value is never
// mislabelled by a loosely-worded neighbour.
function matchAnalyteIndex(definition, observation) {
  const analytes = analytesOf(definition);
  const codes = codesOf(observation);
  for (let i = 0; i < analytes.length; i++) {
    if (analytes[i].codes.some(function(code) { return codes.indexOf(code) !== -1; })) {
      return i;
    }
  }
  const name = displayName(observation);
  if (!name) { return -1; }
  for (let i = 0; i < analytes.length; i++) {
    if (analytes[i].pattern && analytes[i].pattern.test(name)) {
      return i;
    }
  }
  return -1;
}

function isVitalSign(observation) {
  const categories = (observation && observation.category) || [];
  const tagged = (Array.isArray(categories) ? categories : []).some(function(category) {
    return codingsOf(category).some(function(coding) { return coding && coding.code === 'vital-signs'; });
  });
  return tagged || matchAnalyteIndex(getPanelDefinition('vitals'), observation) !== -1;
}

// Which named panel a DiagnosticReport is, or null when it is none of them
// (it can still be shown as a generic panel of its results).
function identifyReportPanel(report) {
  const codes = codesOf(report);
  const byCode = PANEL_DEFINITIONS.find(function(definition) {
    return definition.reportCodes.some(function(code) { return codes.indexOf(code) !== -1; });
  });
  if (byCode) { return byCode; }
  const name = displayName(report);
  if (!name) { return null; }
  return PANEL_DEFINITIONS.find(function(definition) {
    return definition.reportPattern && definition.reportPattern.test(name);
  }) || null;
}

// For Observations that arrive without a report: the members of `definition`
// among them, and how many distinct analytes that covers.
function matchObservations(definition, observations) {
  const members = [];
  const distinct = {};
  (observations || []).forEach(function(observation) {
    const index = matchAnalyteIndex(definition, observation);
    if (index !== -1) {
      members.push(observation);
      distinct[index] = true;
    }
  });
  return { members: members, distinctCount: Object.keys(distinct).length };
}

// ---------------------------------------------------------------------------
// Values

function roundForDisplay(value) {
  if (typeof value !== 'number' || !isFinite(value)) { return value; }
  return Math.round(value * 100) / 100;
}

function componentValue(observation, code) {
  const components = (observation && observation.component) || [];
  for (let i = 0; i < components.length; i++) {
    if (codesOf(components[i]).indexOf(code) !== -1) {
      const quantity = components[i].valueQuantity;
      return quantity && typeof quantity.value === 'number' ? quantity.value : null;
    }
  }
  return null;
}

// → { value (number|null), text (what to show), unit }
function readValue(observation) {
  if (!observation) { return { value: null, text: '', unit: '' }; }

  const systolic = componentValue(observation, SYSTOLIC_CODE);
  const diastolic = componentValue(observation, DIASTOLIC_CODE);
  if (systolic !== null || diastolic !== null) {
    const unit = ((observation.component || [])[0] && observation.component[0].valueQuantity && observation.component[0].valueQuantity.unit) || 'mmHg';
    return {
      value: systolic,
      text: (systolic !== null ? roundForDisplay(systolic) : '—') + '/' + (diastolic !== null ? roundForDisplay(diastolic) : '—'),
      unit: unit
    };
  }

  const quantity = observation.valueQuantity;
  if (quantity && typeof quantity.value === 'number') {
    return { value: quantity.value, text: String(roundForDisplay(quantity.value)), unit: quantity.unit || quantity.code || '' };
  }
  if (typeof observation.valueInteger === 'number') {
    return { value: observation.valueInteger, text: String(observation.valueInteger), unit: '' };
  }
  if (typeof observation.valueString === 'string') {
    return { value: null, text: observation.valueString, unit: '' };
  }
  const concept = observation.valueCodeableConcept;
  if (concept) {
    const coded = codingsOf(concept).find(function(coding) { return coding && coding.display; });
    return { value: null, text: concept.text || (coded && coded.display) || '', unit: '' };
  }
  if (typeof observation.valueBoolean === 'boolean') {
    return { value: null, text: observation.valueBoolean ? 'Yes' : 'No', unit: '' };
  }
  return { value: null, text: '', unit: '' };
}

function referenceBounds(observation) {
  const range = ((observation && observation.referenceRange) || [])[0] || {};
  const low = range.low && typeof range.low.value === 'number' ? range.low.value : undefined;
  const high = range.high && typeof range.high.value === 'number' ? range.high.value : undefined;
  return { low: low, high: high, text: range.text || '' };
}

function interpretationFlag(observation) {
  const interpretations = (observation && observation.interpretation) || [];
  for (let i = 0; i < interpretations.length; i++) {
    const coding = codingsOf(interpretations[i])[0];
    const code = coding && coding.code;
    if (code && code !== 'N') { return code; }
  }
  return '';
}

// ---------------------------------------------------------------------------
// History (for the trend view)

// allObservations → { [code]: [{ date, value, id }] } oldest first. Blood
// pressure is indexed by its systolic component.
function buildHistoryIndex(allObservations) {
  const index = {};
  (allObservations || []).forEach(function(observation) {
    const code = primaryCode(observation);
    const date = observationDate(observation);
    const value = readValue(observation).value;
    if (!code || !date || typeof value !== 'number' || !isFinite(value)) { return; }
    (index[code] = index[code] || []).push({ date: date, value: value, id: observation.id || '' });
  });
  Object.keys(index).forEach(function(code) {
    index[code].sort(function(a, b) { return String(a.date).localeCompare(String(b.date)); });
  });
  return index;
}

// ---------------------------------------------------------------------------
// Rows

// observations: the panel's member Observations.
// definition:   a PANEL_DEFINITIONS entry, or null for a generic panel.
// historyIndex: buildHistoryIndex() output, or omitted for no trend data.
// → [{ id, reference, code, analyte, name, value, text, unit, low, high,
//      rangeText, flagged, flag, date, trend: [{ date, value, id }] }]
// Rows follow the definition's analyte order; anything it does not name
// follows in the order given.
function buildPanelRows(observations, definition, historyIndex) {
  const analytes = analytesOf(definition);
  const rows = (observations || []).map(function(observation, position) {
    const analyteIndex = definition ? matchAnalyteIndex(definition, observation) : -1;
    const reading = readValue(observation);
    const bounds = referenceBounds(observation);
    const flag = interpretationFlag(observation);
    const outOfRange = typeof reading.value === 'number'
      && ((typeof bounds.low === 'number' && reading.value < bounds.low)
        || (typeof bounds.high === 'number' && reading.value > bounds.high));
    const code = primaryCode(observation);
    const date = observationDate(observation);
    const name = displayName(observation);
    const id = (observation && observation.id) || '';

    // Earlier and same-time results of the same code, up to this one.
    const history = (historyIndex && code && historyIndex[code]) || [];
    const trend = date
      ? history.filter(function(point) { return String(point.date).localeCompare(String(date)) <= 0; })
      : [];

    return {
      id: id,
      reference: id ? 'Observation/' + id : '',
      code: code,
      analyte: analyteIndex !== -1 ? analytes[analyteIndex].label : (name || code || 'Result'),
      name: name,
      value: reading.value,
      text: reading.text,
      unit: reading.unit,
      low: bounds.low,
      high: bounds.high,
      rangeText: bounds.text,
      flagged: outOfRange || !!flag,
      flag: flag,
      date: date,
      trend: trend,
      order: analyteIndex !== -1 ? analyteIndex : 1000 + position
    };
  });

  rows.sort(function(a, b) { return a.order - b.order; });
  rows.forEach(function(row) { delete row.order; });
  return rows;
}

// ---------------------------------------------------------------------------
// Intake survey — what panels exist in a set of records, and which of them
// have no definition yet.
//
// reports:            DiagnosticReports (only code and result are read)
// resolveObservation: function(reference) → Observation or undefined
// → [{ code, name, reportCount, definitionId, members: [{ code, name, count,
//      analyte }], unnamedMemberCount }] most frequent first.
//
// A panel with definitionId null renders as a generic panel. Its members list
// is what a new PANEL_DEFINITIONS entry needs. unnamedMemberCount > 0 on a
// defined panel means the definition is missing some of its analytes.
function surveyPanels(reports, resolveObservation) {
  const byKey = {};
  (reports || []).forEach(function(report) {
    const code = primaryCode(report);
    const name = displayName(report);
    const key = code || name;
    if (!key) { return; }
    const definition = identifyReportPanel(report);
    const entry = byKey[key] = byKey[key] || {
      code: code, name: name, reportCount: 0,
      definitionId: definition ? definition.id : null,
      membersByKey: {}
    };
    entry.reportCount += 1;
    ((report && report.result) || []).forEach(function(resultRef) {
      const observation = resolveObservation ? resolveObservation(resultRef && resultRef.reference) : undefined;
      const memberCode = observation ? primaryCode(observation) : '';
      const memberName = observation ? displayName(observation) : ((resultRef && resultRef.display) || '');
      const memberKey = memberCode || memberName;
      if (!memberKey) { return; }
      const analyteIndex = (definition && observation) ? matchAnalyteIndex(definition, observation) : -1;
      const member = entry.membersByKey[memberKey] = entry.membersByKey[memberKey] || {
        code: memberCode, name: memberName, count: 0,
        analyte: analyteIndex !== -1 ? analytesOf(definition)[analyteIndex].label : null
      };
      member.count += 1;
    });
  });

  return Object.keys(byKey).map(function(key) {
    const entry = byKey[key];
    const members = Object.keys(entry.membersByKey).map(function(memberKey) { return entry.membersByKey[memberKey]; });
    members.sort(function(x, y) { return y.count - x.count; });
    return {
      code: entry.code,
      name: entry.name,
      reportCount: entry.reportCount,
      definitionId: entry.definitionId,
      members: members,
      unnamedMemberCount: members.filter(function(member) { return !member.analyte; }).length
    };
  }).sort(function(x, y) { return y.reportCount - x.reportCount; });
}

// ---------------------------------------------------------------------------
// Layout — the card's height is the same in every view, so a virtualized list
// can size a panel from its row count alone.

const PANEL_ROW_HEIGHT = 28;
const PANEL_CHROME_HEIGHT = 124;

function panelHeight(rowCount) {
  return PANEL_CHROME_HEIGHT + Math.max(1, rowCount || 0) * PANEL_ROW_HEIGHT;
}

module.exports = {
  PANEL_DEFINITIONS: PANEL_DEFINITIONS,
  PANEL_ROW_HEIGHT: PANEL_ROW_HEIGHT,
  PANEL_CHROME_HEIGHT: PANEL_CHROME_HEIGHT,
  getPanelDefinition: getPanelDefinition,
  identifyReportPanel: identifyReportPanel,
  matchAnalyteIndex: matchAnalyteIndex,
  matchObservations: matchObservations,
  isVitalSign: isVitalSign,
  readValue: readValue,
  primaryCode: primaryCode,
  observationDate: observationDate,
  buildHistoryIndex: buildHistoryIndex,
  buildPanelRows: buildPanelRows,
  surveyPanels: surveyPanels,
  panelHeight: panelHeight
};
