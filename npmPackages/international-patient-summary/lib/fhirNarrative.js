// npmPackages/international-patient-summary/lib/fhirNarrative.js
//
// Pure, zero-import FHIR R4 Narrative XHTML + IPS/TOC Composition + Document
// Bundle helpers. Escapes all raw text before emitting XHTML so LLM output can
// never produce invalid FHIR Narrative XML or stored XSS.
//
// Bare-checkout `node --test` safe (no Meteor or npm imports).

export const IPS_SECTION_CODES = {
  problems:          { code: '11450-4', display: 'Problem list - Reported', title: 'Problems' },
  allergies:         { code: '48765-2', display: 'Allergies and adverse reactions Document', title: 'Allergies and Intolerances' },
  medications:       { code: '10160-0', display: 'History of Medication use Narrative', title: 'Medication Summary' },
  immunizations:     { code: '11369-6', display: 'History of Immunization Narrative', title: 'History of Immunizations' },
  diagnosticResults: { code: '30954-2', display: 'Relevant diagnostic tests/laboratory data Narrative', title: 'Diagnostic Results' },
  procedures:        { code: '47519-4', display: 'History of Procedures Document', title: 'History of Procedures' },
  medicalDevices:    { code: '46264-8', display: 'History of medical device use', title: 'Medical Devices' },
  vitalSigns:        { code: '8716-3',  display: 'Vital signs', title: 'Vital Signs' },
  planOfCare:        { code: '18776-5', display: 'Plan of care note', title: 'Plan of Care' },
  socialHistory:     { code: '29762-2', display: 'Social history Narrative', title: 'Social History' },
  advanceDirectives: { code: '42348-3', display: 'Advance directives', title: 'Advance Directives' },
  functionalStatus:  { code: '47420-5', display: 'Functional status assessment note', title: 'Functional Status' }
};

export function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatInlineMarkdown(rawLine) {
  // Escape HTML FIRST so no raw tags or attributes can ever survive.
  let safe = escapeHtml(rawLine);
  // Inline code (`code`)
  safe = safe.replace(/`([^`]+)`/g, '<code>$1</code>');
  // Bold (**text** or __text__)
  safe = safe.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  safe = safe.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  // Italic (*text*)
  safe = safe.replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, '$1<em>$2</em>');
  return safe;
}

/**
 * Convert plain text or Markdown into strict, XSS-safe FHIR R4 Narrative XHTML:
 * `<div xmlns="http://www.w3.org/1999/xhtml">...</div>`.
 */
export function markdownToFhirXhtml(markdown) {
  const input = String(markdown || '').replace(/\r\n/g, '\n').trim();
  if (!input) {
    return '<div xmlns="http://www.w3.org/1999/xhtml"><p>No narrative content.</p></div>';
  }

  const lines = input.split('\n');
  const html = [];
  let inUl = false;
  let inOl = false;
  let paragraphLines = [];

  function flushParagraph() {
    if (paragraphLines.length > 0) {
      html.push('<p>' + paragraphLines.map(formatInlineMarkdown).join('<br/>') + '</p>');
      paragraphLines = [];
    }
  }

  function closeLists() {
    if (inUl) { html.push('</ul>'); inUl = false; }
    if (inOl) { html.push('</ol>'); inOl = false; }
  }

  function parseTableRow(line) {
    return line.replace(/^\|/, '').replace(/\|$/, '').split('|').map(function(cell) {
      return cell.trim();
    });
  }

  function isTableSeparator(line) {
    return /^\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/.test(line);
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      flushParagraph();
      closeLists();
      continue;
    }

    // Markdown pipe table (header row + separator row + 0+ body rows)
    if (trimmed.indexOf('|') !== -1 && i + 1 < lines.length && isTableSeparator(lines[i + 1].trim())) {
      flushParagraph();
      closeLists();
      const headers = parseTableRow(trimmed);
      const bodyRows = [];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].trim().indexOf('|') !== -1) {
        bodyRows.push(parseTableRow(lines[i].trim()));
        i++;
      }
      i--; // step back for loop increment
      const thead = '<thead><tr>' + headers.map(function(h) { return '<th>' + formatInlineMarkdown(h) + '</th>'; }).join('') + '</tr></thead>';
      const tbody = bodyRows.length > 0
        ? '<tbody>' + bodyRows.map(function(row) {
          return '<tr>' + row.map(function(c) { return '<td>' + formatInlineMarkdown(c) + '</td>'; }).join('') + '</tr>';
        }).join('') + '</tbody>'
        : '';
      html.push('<table>' + thead + tbody + '</table>');
      continue;
    }

    if (/^[-*_]{3,}$/.test(trimmed)) {
      flushParagraph();
      closeLists();
      html.push('<hr/>');
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      flushParagraph();
      closeLists();
      const level = Math.min(4, Math.max(2, headingMatch[1].length + 1));
      html.push('<h' + level + '>' + formatInlineMarkdown(headingMatch[2]) + '</h' + level + '>');
      continue;
    }

    const ulMatch = trimmed.match(/^[-*•]\s+(.+)$/);
    if (ulMatch) {
      flushParagraph();
      if (inOl) { html.push('</ol>'); inOl = false; }
      if (!inUl) { html.push('<ul>'); inUl = true; }
      html.push('<li>' + formatInlineMarkdown(ulMatch[1]) + '</li>');
      continue;
    }

    const olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
    if (olMatch) {
      flushParagraph();
      if (inUl) { html.push('</ul>'); inUl = false; }
      if (!inOl) { html.push('<ol>'); inOl = true; }
      html.push('<li>' + formatInlineMarkdown(olMatch[1]) + '</li>');
      continue;
    }

    closeLists();
    paragraphLines.push(trimmed);
  }

  flushParagraph();
  closeLists();

  return '<div xmlns="http://www.w3.org/1999/xhtml">' + html.join('') + '</div>';
}

function unescapeHtml(text) {
  return String(text || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

// Remove whatever tags are left, repeating until nothing changes: a single
// pass can leave a new tag behind when one tag was written inside another
// ("<scr<b>ipt>"). The result is plain text; anything that renders it must
// still escape it, as markdownToFhirXhtml does.
function stripRemainingTags(text) {
  let current = String(text || '');
  let previous;
  do {
    previous = current;
    current = current.replace(/<[^>]+>/g, '');
  } while (current !== previous);
  return current;
}

// Recover readable Markdown/plain text from a saved FHIR Composition's
// Narrative (`composition.text.div` or its Narrative Summary section).
export function extractNarrativeTextFromComposition(composition) {
  if (!composition || typeof composition !== 'object') { return ''; }
  let div = composition.text && typeof composition.text.div === 'string'
    ? composition.text.div
    : '';
  if (!div && Array.isArray(composition.section)) {
    const narrativeSection = composition.section.find(function(s) {
      return s && s.text && typeof s.text.div === 'string' && s.text.div.trim().length > 0;
    });
    if (narrativeSection) {
      div = narrativeSection.text.div;
    }
  }
  if (!div) { return ''; }

  const text = div
    .replace(/<\/?div[^>]*>/gi, '')
    .replace(/<h([1-4])[^>]*>(.*?)<\/h\1>/gi, function(_, lvl, inner) {
      const hashes = '#'.repeat(Math.max(1, parseInt(lvl, 10) - 1));
      return '\n' + hashes + ' ' + inner.trim() + '\n\n';
    })
    .replace(/<li[^>]*>(.*?)<\/li>/gi, '- $1\n')
    .replace(/<\/(ul|ol)>/gi, '\n')
    .replace(/<(ul|ol)[^>]*>/gi, '')
    .replace(/<strong[^>]*>(.*?)<\/strong>/gi, '**$1**')
    .replace(/<em[^>]*>(.*?)<\/em>/gi, '*$1*')
    .replace(/<code[^>]*>(.*?)<\/code>/gi, '`$1`')
    .replace(/<hr\s*\/?>/gi, '\n---\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<p[^>]*>/gi, '');

  return unescapeHtml(stripRemainingTags(text)).replace(/\n{3,}/g, '\n\n').trim();
}

function makeSection(spec, resources) {
  if (!Array.isArray(resources) || resources.length === 0) { return null; }
  const entries = resources
    .filter(function(r) { return r && (r._id || r.id) && r.resourceType; })
    .map(function(r) { return { reference: r.resourceType + '/' + (r._id || r.id) }; });
  if (entries.length === 0) { return null; }
  return {
    title: spec.title,
    code: {
      coding: [{
        system: 'http://loinc.org',
        code: spec.code,
        display: spec.display
      }]
    },
    entry: entries
  };
}

/**
 * Build a spec-aligned FHIR R4 IPS or Transitions of Care (TOC) Composition
 * with valid XHTML in BOTH top-level `composition.text` (for IPS/TOC document
 * viewers) and coded structured sections referencing the patient's resources.
 */
export function buildIpsComposition({
  patient,
  patientId,
  patientDisplayName,
  narrative,
  compartment,
  generationMeta,
  documentType,
  existingComposition
}) {
  const isToc = documentType === 'toc' || (generationMeta && generationMeta.format === 'toc');
  const typeCoding = isToc
    ? { system: 'http://loinc.org', code: '18761-7', display: 'Transfer summary note' }
    : { system: 'http://loinc.org', code: '60591-5', display: 'Patient summary Document' };

  const xhtml = narrative && narrative.trim() ? markdownToFhirXhtml(narrative) : null;
  const resolvedPatientId = (patient && (patient._id || patient.id)) || patientId || '';
  const data = compartment || {};

  const authorDisplay = (existingComposition && existingComposition.author)
    ? existingComposition.author
    : (generationMeta && generationMeta.model)
      ? 'IPS Narrative Generator (' + (generationMeta.provider || 'llm') + ' / ' + generationMeta.model + ')'
      : 'International Patient Summary Generator';

  const composition = {
    resourceType: 'Composition',
    status: (existingComposition && existingComposition.status) || 'final',
    type: { coding: [typeCoding] },
    subject: {
      reference: 'Patient/' + resolvedPatientId,
      display: patientDisplayName || 'Unknown Patient'
    },
    date: (existingComposition && existingComposition.date) || new Date().toISOString(),
    author: [{ display: authorDisplay }],
    title: (existingComposition && existingComposition.title) || (isToc ? 'Transitions of Care Summary' : 'International Patient Summary'),
    section: []
  };

  // Preserve persisted identity when exporting an already-saved Composition.
  if (existingComposition) {
    if (existingComposition.id || existingComposition._id) {
      composition.id = existingComposition.id || existingComposition._id;
    }
    if (existingComposition.identifier) {
      composition.identifier = existingComposition.identifier;
    }
    if (existingComposition.meta && typeof existingComposition.meta === 'object') {
      composition.meta = Object.assign({}, existingComposition.meta);
    }
  }

  // Top-level DomainResource.text — canonical home for IPS and TOC document narrative.
  if (xhtml) {
    composition.text = {
      status: 'generated',
      div: xhtml
    };
    composition.section.push({
      title: 'Narrative Summary',
      text: {
        status: 'generated',
        div: xhtml
      }
    });
  }

  // Structured IPS sections with standard LOINC codes
  const medications = (Array.isArray(data.MedicationStatements) ? data.MedicationStatements : [])
    .concat(Array.isArray(data.MedicationRequests) ? data.MedicationRequests : []);
  const devices = (Array.isArray(data.Devices) ? data.Devices : [])
    .concat(Array.isArray(data.DeviceUseStatements) ? data.DeviceUseStatements : []);
  const diagnostics = (Array.isArray(data.DiagnosticReports) ? data.DiagnosticReports : [])
    .concat(Array.isArray(data.Observations) ? data.Observations : []);

  const candidates = [
    makeSection(IPS_SECTION_CODES.problems, data.Conditions),
    makeSection(IPS_SECTION_CODES.allergies, data.AllergyIntolerances),
    makeSection(IPS_SECTION_CODES.medications, medications),
    makeSection(IPS_SECTION_CODES.immunizations, data.Immunizations),
    makeSection(IPS_SECTION_CODES.diagnosticResults, diagnostics),
    makeSection(IPS_SECTION_CODES.procedures, data.Procedures),
    makeSection(IPS_SECTION_CODES.medicalDevices, devices),
    makeSection(IPS_SECTION_CODES.planOfCare, data.CarePlans),
    makeSection(IPS_SECTION_CODES.advanceDirectives, data.Consents),
    makeSection(IPS_SECTION_CODES.functionalStatus, data.ClinicalImpressions)
  ];

  candidates.forEach(function(sec) {
    if (sec) { composition.section.push(sec); }
  });

  // Record AI provenance tags cleanly (safe metadata only, no keys or prompts)
  if (generationMeta && generationMeta.model) {
    composition.meta = Object.assign({}, composition.meta || {}, {
      tag: [
        {
          system: 'urn:node-on-fhir:ai-provenance',
          code: String(generationMeta.provider || 'llm') + ':' + String(generationMeta.model),
          display: 'AI-assisted narrative (' + String(generationMeta.model) + (generationMeta.deidentified ? ', de-identified' : '') + ')'
        }
      ]
    });
  }

  return composition;
}

/**
 * Assemble a FHIR R4 IPS Document Bundle (`type: 'document'`), with the
 * Composition as `entry[0]`, the Patient as `entry[1]`, and all referenced
 * compartment resources following without duplicates.
 */
export function buildIpsDocumentBundle({ composition, patient, compartment }) {
  const entries = [];
  const seen = new Set();

  function addEntry(resource) {
    if (!resource || typeof resource !== 'object' || !resource.resourceType) { return; }
    const rid = resource.id || resource._id;
    const key = resource.resourceType + '/' + (rid || entries.length);
    if (seen.has(key)) { return; }
    seen.add(key);
    entries.push({
      fullUrl: rid ? ('urn:uuid:' + rid) : undefined,
      resource: resource
    });
  }

  if (composition) { addEntry(composition); }
  if (patient) { addEntry(patient); }

  const data = compartment || {};
  Object.keys(data).forEach(function(collectionKey) {
    if (collectionKey === 'Patient' || collectionKey === 'patient') { return; }
    const list = data[collectionKey];
    if (Array.isArray(list)) {
      list.forEach(addEntry);
    }
  });

  return {
    resourceType: 'Bundle',
    type: 'document',
    timestamp: new Date().toISOString(),
    entry: entries
  };
}

export default {
  IPS_SECTION_CODES,
  escapeHtml,
  markdownToFhirXhtml,
  extractNarrativeTextFromComposition,
  buildIpsComposition,
  buildIpsDocumentBundle
};
