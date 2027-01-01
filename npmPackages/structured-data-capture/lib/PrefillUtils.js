// npmPackages/structured-data-capture/lib/PrefillUtils.js
//
// Pure helpers for the FillBot / Smart Assistant intake prefill:
//   - Extract the rendered IPS narrative from a FHIR Composition (section or top-level text.div)
//   - Summarize structured Patient demographics without fabricating missing fields
//   - Flatten answerable Questionnaire items with section context & option codings
//   - Build a source-bounded, omission-aware prompt for BYOLLMK models
//   - Parse, coerce, and validate the model's JSON answers (with optional rationale)
//
// Genuine CJS (no ESM syntax): consumed by the Meteor server/client bundles AND
// directly by node --test (tests/unit/...); ESM .js breaks the node runner.

'use strict';

const { get, isArray } = require('lodash');

const PREFILL_SYSTEM_PROMPT = [
  'You are a clinical intake form assistant extracting structured answers from a patient\'s International Patient Summary (IPS) narrative and recorded demographics.',
  'Only answer questions directly supported by the provided text. Omit any question whose answer is not explicitly documented — never guess, and never assume that absence of a record means a finding or history is absent.',
  'Respond with strict JSON only — a single JSON array, with no prose and no markdown code fences.'
].join(' ');

const NARRATIVE_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' };

function stripNarrativeHtml(div) {
  if (!div || typeof div !== 'string') { return ''; }
  let text = div
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<\/(td|th)>/gi, ' | ');
  // Remove tags until none are left, then any angle bracket that was not
  // part of a complete tag ("<script" with no closing bracket). Literal
  // angle brackets in valid XHTML are entities and are decoded below.
  let previous;
  do {
    previous = text;
    text = text.replace(/<[^>]+>/g, '');
  } while (text !== previous);
  return text
    .replace(/[<>]/g, '')
    // One pass over all entities, so "&amp;lt;" becomes "&lt;" and not "<".
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, function(match, name) { return NARRATIVE_ENTITIES[name]; })
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractNarrativeFromComposition(composition) {
  if (!composition || typeof composition !== 'object') { return null; }

  const sections = get(composition, 'section', []);
  if (isArray(sections)) {
    const narrativeSection = sections.find(function(s) {
      return get(s, 'title') === 'Narrative Summary' && get(s, 'text.div');
    });
    if (narrativeSection) {
      const text = stripNarrativeHtml(get(narrativeSection, 'text.div'));
      if (text.length > 0) { return text; }
    }
  }

  // Fallback: top-level Composition.text.div (embedded by IPS Narrative Editor).
  const topDiv = get(composition, 'text.div');
  if (topDiv) {
    const topText = stripNarrativeHtml(topDiv);
    if (topText.length > 0) { return topText; }
  }

  // Last fallback: any section with narrative text.
  if (isArray(sections)) {
    const anySection = sections.find(function(s) { return get(s, 'text.div'); });
    if (anySection) {
      const text = stripNarrativeHtml(get(anySection, 'text.div'));
      if (text.length > 0) { return text; }
    }
  }

  return null;
}

function summarizePatientDemographics(patient) {
  if (!patient || typeof patient !== 'object') { return ''; }
  const lines = [];

  const names = get(patient, 'name', []);
  const primaryName = isArray(names) && names.length > 0
    ? (names.find(function(n) { return get(n, 'use') === 'official'; }) || names[0])
    : null;
  if (primaryName) {
    const family = get(primaryName, 'family', '');
    const givenList = isArray(primaryName.given) ? primaryName.given.filter(Boolean) : [];
    const firstGiven = givenList[0] || '';
    const middleGiven = givenList.slice(1).join(' ');
    if (family) { lines.push('Family name: ' + family); }
    if (firstGiven) { lines.push('Given name: ' + firstGiven); }
    if (middleGiven) { lines.push('Middle name / initial: ' + middleGiven); }
    if (!family && !firstGiven && primaryName.text) {
      lines.push('Full name: ' + primaryName.text);
    }
  }

  if (patient.birthDate) { lines.push('Date of birth: ' + patient.birthDate); }
  if (patient.gender) { lines.push('Administrative gender: ' + patient.gender); }

  const telecoms = isArray(patient.telecom) ? patient.telecom : [];
  const phone = telecoms.find(function(t) { return get(t, 'system') === 'phone' && get(t, 'value'); });
  const email = telecoms.find(function(t) { return get(t, 'system') === 'email' && get(t, 'value'); });
  if (phone) { lines.push('Phone: ' + phone.value); }
  if (email) { lines.push('Email: ' + email.value); }

  const addresses = isArray(patient.address) ? patient.address : [];
  const addr = addresses.find(function(a) { return get(a, 'use') === 'home'; }) || addresses[0];
  if (addr) {
    const parts = [];
    if (isArray(addr.line) && addr.line.length > 0) { parts.push(addr.line.join(', ')); }
    if (addr.city) { parts.push(addr.city); }
    if (addr.state) { parts.push(addr.state); }
    if (addr.postalCode) { parts.push(addr.postalCode); }
    if (addr.country) { parts.push(addr.country); }
    if (parts.length > 0) { lines.push('Address: ' + parts.join(', ')); }
  }

  const identifiers = isArray(patient.identifier) ? patient.identifier : [];
  identifiers.slice(0, 3).forEach(function(ident) {
    const val = get(ident, 'value');
    if (!val) { return; }
    const label = get(ident, 'type.text') || get(ident, 'type.coding.0.display') || get(ident, 'type.coding.0.code') || 'Identifier';
    lines.push(label + ': ' + val);
  });

  return lines.join('\n');
}

function flattenAnswerableItems(questionnaire) {
  const items = [];
  function walk(list, sectionPath) {
    if (!isArray(list)) { return; }
    list.forEach(function(item) {
      const type = get(item, 'type');
      const text = get(item, 'text');
      if (type === 'group') {
        const nextPath = text ? (sectionPath ? sectionPath + ' > ' + text : text) : sectionPath;
        walk(get(item, 'item'), nextPath);
        return;
      }
      if (type && type !== 'display' && type !== 'attachment') {
        const entry = {
          linkId: get(item, 'linkId'),
          text: text,
          type: type,
          repeats: get(item, 'repeats', false)
        };
        if (sectionPath) {
          entry.section = sectionPath;
        }
        const options = get(item, 'answerOption');
        if (isArray(options)) {
          entry.answerOptions = options.map(function(o) {
            if (o && o.valueCoding) {
              const opt = {
                code: get(o, 'valueCoding.code'),
                display: get(o, 'valueCoding.display')
              };
              const system = get(o, 'valueCoding.system');
              if (system) {
                opt.system = system;
              }
              return opt;
            }
            if (o && o.valueString !== undefined) {
              const str = String(o.valueString);
              return { code: str, display: str, optionType: 'string' };
            }
            if (o && o.valueInteger !== undefined) {
              const str = String(o.valueInteger);
              return { code: str, display: str, optionType: 'integer', rawValue: o.valueInteger };
            }
            if (o && o.valueDate !== undefined) {
              const str = String(o.valueDate);
              return { code: str, display: str, optionType: 'date' };
            }
            return { code: undefined, display: undefined };
          }).filter(function(opt) { return opt.code !== undefined || opt.display !== undefined; });
        }
        items.push(entry);
      }
      walk(get(item, 'item'), sectionPath);
    });
  }
  walk(get(questionnaire, 'item', []), '');
  return items;
}

function buildPrefillPrompt(questionnaire, narrativeText, options) {
  const opts = options || {};
  const catalog = flattenAnswerableItems(questionnaire);
  const demographics = opts.patient ? summarizePatientDemographics(opts.patient) : '';
  const formTitle = get(questionnaire, 'title') || get(questionnaire, 'name') || 'Assessment';

  // Compact per-question lines keep large forms (e.g. FAA 8500-8's 91 items)
  // well within prompt budgets while preserving linkId, section, type, and options.
  const compactCatalog = catalog.map(function(item) {
    const compact = {
      linkId: item.linkId,
      text: item.text,
      type: item.type
    };
    if (item.section) { compact.section = item.section; }
    if (item.repeats) { compact.repeats = true; }
    if (isArray(item.answerOptions) && item.answerOptions.length > 0) {
      compact.answerOptions = item.answerOptions.map(function(o) {
        return o.code === o.display ? o.code : { code: o.code, display: o.display };
      });
    }
    return compact;
  });

  const parts = [
    'Fill out the following clinical assessment ("' + formTitle + '") using ONLY facts explicitly stated in the patient demographics and patient summary below.'
  ];

  if (demographics) {
    parts.push('', 'PATIENT DEMOGRAPHICS:', demographics);
  }

  if (narrativeText) {
    parts.push('', 'PATIENT SUMMARY:', narrativeText);
  }

  parts.push(
    '',
    'FORM QUESTIONS (JSON):',
    '[\n' + compactCatalog.map(function(c) { return '  ' + JSON.stringify(c); }).join(',\n') + '\n]',
    '',
    'INSTRUCTIONS:',
    '- Answer ONLY questions whose answer is directly supported by the patient demographics or summary. Omit everything else — never guess or fabricate values.',
    '- Do NOT copy the patient\'s name, phone, or identifiers into Examiner, Dentist, Provider, or Clinician fields.',
    '- Do NOT assume a medical or dental condition is absent simply because it is not mentioned in the summary.',
    '- Respond with ONLY a JSON array of objects: [{"linkId": "...", "value": ..., "reason": "brief citation from the record"}]',
    '- choice questions: value must match one of the answerOptions codes/values; if repeats is true, value is an array of codes/values.',
    '- boolean: true or false. date: "YYYY-MM-DD". integer/decimal: a number. string/text: a string.'
  );

  return parts.join('\n');
}

function matchChoiceOption(catalogItem, rawValue) {
  const options = get(catalogItem, 'answerOptions', []);
  const raw = (rawValue && typeof rawValue === 'object') ? get(rawValue, 'code', '') : rawValue;
  const needle = String(raw).toLowerCase().trim();
  return options.find(function(o) {
    return String(get(o, 'code', '')).toLowerCase().trim() === needle ||
           String(get(o, 'display', '')).toLowerCase().trim() === needle;
  }) || null;
}

function coerceAnswerValue(catalogItem, rawValue) {
  const type = get(catalogItem, 'type');
  switch (type) {
    case 'boolean':
      if (rawValue === true || rawValue === 'true') { return true; }
      if (rawValue === false || rawValue === 'false') { return false; }
      return undefined;
    case 'integer': {
      const n = parseInt(rawValue, 10);
      return Number.isNaN(n) ? undefined : n;
    }
    case 'decimal': {
      const n = parseFloat(rawValue);
      return Number.isNaN(n) ? undefined : n;
    }
    case 'date': {
      const m = String(rawValue).match(/^\d{4}-\d{2}-\d{2}/);
      return m ? m[0] : undefined;
    }
    case 'dateTime':
    case 'time':
      return (typeof rawValue === 'string' && rawValue.length > 0) ? rawValue : undefined;
    case 'choice': {
      const toChoiceValue = function(opt) {
        if (opt.optionType === 'string') { return { valueString: opt.display }; }
        if (opt.optionType === 'integer') { return { valueInteger: opt.rawValue }; }
        if (opt.optionType === 'date') { return { valueDate: opt.display }; }
        const coding = { code: opt.code, display: opt.display };
        if (opt.system) { coding.system = opt.system; }
        return coding;
      };
      // repeats: array of option codes (coding) or { valueString } objects (string)
      if (get(catalogItem, 'repeats') && isArray(rawValue)) {
        const vals = rawValue.map(function(v) {
          const opt = matchChoiceOption(catalogItem, v);
          if (!opt) { return null; }
          return opt.optionType === 'string' ? { valueString: opt.display } : opt.code;
        }).filter(Boolean);
        return vals.length > 0 ? vals : undefined;
      }
      const single = isArray(rawValue) ? rawValue[0] : rawValue;
      const opt = matchChoiceOption(catalogItem, single);
      if (!opt) { return undefined; }
      return toChoiceValue(opt);
    }
    case 'open-choice': {
      const opt = matchChoiceOption(catalogItem, rawValue);
      if (opt) {
        if (opt.optionType === 'string') { return opt.display; }
        const coding = { code: opt.code, display: opt.display };
        if (opt.system) { coding.system = opt.system; }
        return coding;
      }
      return (typeof rawValue === 'string' && rawValue.length > 0) ? rawValue : undefined;
    }
    case 'string':
    case 'text':
    case 'url': {
      const s = (typeof rawValue === 'string') ? rawValue : String(rawValue === null || rawValue === undefined ? '' : rawValue);
      return s.trim().length > 0 ? s.trim() : undefined;
    }
    default:
      return undefined;
  }
}

function parsePrefillAnswers(content, questionnaire) {
  if (!content || typeof content !== 'string') { throw new Error('empty LLM response'); }
  let jsonText = content.trim();
  const fenced = jsonText.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenced) { jsonText = fenced[1].trim(); }
  if (jsonText.charAt(0) !== '[') {
    const start = jsonText.indexOf('[');
    const end = jsonText.lastIndexOf(']');
    if (start === -1 || end <= start) { throw new Error('no JSON array in LLM response'); }
    jsonText = jsonText.slice(start, end + 1);
  }
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    throw new Error('invalid JSON: ' + err.message);
  }
  if (!isArray(parsed)) { throw new Error('LLM response is not a JSON array'); }

  const catalog = flattenAnswerableItems(questionnaire);
  const byLinkId = {};
  catalog.forEach(function(c) { byLinkId[c.linkId] = c; });

  const seen = Object.create(null);
  const answers = [];
  parsed.forEach(function(entry) {
    const linkId = get(entry, 'linkId');
    if (!linkId || seen[linkId]) { return; }
    const catalogItem = byLinkId[linkId];
    if (!catalogItem) { return; }
    const value = coerceAnswerValue(catalogItem, get(entry, 'value'));
    if (value === undefined) { return; }
    seen[linkId] = true;
    const item = { linkId: linkId, value: value, type: catalogItem.type };
    const rawReason = get(entry, 'reason');
    if (typeof rawReason === 'string' && rawReason.trim().length > 0) {
      item.reason = rawReason.trim().slice(0, 200);
    }
    answers.push(item);
  });
  return answers;
}

function formatAnswerDisplay(answer) {
  if (!answer) { return ''; }
  const val = answer.value;
  if (val === true) { return 'Yes'; }
  if (val === false) { return 'No'; }
  if (isArray(val)) {
    return val.map(function(v) {
      if (v && typeof v === 'object') { return v.valueString || v.display || v.code || ''; }
      return String(v);
    }).filter(Boolean).join(', ');
  }
  if (val && typeof val === 'object') {
    if (val.valueString !== undefined) { return String(val.valueString); }
    if (val.valueInteger !== undefined) { return String(val.valueInteger); }
    if (val.valueDate !== undefined) { return String(val.valueDate); }
    return val.display || val.code || JSON.stringify(val);
  }
  return String(val === undefined || val === null ? '' : val);
}

const PrefillUtils = {
  PREFILL_SYSTEM_PROMPT: PREFILL_SYSTEM_PROMPT,
  stripNarrativeHtml: stripNarrativeHtml,
  extractNarrativeFromComposition: extractNarrativeFromComposition,
  summarizePatientDemographics: summarizePatientDemographics,
  flattenAnswerableItems: flattenAnswerableItems,
  buildPrefillPrompt: buildPrefillPrompt,
  parsePrefillAnswers: parsePrefillAnswers,
  formatAnswerDisplay: formatAnswerDisplay
};

exports.PrefillUtils = PrefillUtils;
