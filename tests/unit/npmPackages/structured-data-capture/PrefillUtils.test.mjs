// tests/unit/npmPackages/structured-data-capture/PrefillUtils.test.mjs
//
// Unit tests for the Kill the Clipboard prefill helpers. Imports npm deps
// (lodash via the subject) — runs in a CI job that has node_modules, NOT the
// bare-checkout lib-unit-tests job. `npm run test:sdc-prefill`.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PrefillUtils } from '../../../../npmPackages/structured-data-capture/lib/PrefillUtils.js';

const intakeQuestionnaire = {
  resourceType: 'Questionnaire',
  id: 'intake',
  item: [
    {
      linkId: 'demographics', type: 'group', text: 'Demographics',
      item: [
        { linkId: 'fullname', type: 'string', text: 'Full Name', required: true },
        { linkId: 'email', type: 'string', text: 'Email Address', required: true }
      ]
    },
    {
      linkId: 'medical-history', type: 'group', text: 'Medical History',
      item: [
        {
          linkId: 'conditions', type: 'choice', text: 'Do you have any of the following conditions?', repeats: true,
          answerOption: [
            { valueCoding: { code: 'diabetes', display: 'Diabetes' } },
            { valueCoding: { code: 'hypertension', display: 'High Blood Pressure' } }
          ]
        },
        { linkId: 'medications', type: 'text', text: 'List all current medications' },
        { linkId: 'flu-shot', type: 'boolean', text: 'Flu shot this year?' },
        { linkId: 'dob', type: 'date', text: 'Date of Birth' }
      ]
    },
    { linkId: 'intro', type: 'display', text: 'Please answer honestly' }
  ]
};

test('stripNarrativeHtml converts br/tags to newlines and decodes entities', function() {
  const out = PrefillUtils.stripNarrativeHtml('<div xmlns="http://www.w3.org/1999/xhtml">Line one<br/>Tom &amp; Jerry</div>');
  assert.equal(out, 'Line one\nTom & Jerry');
});

test('stripNarrativeHtml leaves no markup behind, even from an unclosed tag', function() {
  const out = PrefillUtils.stripNarrativeHtml('<b>before</b> <script');
  assert.equal(out, 'before script');
});

test('stripNarrativeHtml decodes each entity once', function() {
  assert.equal(PrefillUtils.stripNarrativeHtml('&amp;lt;b&amp;gt;'), '&lt;b&gt;');
  assert.equal(PrefillUtils.stripNarrativeHtml('a &lt; b &quot;c&quot; &#39;d&#39;&nbsp;e'), 'a < b "c" \'d\' e');
});

test('extractNarrativeFromComposition prefers the Narrative Summary section', function() {
  const composition = {
    resourceType: 'Composition',
    section: [
      { title: 'Problems', text: { div: '<div>problem list</div>' } },
      { title: 'Narrative Summary', text: { status: 'generated', div: '<div>The patient has diabetes.<br/>Takes metformin.</div>' } }
    ]
  };
  assert.equal(PrefillUtils.extractNarrativeFromComposition(composition), 'The patient has diabetes.\nTakes metformin.');
});

test('extractNarrativeFromComposition returns null when no section has text.div', function() {
  assert.equal(PrefillUtils.extractNarrativeFromComposition({ section: [{ title: 'Problems' }] }), null);
  assert.equal(PrefillUtils.extractNarrativeFromComposition({}), null);
});

test('flattenAnswerableItems skips groups/display and captures answerOptions', function() {
  const flat = PrefillUtils.flattenAnswerableItems(intakeQuestionnaire);
  assert.deepEqual(flat.map(function(i){ return i.linkId; }), ['fullname', 'email', 'conditions', 'medications', 'flu-shot', 'dob']);
  const conditions = flat.find(function(i){ return i.linkId === 'conditions'; });
  assert.equal(conditions.repeats, true);
  assert.deepEqual(conditions.answerOptions, [
    { code: 'diabetes', display: 'Diabetes' },
    { code: 'hypertension', display: 'High Blood Pressure' }
  ]);
});

test('buildPrefillPrompt embeds the narrative and the question catalog', function() {
  const prompt = PrefillUtils.buildPrefillPrompt(intakeQuestionnaire, 'The patient has diabetes.');
  assert.match(prompt, /PATIENT SUMMARY:/);
  assert.match(prompt, /The patient has diabetes\./);
  assert.match(prompt, /"linkId":\s*"conditions"/);
  assert.match(prompt, /JSON array/);
});

test('parsePrefillAnswers handles fenced JSON, coerces types, drops unknown linkIds', function() {
  const content = '```json\n' + JSON.stringify([
    { linkId: 'fullname', value: 'Jane Doe' },
    { linkId: 'conditions', value: ['Diabetes', 'hypertension'] },
    { linkId: 'flu-shot', value: 'true' },
    { linkId: 'dob', value: '1980-04-02T00:00:00Z' },
    { linkId: 'not-a-question', value: 'x' },
    { linkId: 'email', value: '' }
  ]) + '\n```';
  const answers = PrefillUtils.parsePrefillAnswers(content, intakeQuestionnaire);
  assert.deepEqual(answers, [
    { linkId: 'fullname', value: 'Jane Doe', type: 'string' },
    { linkId: 'conditions', value: ['diabetes', 'hypertension'], type: 'choice' },
    { linkId: 'flu-shot', value: true, type: 'boolean' },
    { linkId: 'dob', value: '1980-04-02', type: 'date' }
  ]);
});

test('parsePrefillAnswers matches single choice to the full coding object', function() {
  const single = {
    item: [{ linkId: 'q1', type: 'choice', text: 'Pick one', answerOption: [
      { valueCoding: { code: 'a', display: 'Alpha' } }
    ] }]
  };
  const answers = PrefillUtils.parsePrefillAnswers('[{"linkId":"q1","value":"alpha"}]', single);
  assert.deepEqual(answers, [{ linkId: 'q1', value: { code: 'a', display: 'Alpha' }, type: 'choice' }]);
});

test('parsePrefillAnswers throws on non-JSON and non-array content', function() {
  assert.throws(function(){ PrefillUtils.parsePrefillAnswers('I cannot help with that.', intakeQuestionnaire); });
  assert.throws(function(){ PrefillUtils.parsePrefillAnswers('{"linkId":"fullname"}', intakeQuestionnaire); });
  assert.throws(function(){ PrefillUtils.parsePrefillAnswers('', intakeQuestionnaire); });
});

test('extractNarrativeFromComposition falls back to top-level Composition.text.div', function() {
  const composition = {
    resourceType: 'Composition',
    text: { status: 'generated', div: '<div xmlns="http://www.w3.org/1999/xhtml"><p>Wilma Marina is a 76-year-old woman.</p></div>' }
  };
  assert.equal(PrefillUtils.extractNarrativeFromComposition(composition), 'Wilma Marina is a 76-year-old woman.');
});

test('flattenAnswerableItems captures section paths, skips attachments, and preserves coding system', function() {
  const dd2813Sample = {
    resourceType: 'Questionnaire',
    title: 'Dental Examination (DD2813)',
    item: [
      {
        linkId: 'member', type: 'group', text: 'Member information',
        item: [{ linkId: '1.family', type: 'string', text: 'Family name' }]
      },
      {
        linkId: 'exam', type: 'group', text: 'Dental assessment',
        item: [
          {
            linkId: '6.class', type: 'choice', text: 'Examiner dental classification',
            answerOption: [{
              valueCoding: {
                system: 'https://example.org/chronicle/readiness/CodeSystem/dental-readiness-class',
                code: '2',
                display: 'Class 2: non-urgent needs'
              }
            }]
          },
          { linkId: '9.signature', type: 'attachment', text: 'Original signature' }
        ]
      }
    ]
  };
  const flat = PrefillUtils.flattenAnswerableItems(dd2813Sample);
  assert.deepEqual(flat.map(function(i) { return i.linkId; }), ['1.family', '6.class']);
  assert.equal(flat[0].section, 'Member information');
  assert.equal(flat[1].answerOptions[0].system, 'https://example.org/chronicle/readiness/CodeSystem/dental-readiness-class');

  const parsed = PrefillUtils.parsePrefillAnswers(
    JSON.stringify([{ linkId: '6.class', value: '2', reason: 'Non-urgent dental needs documented' }]),
    dd2813Sample
  );
  assert.deepEqual(parsed, [{
    linkId: '6.class',
    type: 'choice',
    value: {
      system: 'https://example.org/chronicle/readiness/CodeSystem/dental-readiness-class',
      code: '2',
      display: 'Class 2: non-urgent needs'
    },
    reason: 'Non-urgent dental needs documented'
  }]);
});

test('summarizePatientDemographics and buildPrefillPrompt include structured demographics safely', function() {
  const patient = {
    name: [{ family: 'Marina', given: ['Wilma'] }],
    birthDate: '1950-11-15',
    gender: 'female',
    telecom: [{ system: 'phone', value: '555-555-1111' }]
  };
  const demo = PrefillUtils.summarizePatientDemographics(patient);
  assert.match(demo, /Family name: Marina/);
  assert.match(demo, /Given name: Wilma/);
  assert.match(demo, /Date of birth: 1950-11-15/);

  const prompt = PrefillUtils.buildPrefillPrompt(intakeQuestionnaire, 'Wilma has type 2 diabetes.', { patient: patient });
  assert.match(prompt, /PATIENT DEMOGRAPHICS:/);
  assert.match(prompt, /Family name: Marina/);
  assert.match(prompt, /Examiner, Dentist, Provider/);
});

test('valueString answerOptions (FAA 8500-8 / NASA 100.1A) flatten, prompt, parse, and format cleanly', function() {
  const faaSample = {
    resourceType: 'Questionnaire',
    title: 'Airman Medical Certification (FAA 8500-8)',
    item: [
      {
        linkId: 'app', type: 'group', text: 'Applicant history',
        item: [
          {
            linkId: '1-2', type: 'choice', text: 'Certificate class requested',
            answerOption: [
              { valueString: 'First' },
              { valueString: 'Second' },
              { valueString: 'Third' },
              { valueString: 'Other / verify' }
            ]
          }
        ]
      },
      {
        linkId: 'exam', type: 'group', text: 'AME examination',
        item: [
          {
            linkId: '29', type: 'choice', text: 'External ears',
            answerOption: [
              { valueString: 'Normal' },
              { valueString: 'Abnormal' }
            ]
          }
        ]
      }
    ]
  };

  const flat = PrefillUtils.flattenAnswerableItems(faaSample);
  assert.equal(flat.length, 2);
  assert.deepEqual(flat[0].answerOptions.map(function(o) { return o.display; }), ['First', 'Second', 'Third', 'Other / verify']);
  assert.equal(flat[0].answerOptions[0].optionType, 'string');

  const prompt = PrefillUtils.buildPrefillPrompt(faaSample, 'Applicant requested Third class; external ears normal.');
  assert.match(prompt, /"First"/);
  assert.match(prompt, /"Normal"/);

  const answers = PrefillUtils.parsePrefillAnswers(
    JSON.stringify([
      { linkId: '1-2', value: 'third', reason: 'Requested Third class' },
      { linkId: '29', value: 'Normal', reason: 'External ears normal' }
    ]),
    faaSample
  );
  assert.deepEqual(answers, [
    { linkId: '1-2', value: { valueString: 'Third' }, type: 'choice', reason: 'Requested Third class' },
    { linkId: '29', value: { valueString: 'Normal' }, type: 'choice', reason: 'External ears normal' }
  ]);
  assert.equal(PrefillUtils.formatAnswerDisplay(answers[0]), 'Third');
  assert.equal(PrefillUtils.formatAnswerDisplay(answers[1]), 'Normal');
});
