// server/lib/portraitHistory.js
//
// Pure builders for the portrait history: one DocumentReference per portrait
// a settler has used, image inline as base64. Patient.photo[0] holds the
// current thumbnail; this record holds the larger original plus provenance.
//
// CommonJS on purpose (Meteor default-import + node --test on CI node 20).

const { get, cloneDeep } = require('lodash');

const PORTRAIT_TYPE_SYSTEM = 'http://node-on-fhir.org/CodeSystem/document-types';
const PORTRAIT_TYPE_CODE = 'portrait';
const PORTRAIT_EXTENSION_URL = 'http://node-on-fhir.org/StructureDefinition/portrait-provenance';
const PORTRAIT_SOURCES = ['upload', 'generated', 'restyled', 'restored'];
const PROVENANCE_FIELDS = ['source', 'provider', 'model', 'houseStyleName', 'contributors', 'role'];
// subject.identifier carries the patient's MongoDB _id. The FHIR reference
// alone is not safe to resolve back to a patient: another patient's _id can
// equal this one's FHIR id (.claude/rules/anti-patterns/id-lookup.md).
const PATIENT_MONGO_ID_SYSTEM = 'urn:honeycomb:patient-mongo-id';

function shortString(value, max) {
  if (typeof value !== 'string') { return ''; }
  return value.trim().slice(0, max);
}

// The reference string, not a lookup: the FHIR id when the record has one,
// otherwise its MongoDB _id.
function patientReference(patient) {
  const fhirId = get(patient, 'id');
  return 'Patient/' + (fhirId ? fhirId : get(patient, '_id'));
}

function patientDisplay(patient) {
  const given = get(patient, 'name.0.given.0', '');
  const family = get(patient, 'name.0.family', '');
  return [given, family].filter(Boolean).join(' ');
}

function portraitHistoryQuery(patient) {
  return {
    'subject.identifier.value': get(patient, '_id'),
    'type.coding.code': PORTRAIT_TYPE_CODE
  };
}

// The MongoDB _id of the patient a portrait record belongs to, or ''.
function portraitPatientMongoId(documentReference) {
  if (get(documentReference, 'subject.identifier.system') !== PATIENT_MONGO_ID_SYSTEM) { return ''; }
  return String(get(documentReference, 'subject.identifier.value', '') || '');
}

function buildPortraitDocumentReference(input) {
  const portrait = get(input, 'portrait') || {};
  const now = get(input, 'now') || new Date();
  const thumbnail = get(input, 'attachment') || {};
  const original = get(portrait, 'original.data') ? portrait.original : thumbnail;

  const requestedSource = get(portrait, 'source');
  const contributorList = Array.isArray(portrait.contributors) ? portrait.contributors.join(', ') : '';
  const provenance = {
    source: PORTRAIT_SOURCES.includes(requestedSource) ? requestedSource : 'upload',
    provider: shortString(portrait.provider, 60),
    model: shortString(portrait.model, 80),
    houseStyleName: shortString(get(input, 'houseStyleName'), 80),
    contributors: shortString(contributorList, 200),
    role: shortString(portrait.role, 120)
  };

  const documentReference = {
    resourceType: 'DocumentReference',
    _id: input.id,
    id: input.id,
    status: 'current',
    type: {
      coding: [{ system: PORTRAIT_TYPE_SYSTEM, code: PORTRAIT_TYPE_CODE, display: 'Settler portrait' }],
      text: 'Settler portrait'
    },
    subject: {
      reference: patientReference(input.patient),
      identifier: { system: PATIENT_MONGO_ID_SYSTEM, value: get(input, 'patient._id') }
    },
    date: now.toISOString(),
    author: [{
      identifier: { value: String(get(input, 'userId', '')) },
      display: shortString(get(input, 'userDisplay'), 120) || 'user'
    }],
    content: [{
      attachment: {
        contentType: get(original, 'contentType', 'image/jpeg'),
        data: get(original, 'data'),
        title: 'Portrait ' + now.toISOString().slice(0, 10),
        creation: now.toISOString()
      }
    }],
    extension: [{
      url: PORTRAIT_EXTENSION_URL,
      extension: PROVENANCE_FIELDS
        .filter(function(field) { return provenance[field]; })
        .map(function(field) { return { url: field, valueString: provenance[field] }; })
    }]
  };

  const display = patientDisplay(input.patient);
  if (display) { documentReference.subject.display = display; }

  const prompt = shortString(portrait.prompt, 600);
  if (prompt) { documentReference.description = prompt; }

  return documentReference;
}

function readPortraitProvenance(documentReference) {
  const block = (get(documentReference, 'extension') || []).find(function(extension) {
    return extension && extension.url === PORTRAIT_EXTENSION_URL;
  });
  const result = {};
  PROVENANCE_FIELDS.forEach(function(field) {
    const entry = (get(block, 'extension') || []).find(function(sub) { return sub && sub.url === field; });
    result[field] = get(entry, 'valueString', '');
  });
  return result;
}

function stripPortraitData(documentReference) {
  const copy = cloneDeep(documentReference);
  (get(copy, 'content') || []).forEach(function(content) {
    if (content && content.attachment) { delete content.attachment.data; }
  });
  return copy;
}

module.exports = {
  PORTRAIT_TYPE_SYSTEM, PORTRAIT_TYPE_CODE, PORTRAIT_EXTENSION_URL, PORTRAIT_SOURCES, PATIENT_MONGO_ID_SYSTEM,
  buildPortraitDocumentReference, readPortraitProvenance, stripPortraitData, portraitHistoryQuery,
  portraitPatientMongoId
};
