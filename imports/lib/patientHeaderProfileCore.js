// imports/lib/patientHeaderProfileCore.js
//
// Pure core for patient-header display profiles.
//
// A display profile is a named, ordered list of demographic fields for the
// patient header (ProminentHeader). People and institutions differ on which
// demographics belong in that header and in what order. This module carries
// no position on that: it holds the list of fields the header knows how to
// show, and resolves which of them to show for a given person's choice.
//
// What a profile does and does not do:
//   - It chooses WHICH recorded fields appear, in WHAT ORDER, under WHAT LABEL.
//   - It never changes, writes, or removes anything on the Patient record.
//   - It does not name or rank any organisation. Named profiles are supplied
//     as data by the deployment (settings.public.patientHeader.profiles).
//
// Profile shape (plain data):
//   {
//     id:          'example',                 // required, unique
//     title:       'Example profile',         // required, shown in the list
//     description: 'One line about it.',      // optional
//     source: {                               // optional attribution
//       reading: 'Our reading of …',          //   whose view this represents
//       url:     'https://…',                 //   where it was read
//       readOn:  '2026-11-29'                 //   when
//     },
//     version: '1',                           // optional, bump on correction
//     fields: ['birthDate', { key: 'age', label: 'Age (years)' }]
//   }
//
// A person's saved preference (Meteor.user().profile.preferences.patientHeader):
//   { profileId: 'example', customized: false, customFields: [...] }
// With customized true, customFields is their own ordered field list and the
// profile they started from is left untouched.
//
// Dependency-free CommonJS (patientLinkCore.js precedent) so it unit-tests on
// a bare checkout: tests/unit/imports/lib/patientHeaderProfileCore.test.mjs.

var DEFAULT_PROFILE_ID = 'default';
var PREFERENCE_PATH = 'profile.preferences.patientHeader';

// Every field the header can show, with its default label, in alphabetical
// order by label. The order carries no meaning: it is only the order the
// Customize list offers fields that have not been chosen. `inferable` marks
// the fields that may be shown as an inference from other recorded data when
// the record carries no value of its own (always flagged as such in the
// header, never written to the record).
var FIELD_CATALOG = [
  { key: 'address',        label: 'Address',          fhirPath: 'Patient.address' },
  { key: 'age',            label: 'Age',              fhirPath: 'Patient.birthDate (derived)' },
  { key: 'birthDate',      label: 'Birth Date',       fhirPath: 'Patient.birthDate' },
  { key: 'birthSex',       label: 'Birth Sex',        fhirPath: 'Patient.extension[us-core-birthsex]', inferable: true },
  { key: 'deceased',       label: 'Deceased',         fhirPath: 'Patient.deceased[x]' },
  { key: 'email',          label: 'Email',            fhirPath: 'Patient.telecom[email]' },
  { key: 'ethnicity',      label: 'Ethnicity',        fhirPath: 'Patient.extension[us-core-ethnicity]' },
  { key: 'fitzpatrick',    label: 'Fitzpatrick I–VI', fhirPath: 'Patient.extension[patient-skinPhototype]', inferable: true },
  { key: 'gender',         label: 'Gender',           fhirPath: 'Patient.gender' },
  { key: 'genderIdentity', label: 'Gender Identity',  fhirPath: 'Patient.extension[individual-genderIdentity]' },
  { key: 'identifier',     label: 'ID',               fhirPath: 'Patient.identifier' },
  { key: 'karyotype',      label: 'Karyotype',        fhirPath: 'Observation (karyotype)', inferable: true },
  { key: 'language',       label: 'Language',         fhirPath: 'Patient.communication.language' },
  { key: 'maritalStatus',  label: 'Marital Status',   fhirPath: 'Patient.maritalStatus' },
  { key: 'phone',          label: 'Phone',            fhirPath: 'Patient.telecom[phone]' },
  { key: 'pronouns',       label: 'Pronouns',         fhirPath: 'Patient.extension[individual-pronouns]' },
  { key: 'race',           label: 'Race',             fhirPath: 'Patient.extension[us-core-race]' },
  { key: 'sex',            label: 'Sex',              fhirPath: 'Patient.extension[sexForClinicalUse]' }
];

// Orthogonal optional demographics users can toggle on top of any Sex/Gender +
// Race/Ethnicity profile without switching into full manual customization.
var ADDITIONAL_DETAIL_KEYS = [
  'identifier',
  'age',
  'language',
  'maritalStatus',
  'deceased',
  'phone',
  'email',
  'address'
];

var ETHICS_CATEGORIES = [
  'Do No Harm',
  'Autonomy',
  'Social Justice',
  'Truth Seeking',
  'Beneficence',
  'Utilitarianism',
  'Duty'
];

var DEFAULT_RACE_PROFILES = [
  {
    id: 'us-core-race',
    title: 'US Core',
    ethics: 'Utilitarianism',
    description: 'Federal OMB categories mixing Black/White with Asian, Native American, and Hispanic/Latino ethnicity.',
    fields: ['race', 'ethnicity']
  },
  {
    id: 'ethnicity',
    title: 'Ethnicity',
    ethics: 'Autonomy',
    description: 'Replaces racial categories with regional ethnicities (Caucasian, Mediterranean, Irish, Italian, Latino, Chinese, Japanese, etc.).',
    fields: ['ethnicity']
  },
  {
    id: 'genetic-allele-groups',
    title: 'Genetic Allele Groups',
    ethics: 'Truth Seeking',
    description: 'Quantitative grouping of regional allele clusters that reflect real genetic populations without mapping to traditional racial categories.',
    fields: [{ key: 'ethnicity', label: 'Allele Group' }]
  },
  {
    id: 'fitzpatrick-scale',
    title: 'Fitzpatrick Scale',
    ethics: 'Do No Harm',
    description: 'Rejects racial categories altogether and records skin phototype / melanin response on the clinical 1–6 scale.',
    fields: ['fitzpatrick']
  }
];

var MAX_LABEL_LENGTH = 40;
var MAX_TEXT_LENGTH = 800;

function catalogEntry(key) {
  for (var i = 0; i < FIELD_CATALOG.length; i++) {
    if (FIELD_CATALOG[i].key === key) {
      return FIELD_CATALOG[i];
    }
  }
  return null;
}

function cleanText(value, maxLength) {
  if (typeof value !== 'string') {
    return '';
  }
  return value.trim().slice(0, maxLength);
}

// Turn a profile's `fields` into [{ key, label }]: unknown keys are dropped,
// a key listed twice is kept once (first position wins), and a field without
// its own label takes the catalog's.
function normalizeFields(fields) {
  var list = Array.isArray(fields) ? fields : [];
  var seen = {};
  var result = [];
  for (var i = 0; i < list.length; i++) {
    var raw = list[i];
    var key = (typeof raw === 'string') ? raw : (raw && typeof raw === 'object' ? raw.key : null);
    var entry = (typeof key === 'string') ? catalogEntry(key) : null;
    if (!entry || seen[key]) {
      continue;
    }
    seen[key] = true;
    var ownLabel = (raw && typeof raw === 'object') ? cleanText(raw.label, MAX_LABEL_LENGTH) : '';
    result.push({ key: key, label: ownLabel || entry.label });
  }
  return result;
}

// Validate one profile. Returns null when it has no usable id, title, or
// fields, so a malformed entry in a settings file is skipped, not shown.
function normalizeProfile(raw) {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  var id = cleanText(raw.id, 64);
  var title = cleanText(raw.title, 80);
  var fields = normalizeFields(raw.fields);
  if (!id || !title || fields.length === 0) {
    return null;
  }
  var profile = { id: id, title: title, description: cleanText(raw.description, MAX_TEXT_LENGTH), fields: fields };
  var version = cleanText(String(raw.version === undefined || raw.version === null ? '' : raw.version), 20);
  if (version) {
    profile.version = version;
  }
  var rawEthics = Array.isArray(raw.ethics) ? raw.ethics : (typeof raw.ethics === 'string' ? [raw.ethics] : []);
  var ethics = [];
  for (var j = 0; j < rawEthics.length; j++) {
    if (typeof rawEthics[j] === 'string' && ETHICS_CATEGORIES.indexOf(rawEthics[j]) !== -1 && ethics.indexOf(rawEthics[j]) === -1) {
      ethics.push(rawEthics[j]);
    }
  }
  if (ethics.length > 0) {
    profile.ethics = ethics;
  }
  if (raw.source && typeof raw.source === 'object') {
    var url = cleanText(raw.source.url, MAX_TEXT_LENGTH);
    var source = {
      reading: cleanText(raw.source.reading, MAX_TEXT_LENGTH),
      // Only web links are kept; anything else is dropped rather than rendered.
      url: /^https?:\/\//i.test(url) ? url : '',
      readOn: cleanText(raw.source.readOn, 20)
    };
    if (source.reading || source.url || source.readOn) {
      profile.source = source;
    }
  }
  return profile;
}

// The one built-in profile: the header exactly as the deployment's existing
// demographic policy (imports/lib/MedicalPolicies.js) lays it out. With no
// preference saved and no profiles configured, the header is unchanged.
function buildDefaultProfile(policy) {
  // Flags are read by truthiness, exactly as the header read them before
  // profiles existed, so a non-boolean setting behaves as it always did.
  var flags = policy || {};
  var fields = ['identifier'];
  if (flags.showKaryotype) { fields.push('karyotype'); }
  fields.push('birthDate');
  if (flags.showBirthSex) { fields.push('birthSex'); }
  if (flags.showGender) { fields.push('gender'); }
  if (flags.showSex) { fields.push('sex'); }
  fields.push('phone');
  return {
    id: DEFAULT_PROFILE_ID,
    title: 'Installation',
    description: 'The header as this installation is configured to show it.',
    fields: normalizeFields(fields)
  };
}

// The profiles on offer: the built-in one first, then the deployment's, in
// the order the deployment lists them. A configured profile may not reuse the
// built-in id or an id already taken.
function listProfiles(configured, policy) {
  var profiles = [buildDefaultProfile(policy)];
  var taken = Object.create(null);
  taken[DEFAULT_PROFILE_ID] = true;
  var list = Array.isArray(configured) ? configured : [];
  for (var i = 0; i < list.length; i++) {
    var profile = normalizeProfile(list[i]);
    if (profile && !taken[profile.id]) {
      taken[profile.id] = true;
      profiles.push(profile);
    }
  }
  return profiles;
}

// Race / Ethnicity / Phototype profiles: uses deployment-supplied profiles
// when present, otherwise falls back to DEFAULT_RACE_PROFILES.
function listRaceProfiles(configured) {
  var source = (Array.isArray(configured) && configured.length > 0) ? configured : DEFAULT_RACE_PROFILES;
  var profiles = [];
  var taken = Object.create(null);
  for (var i = 0; i < source.length; i++) {
    var profile = normalizeProfile(source[i]);
    if (profile && !taken[profile.id]) {
      taken[profile.id] = true;
      profiles.push(profile);
    }
  }
  return profiles;
}

// Return the backend FHIR paths corresponding to a normalized field list.
function fhirPathsForFields(fields) {
  var list = Array.isArray(fields) ? fields : [];
  var seen = Object.create(null);
  var paths = [];
  for (var i = 0; i < list.length; i++) {
    var key = (typeof list[i] === 'string') ? list[i] : (list[i] && list[i].key);
    var entry = key ? catalogEntry(key) : null;
    if (entry && entry.fhirPath && !seen[entry.fhirPath]) {
      seen[entry.fhirPath] = true;
      paths.push(entry.fhirPath);
    }
  }
  return paths;
}

// Validate a saved or submitted preference. Always returns a complete object.
function normalizePreference(raw) {
  var input = (raw && typeof raw === 'object') ? raw : {};
  var customFields = normalizeFields(input.customFields);
  var result = {
    profileId: cleanText(input.profileId, 64) || null,
    customized: input.customized === true && customFields.length > 0,
    customFields: customFields
  };
  var raceProfileId = cleanText(input.raceProfileId, 64);
  if (raceProfileId) {
    result.raceProfileId = raceProfileId;
  }
  if (Array.isArray(input.additionalFields)) {
    result.additionalFields = normalizeFields(input.additionalFields).map(function(field) {
      return field.key;
    });
  }
  return result;
}

// Decide what the header shows. Precedence:
//   1. the person's own customized field list
//   2. the profile the person chose
//   3. the deployment's default profile (settings.public.patientHeader.defaultProfile)
//   4. the built-in profile
// A choice that no longer exists (a profile removed from settings) falls
// through to the next step instead of leaving the header empty.
function resolveHeaderFields(input) {
  var options = input || {};
  var profiles = (Array.isArray(options.profiles) && options.profiles.length > 0)
    ? options.profiles
    : [buildDefaultProfile(options.policy)];
  var preference = normalizePreference(options.preference);

  function find(id) {
    for (var i = 0; i < profiles.length; i++) {
      if (profiles[i].id === id) {
        return profiles[i];
      }
    }
    return null;
  }

  var chosen = (preference.profileId && find(preference.profileId))
    || (typeof options.defaultProfileId === 'string' && find(options.defaultProfileId))
    || find(DEFAULT_PROFILE_ID)
    || profiles[0];

  var raceProfiles = Array.isArray(options.raceProfiles) ? options.raceProfiles : null;
  var raceChosen = null;
  if (raceProfiles && raceProfiles.length > 0) {
    var findRace = function(id) {
      for (var r = 0; r < raceProfiles.length; r++) {
        if (raceProfiles[r].id === id) {
          return raceProfiles[r];
        }
      }
      return null;
    };
    raceChosen = (preference.raceProfileId && findRace(preference.raceProfileId))
      || (typeof options.defaultRaceProfileId === 'string' && findRace(options.defaultRaceProfileId))
      || null;
  }

  var additionalFields = Array.isArray(preference.additionalFields)
    ? preference.additionalFields
    : (Array.isArray(options.defaultAdditionalFields) ? options.defaultAdditionalFields : []);

  var combinedFields = chosen.fields
    .concat(raceChosen ? raceChosen.fields : [])
    .concat(additionalFields);

  var resolvedFields = preference.customized
    ? preference.customFields
    : normalizeFields(combinedFields);

  var output = {
    profileId: chosen.id,
    customized: preference.customized,
    fields: resolvedFields
  };
  if (raceProfiles) {
    output.raceProfileId = raceChosen ? raceChosen.id : null;
  }
  if (additionalFields.length > 0) {
    output.additionalFields = normalizeFields(additionalFields).map(function(f) { return f.key; });
  }
  return output;
}

// ---------------------------------------------------------------------------
// Readers for the fields PatientSexGender.js does not already cover. Each
// returns { label, confirmed: true } for a recorded value, or null. None of
// them infers anything.
// ---------------------------------------------------------------------------

var PRONOUNS_URL = 'http://hl7.org/fhir/StructureDefinition/individual-pronouns';
var GENDER_IDENTITY_URL = 'http://hl7.org/fhir/StructureDefinition/individual-genderIdentity';
var US_CORE_GENDER_IDENTITY_URL = 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-genderIdentity';
var US_CORE_RACE_URL = 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-race';
var US_CORE_ETHNICITY_URL = 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-ethnicity';
var SKIN_PHOTOTYPE_URL = 'http://hl7.org/fhir/StructureDefinition/patient-skinPhototype';
var GENETIC_ANCESTRY_URL = 'http://hl7.org/fhir/StructureDefinition/patient-geneticAncestry';

function extensionsOf(holder, url) {
  var list = (holder && Array.isArray(holder.extension)) ? holder.extension : [];
  return list.filter(function(extension) { return extension && extension.url === url; });
}

function conceptText(concept) {
  if (!concept || typeof concept !== 'object') {
    return '';
  }
  if (typeof concept.text === 'string' && concept.text) {
    return concept.text;
  }
  var codings = Array.isArray(concept.coding) ? concept.coding : [];
  for (var i = 0; i < codings.length; i++) {
    if (codings[i] && (codings[i].display || codings[i].code)) {
      return String(codings[i].display || codings[i].code);
    }
  }
  return '';
}

function recorded(label) {
  return label ? { label: label, confirmed: true } : null;
}

// The individual-* extensions hold their value in a nested 'value'
// sub-extension; a bare valueCodeableConcept is tolerated too.
function individualExtensionText(patient, url) {
  var matches = extensionsOf(patient, url);
  for (var i = 0; i < matches.length; i++) {
    var nested = extensionsOf(matches[i], 'value');
    var text = conceptText(nested.length > 0 ? nested[0].valueCodeableConcept : matches[i].valueCodeableConcept);
    if (text) {
      return text;
    }
  }
  return '';
}

function pluckPronouns(patient) {
  return recorded(individualExtensionText(patient, PRONOUNS_URL));
}

function pluckGenderIdentity(patient) {
  var text = individualExtensionText(patient, GENDER_IDENTITY_URL);
  if (!text) {
    var usCore = extensionsOf(patient, US_CORE_GENDER_IDENTITY_URL);
    text = usCore.length > 0 ? conceptText(usCore[0].valueCodeableConcept) : '';
  }
  return recorded(text);
}

// us-core-race / us-core-ethnicity: the required 'text' sub-extension is what
// the record says in words; without it, the category codings are joined.
function usCoreCategoryText(patient, url) {
  var matches = extensionsOf(patient, url);
  if (matches.length === 0) {
    return '';
  }
  var text = extensionsOf(matches[0], 'text');
  if (text.length > 0 && typeof text[0].valueString === 'string' && text[0].valueString) {
    return text[0].valueString;
  }
  var names = [];
  ['ombCategory', 'detailed'].forEach(function(part) {
    extensionsOf(matches[0], part).forEach(function(extension) {
      var coding = extension.valueCoding || {};
      var name = coding.display || coding.code;
      if (name && names.indexOf(String(name)) === -1) {
        names.push(String(name));
      }
    });
  });
  return names.join(', ');
}

function pluckRace(patient) {
  var text = usCoreCategoryText(patient, US_CORE_RACE_URL);
  if (!text) {
    text = individualExtensionText(patient, SKIN_PHOTOTYPE_URL);
  }
  return recorded(text);
}

function pluckEthnicity(patient) {
  var text = usCoreCategoryText(patient, US_CORE_ETHNICITY_URL);
  if (!text) {
    text = individualExtensionText(patient, GENETIC_ANCESTRY_URL);
  }
  return recorded(text);
}

// ---------------------------------------------------------------------------
// Fitzpatrick Skin Phototype (recorded + provisional US Core race estimate)
// ---------------------------------------------------------------------------

var FITZPATRICK_LOINC_LABELS = {
  'LA15253-0': 'I',
  'LA15254-8': 'II',
  'LA15255-5': 'III',
  'LA15256-3': 'IV',
  'LA15257-1': 'V',
  'LA15258-9': 'VI'
};

// Coarse, provisional Fitzpatrick range estimates from US Core OMB race codes
// (CDCREC urn:oid:2.16.840.1.113883.6.238). Always flagged confirmed: false
// (italic + warning icon) and never persisted — exact phototype should be
// recorded explicitly via patient-skinPhototype (e.g. Patient Characteristics).
var FITZPATRICK_BY_US_CORE_RACE = {
  '2106-3': 'I–II',   // White
  '2028-9': 'III–IV', // Asian
  '1002-5': 'III–IV', // American Indian or Alaska Native
  '2076-8': 'IV–V',   // Native Hawaiian or Other Pacific Islander
  '2054-5': 'V–VI'    // Black or African American
};

var FITZPATRICK_BY_RACE_TEXT = [
  { match: /\bwhite\b|\bcaucasian\b/i, range: 'I–II' },
  { match: /\bblack\b|\bafrican\s*american\b/i, range: 'V–VI' },
  { match: /\bnative\s*hawaiian\b|\bpacific\s*islander\b/i, range: 'IV–V' },
  { match: /\bamerican\s*indian\b|\balaska\s*native\b/i, range: 'III–IV' },
  { match: /\basian\b/i, range: 'III–IV' }
];

function normalizeFitzpatrickText(concept) {
  if (!concept || typeof concept !== 'object') {
    return '';
  }
  var codings = Array.isArray(concept.coding) ? concept.coding : [];
  for (var i = 0; i < codings.length; i++) {
    var code = codings[i] && codings[i].code ? String(codings[i].code).trim() : '';
    if (code && FITZPATRICK_LOINC_LABELS[code]) {
      return FITZPATRICK_LOINC_LABELS[code];
    }
  }
  var raw = conceptText(concept).trim();
  if (!raw) {
    return '';
  }
  var romanMatch = raw.match(/^(?:fitzpatrick\s*(?:skin\s*)?)?(?:type\s*)?(VI|IV|V|III|II|I)$/i);
  if (romanMatch) {
    return romanMatch[1].toUpperCase();
  }
  var numMap = { '1': 'I', '2': 'II', '3': 'III', '4': 'IV', '5': 'V', '6': 'VI' };
  var numMatch = raw.match(/^(?:fitzpatrick\s*(?:skin\s*)?)?(?:type\s*)?([1-6])$/i);
  if (numMatch) {
    return numMap[numMatch[1]];
  }
  return raw;
}

function usCoreOmbCodes(patient, url) {
  var matches = extensionsOf(patient, url);
  var codes = [];
  for (var i = 0; i < matches.length; i++) {
    extensionsOf(matches[i], 'ombCategory').forEach(function(ext) {
      var code = ext && ext.valueCoding && ext.valueCoding.code ? String(ext.valueCoding.code).trim() : '';
      if (code && codes.indexOf(code) === -1) {
        codes.push(code);
      }
    });
  }
  return codes;
}

// Recorded patient-skinPhototype → { label, confirmed: true }.
// Otherwise (when options.inferFromRace is true), estimates a provisional
// Fitzpatrick range from recorded US Core race (or Hispanic/Latino ethnicity
// when no mapped OMB race is present), marked confirmed: false and never saved.
function pluckFitzpatrick(patient, options) {
  var opts = options || {};
  var matches = extensionsOf(patient, SKIN_PHOTOTYPE_URL);
  for (var i = 0; i < matches.length; i++) {
    var nested = extensionsOf(matches[i], 'value');
    var concept = nested.length > 0 ? nested[0].valueCodeableConcept : matches[i].valueCodeableConcept;
    var label = normalizeFitzpatrickText(concept);
    if (!label && typeof matches[i].valueCode === 'string') {
      label = FITZPATRICK_LOINC_LABELS[matches[i].valueCode] || matches[i].valueCode;
    }
    if (!label && typeof matches[i].valueString === 'string') {
      label = normalizeFitzpatrickText({ text: matches[i].valueString });
    }
    if (label) {
      return { label: label, confirmed: true };
    }
  }

  if (opts.inferFromRace) {
    var ombCodes = usCoreOmbCodes(patient, US_CORE_RACE_URL);
    if (ombCodes.length > 0) {
      var ranges = [];
      for (var c = 0; c < ombCodes.length; c++) {
        var mapped = FITZPATRICK_BY_US_CORE_RACE[ombCodes[c]];
        if (mapped && ranges.indexOf(mapped) === -1) {
          ranges.push(mapped);
        }
      }
      // Only infer when recorded OMB categories agree on one estimate (avoid
      // guessing across multi-racial records or UNK/ASKU/Other Race).
      if (ranges.length === 1 && ombCodes.every(function(code) { return Boolean(FITZPATRICK_BY_US_CORE_RACE[code]); })) {
        return { label: ranges[0], confirmed: false, inferredFrom: 'race' };
      }
      return null;
    }

    // Text-only us-core-race fallback (e.g. records carrying only the `text` sub-extension).
    var raceText = usCoreCategoryText(patient, US_CORE_RACE_URL);
    if (raceText) {
      var matchedRanges = [];
      for (var t = 0; t < FITZPATRICK_BY_RACE_TEXT.length; t++) {
        if (FITZPATRICK_BY_RACE_TEXT[t].match.test(raceText)) {
          if (matchedRanges.indexOf(FITZPATRICK_BY_RACE_TEXT[t].range) === -1) {
            matchedRanges.push(FITZPATRICK_BY_RACE_TEXT[t].range);
          }
        }
      }
      if (matchedRanges.length === 1) {
        return { label: matchedRanges[0], confirmed: false, inferredFrom: 'race' };
      }
      return null;
    }

    // If no race is recorded, Hispanic/Latino ethnicity maps provisionally to III–IV.
    var ethnicityCodes = usCoreOmbCodes(patient, US_CORE_ETHNICITY_URL);
    if (ethnicityCodes.indexOf('2135-2') !== -1) {
      return { label: 'III–IV', confirmed: false, inferredFrom: 'ethnicity' };
    }
  }

  return null;
}

// ---------------------------------------------------------------------------
// Additional Patient demographics (language, marital status, deceased, contact)
// ---------------------------------------------------------------------------

var LANGUAGE_LABELS = {
  'en': 'English',
  'en-us': 'English (US)',
  'en-gb': 'English (UK)',
  'es': 'Spanish',
  'es-mx': 'Spanish (Mexico)',
  'es-419': 'Spanish (Latin America)',
  'fr': 'French',
  'fr-ca': 'French (Canada)',
  'de': 'German',
  'it': 'Italian',
  'pt': 'Portuguese',
  'pt-br': 'Portuguese (Brazil)',
  'zh': 'Chinese',
  'zh-cn': 'Chinese (Simplified)',
  'zh-tw': 'Chinese (Traditional)',
  'ja': 'Japanese',
  'ko': 'Korean',
  'ar': 'Arabic',
  'hi': 'Hindi',
  'ru': 'Russian',
  'vi': 'Vietnamese',
  'tl': 'Tagalog',
  'pl': 'Polish',
  'uk': 'Ukrainian',
  'he': 'Hebrew',
  'fa': 'Persian/Farsi',
  'nl': 'Dutch',
  'sv': 'Swedish',
  'tr': 'Turkish',
  'th': 'Thai',
  'id': 'Indonesian',
  'bn': 'Bengali',
  'ur': 'Urdu',
  'pa': 'Punjabi'
};

var MARITAL_STATUS_LABELS = {
  'A': 'Annulled',
  'C': 'Common Law',
  'D': 'Divorced',
  'I': 'Interlocutory',
  'L': 'Legally Separated',
  'M': 'Married',
  'P': 'Domestic Partner',
  'S': 'Single',
  'T': 'Domestic Partner',
  'U': 'Unmarried',
  'W': 'Widowed',
  'UNK': 'Unknown'
};

var MONTH_ABBREVS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatIsoDateShort(raw) {
  if (typeof raw !== 'string') {
    return '';
  }
  var trimmed = raw.trim();
  if (!trimmed) {
    return '';
  }
  var match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) {
    var year = match[1];
    var monthIndex = parseInt(match[2], 10) - 1;
    var day = match[3];
    if (monthIndex >= 0 && monthIndex < 12) {
      return MONTH_ABBREVS[monthIndex] + ' ' + day + ', ' + year;
    }
  }
  return trimmed;
}

function pluckLanguage(patient) {
  var comms = (patient && Array.isArray(patient.communication)) ? patient.communication : [];
  if (comms.length === 0) {
    return null;
  }
  var chosen = null;
  for (var i = 0; i < comms.length; i++) {
    if (comms[i] && comms[i].preferred === true && comms[i].language) {
      chosen = comms[i].language;
      break;
    }
  }
  if (!chosen) {
    for (var j = 0; j < comms.length; j++) {
      if (comms[j] && comms[j].language) {
        chosen = comms[j].language;
        break;
      }
    }
  }
  if (!chosen) {
    return null;
  }
  if (typeof chosen.text === 'string' && chosen.text.trim()) {
    return recorded(chosen.text.trim());
  }
  var codings = Array.isArray(chosen.coding) ? chosen.coding : [];
  for (var k = 0; k < codings.length; k++) {
    var coding = codings[k];
    if (!coding) {
      continue;
    }
    if (typeof coding.display === 'string' && coding.display.trim()) {
      return recorded(coding.display.trim());
    }
    if (typeof coding.code === 'string' && coding.code.trim()) {
      var code = coding.code.trim();
      var lower = code.toLowerCase();
      var base = lower.split('-')[0];
      return recorded(LANGUAGE_LABELS[lower] || LANGUAGE_LABELS[base] || code);
    }
  }
  return null;
}

function pluckMaritalStatus(patient) {
  var ms = patient && patient.maritalStatus;
  if (!ms || typeof ms !== 'object') {
    return null;
  }
  var text = typeof ms.text === 'string' ? ms.text.trim() : '';
  var codings = Array.isArray(ms.coding) ? ms.coding : [];
  var code = codings.length > 0 && codings[0] && codings[0].code ? String(codings[0].code).trim() : '';
  var display = codings.length > 0 && codings[0] && codings[0].display ? String(codings[0].display).trim() : '';

  if (text && !MARITAL_STATUS_LABELS[text]) {
    return recorded(text);
  }
  if (display && !MARITAL_STATUS_LABELS[display]) {
    return recorded(display);
  }
  if (code && MARITAL_STATUS_LABELS[code]) {
    return recorded(MARITAL_STATUS_LABELS[code]);
  }
  if (text && MARITAL_STATUS_LABELS[text]) {
    return recorded(MARITAL_STATUS_LABELS[text]);
  }
  return recorded(text || display || code);
}

function pluckDeceased(patient) {
  if (!patient || typeof patient !== 'object') {
    return null;
  }
  if (typeof patient.deceasedDateTime === 'string' && patient.deceasedDateTime.trim()) {
    return recorded(formatIsoDateShort(patient.deceasedDateTime));
  }
  if (patient.deceasedBoolean === true) {
    return recorded('Yes');
  }
  return null;
}

function pluckEmail(patient) {
  var telecoms = (patient && Array.isArray(patient.telecom)) ? patient.telecom : [];
  for (var i = 0; i < telecoms.length; i++) {
    if (telecoms[i] && telecoms[i].system === 'email' && typeof telecoms[i].value === 'string' && telecoms[i].value.trim()) {
      return recorded(telecoms[i].value.trim());
    }
  }
  return null;
}

function pluckAddress(patient) {
  var addresses = (patient && Array.isArray(patient.address)) ? patient.address : [];
  if (addresses.length === 0) {
    return null;
  }
  var chosen = null;
  for (var i = 0; i < addresses.length; i++) {
    if (addresses[i] && addresses[i].use === 'home') {
      chosen = addresses[i];
      break;
    }
  }
  if (!chosen) {
    chosen = addresses[0];
  }
  if (!chosen || typeof chosen !== 'object') {
    return null;
  }
  var parts = [];
  if (typeof chosen.city === 'string' && chosen.city.trim()) {
    parts.push(chosen.city.trim());
  }
  if (typeof chosen.state === 'string' && chosen.state.trim()) {
    parts.push(chosen.state.trim());
  }
  if (parts.length > 0) {
    return recorded(parts.join(', '));
  }
  if (typeof chosen.postalCode === 'string' && chosen.postalCode.trim()) {
    return recorded(chosen.postalCode.trim());
  }
  if (typeof chosen.country === 'string' && chosen.country.trim()) {
    return recorded(chosen.country.trim());
  }
  if (typeof chosen.text === 'string' && chosen.text.trim()) {
    return recorded(chosen.text.trim());
  }
  if (Array.isArray(chosen.line) && chosen.line[0]) {
    return recorded(String(chosen.line[0]).trim());
  }
  return null;
}

// ---------------------------------------------------------------------------
// Karyotype assumption
// ---------------------------------------------------------------------------

// When a deployment enables it, the header may show a karyotype inferred
// from a recorded sex where none has been recorded for the person. The value
// is flagged as inferred and is never saved. This function decides which
// record the inference is drawn from: a recorded birth sex when there is one,
// administrative gender only when no birth sex is recorded. Only the female
// and male values map to a karyotype; anything else yields no inference.
//
// Returns { sex: 'female' | 'male', inferredFrom: 'birth sex' | 'gender' } or null.
function karyotypeAssumptionBasis(input) {
  var facts = input || {};
  var fromBirthSex = { F: 'female', M: 'male' }[facts.birthSexCode];
  if (facts.birthSexCode) {
    // When a birth sex is recorded, administrative gender is not consulted,
    // including when the recorded value is 'unknown' or 'not disclosed'.
    return fromBirthSex ? { sex: fromBirthSex, inferredFrom: 'birth sex' } : null;
  }
  if (facts.gender === 'female' || facts.gender === 'male') {
    return { sex: facts.gender, inferredFrom: 'gender' };
  }
  return null;
}

module.exports = {
  DEFAULT_PROFILE_ID: DEFAULT_PROFILE_ID,
  PREFERENCE_PATH: PREFERENCE_PATH,
  FIELD_CATALOG: FIELD_CATALOG,
  ADDITIONAL_DETAIL_KEYS: ADDITIONAL_DETAIL_KEYS,
  ETHICS_CATEGORIES: ETHICS_CATEGORIES,
  DEFAULT_RACE_PROFILES: DEFAULT_RACE_PROFILES,
  normalizeFields: normalizeFields,
  normalizeProfile: normalizeProfile,
  buildDefaultProfile: buildDefaultProfile,
  listProfiles: listProfiles,
  listRaceProfiles: listRaceProfiles,
  fhirPathsForFields: fhirPathsForFields,
  normalizePreference: normalizePreference,
  resolveHeaderFields: resolveHeaderFields,
  pluckPronouns: pluckPronouns,
  pluckGenderIdentity: pluckGenderIdentity,
  pluckRace: pluckRace,
  pluckEthnicity: pluckEthnicity,
  pluckFitzpatrick: pluckFitzpatrick,
  pluckLanguage: pluckLanguage,
  pluckMaritalStatus: pluckMaritalStatus,
  pluckDeceased: pluckDeceased,
  pluckEmail: pluckEmail,
  pluckAddress: pluckAddress,
  FITZPATRICK_BY_US_CORE_RACE: FITZPATRICK_BY_US_CORE_RACE,
  FITZPATRICK_LOINC_LABELS: FITZPATRICK_LOINC_LABELS,
  LANGUAGE_LABELS: LANGUAGE_LABELS,
  MARITAL_STATUS_LABELS: MARITAL_STATUS_LABELS,
  karyotypeAssumptionBasis: karyotypeAssumptionBasis
};
