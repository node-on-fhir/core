// tests/unit/npmPackages/international-patient-summary/fhirNarrative.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  escapeHtml,
  markdownToFhirXhtml,
  extractNarrativeTextFromComposition,
  buildIpsComposition,
  buildIpsDocumentBundle
} from '../../../../npmPackages/international-patient-summary/lib/fhirNarrative.js';

test('escapeHtml neutralizes XML/HTML special characters', function() {
  assert.equal(
    escapeHtml('BP < 120/80 & A&O x3 <script>alert("x")</script>'),
    'BP &lt; 120/80 &amp; A&amp;O x3 &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;'
  );
});

test('markdownToFhirXhtml emits strict FHIR R4 XHTML and blocks raw HTML / XSS', function() {
  const md = [
    '## Allergies & Safety Alerts',
    '',
    'Based on records on file, **Penicillin** has severity <high> & reaction <img src=x onerror=alert(1)>.',
    '',
    '- Lisinopril 10 mg daily',
    '- Atorvastatin 20 mg nightly'
  ].join('\n');

  const xhtml = markdownToFhirXhtml(md);
  assert.ok(xhtml.startsWith('<div xmlns="http://www.w3.org/1999/xhtml">'));
  assert.ok(xhtml.endsWith('</div>'));
  assert.ok(xhtml.includes('<h3>Allergies &amp; Safety Alerts</h3>'));
  assert.ok(xhtml.includes('<strong>Penicillin</strong>'));
  assert.ok(xhtml.includes('&lt;high&gt;'));
  assert.equal(xhtml.includes('<img'), false);
  assert.ok(xhtml.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(xhtml.includes('<ul><li>Lisinopril 10 mg daily</li><li>Atorvastatin 20 mg nightly</li></ul>'));
});

test('markdownToFhirXhtml renders Markdown pipe tables as valid escaped FHIR XHTML tables', function() {
  const md = [
    '| Condition | Onset |',
    '|---|---|',
    '| Fracture of tooth | 2026-12-19 |',
    '| A&B <test> | 2025-01-01 |'
  ].join('\n');
  const xhtml = markdownToFhirXhtml(md);
  assert.ok(xhtml.includes('<table><thead><tr><th>Condition</th><th>Onset</th></tr></thead>'));
  assert.ok(xhtml.includes('<tbody><tr><td>Fracture of tooth</td><td>2026-12-19</td></tr>'));
  assert.ok(xhtml.includes('<tr><td>A&amp;B &lt;test&gt;</td><td>2025-01-01</td></tr></tbody></table>'));
});

test('extractNarrativeTextFromComposition round-trips Markdown headings and lists from composition.text', function() {
  const md = '## Active Problems\n\n- **Hypertension** (since 2021)\n- Asthma & allergies';
  const xhtml = markdownToFhirXhtml(md);
  const recovered = extractNarrativeTextFromComposition({ text: { status: 'generated', div: xhtml } });
  assert.ok(recovered.includes('## Active Problems'));
  assert.ok(recovered.includes('- **Hypertension** (since 2021)'));
  assert.ok(recovered.includes('- Asthma & allergies'));
});

test('buildIpsComposition sets top-level text, coded IPS/TOC sections, MedicationRequests, and AI provenance', function() {
  const comp = buildIpsComposition({
    patient: { resourceType: 'Patient', _id: 'pat-1', id: 'pat-1' },
    patientDisplayName: 'Camila Lopez',
    narrative: '## Summary\n\nDocumented records show active hypertension.',
    compartment: {
      Conditions: [{ resourceType: 'Condition', _id: 'c1' }],
      MedicationRequests: [{ resourceType: 'MedicationRequest', _id: 'mr1' }],
      Immunizations: [{ resourceType: 'Immunization', _id: 'im1' }]
    },
    generationMeta: {
      provider: 'anthropic',
      model: 'claude-sonnet-5-6',
      format: 'toc',
      deidentified: true
    }
  });

  assert.equal(comp.resourceType, 'Composition');
  assert.equal(comp.type.coding[0].code, '18761-7'); // TOC LOINC
  assert.equal(comp.title, 'Transitions of Care Summary');
  assert.ok(comp.text && comp.text.div.includes('xmlns="http://www.w3.org/1999/xhtml"'));
  assert.equal(comp.subject.reference, 'Patient/pat-1');
  assert.ok(comp.meta.tag[0].code === 'anthropic:claude-sonnet-5-6');

  const medSection = comp.section.find(function(s) { return s.code && s.code.coding[0].code === '10160-0'; });
  assert.ok(medSection);
  assert.equal(medSection.entry[0].reference, 'MedicationRequest/mr1');
});

test('buildIpsDocumentBundle puts Composition first, Patient second, and deduplicates resources', function() {
  const comp = { resourceType: 'Composition', id: 'comp-1', status: 'final' };
  const patient = { resourceType: 'Patient', id: 'pat-1' };
  const cond = { resourceType: 'Condition', id: 'cond-1' };
  const bundle = buildIpsDocumentBundle({
    composition: comp,
    patient: patient,
    compartment: {
      Patient: patient,
      Conditions: [cond, cond]
    }
  });

  assert.equal(bundle.resourceType, 'Bundle');
  assert.equal(bundle.type, 'document');
  assert.equal(bundle.entry.length, 3);
  assert.equal(bundle.entry[0].resource.resourceType, 'Composition');
  assert.equal(bundle.entry[1].resource.resourceType, 'Patient');
  assert.equal(bundle.entry[2].resource.resourceType, 'Condition');
});

test('buildIpsComposition preserves persisted id, identifier, date, and meta when existingComposition is provided', function() {
  const comp = buildIpsComposition({
    patient: { resourceType: 'Patient', _id: 'pat-1' },
    patientDisplayName: 'Wilma Marina',
    narrative: 'Saved narrative text.',
    compartment: {},
    existingComposition: {
      _id: 'mongo-comp-1',
      id: 'fhir-comp-1',
      identifier: { system: 'urn:oid:2.16.840.1.113883.2.4.6.3', value: 'IPS-12345' },
      date: '2026-12-31T20:00:00.000Z',
      title: 'International Patient Summary',
      meta: { versionId: '1', profile: ['http://hl7.org/fhir/uv/ips/StructureDefinition/Composition-uv-ips'] }
    }
  });
  assert.equal(comp.id, 'fhir-comp-1');
  assert.equal(comp.identifier.value, 'IPS-12345');
  assert.equal(comp.date, '2026-12-31T20:00:00.000Z');
  assert.equal(comp.meta.profile[0], 'http://hl7.org/fhir/uv/ips/StructureDefinition/Composition-uv-ips');
});

test('extractNarrativeTextFromComposition leaves no tag behind when one tag is written inside another', function() {
  const div = '<div xmlns="http://www.w3.org/1999/xhtml"><p>before <scr<b>ipt>alert(1)</scr</b>ipt> after</p></div>';
  const recovered = extractNarrativeTextFromComposition({ text: { status: 'generated', div: div } });
  assert.equal(/<\/?script/i.test(recovered), false, recovered);
  assert.equal(recovered.includes('before'), true);
  assert.equal(recovered.includes('after'), true);
});

test('text recovered from a Composition is escaped again when rendered', function() {
  const div = '<div xmlns="http://www.w3.org/1999/xhtml"><p>&lt;script&gt;alert(1)&lt;/script&gt;</p></div>';
  const recovered = extractNarrativeTextFromComposition({ text: { status: 'generated', div: div } });
  assert.equal(recovered, '<script>alert(1)</script>');
  assert.equal(markdownToFhirXhtml(recovered).includes('<script'), false);
});
