// npmPackages/patient-matching/lib/matchInput.js
//
// What a patient-match request may carry, and what a match response gives back
// (CareCommons security assessment 2026-12-23, NF-1).
//
// The match method and both HTTP routes used to put the Patient object the
// caller sent straight into a Mongo selector, so
// { identifier: [{ system: { $ne: null }, value: { $ne: null } }] } matched
// every patient, and a name went into `new RegExp(...)` unescaped. The rules:
//
//   - only the demographic fields a match uses are read (name, birthDate,
//     gender, identifier, address, telecom); everything else is ignored;
//   - every value read must be a plain string of bounded length; an object, an
//     operator key ($ne, $regex, ...) or an over-long value is refused;
//   - selectors are built here from the cleaned strings, and text that goes
//     into a RegExp is escaped;
//   - a match result carries the demographics a caller needs to tell
//     candidates apart, and never a government identifier (SSN, driver's
//     licence, passport) held on the stored record.
//
// Pure, zero imports (npmPackages/patient-matching/tests/matchInput.test.mjs).

export const MAX_TEXT_LENGTH = 200;
export const MAX_LIST_ITEMS = 10;
export const MAX_MATCH_RESULTS = 50;

const GENDERS = ['male', 'female', 'other', 'unknown'];
const BIRTH_DATE = /^\d{4}(-\d{2}(-\d{2})?)?$/;

// Identifier systems and type codes that name a government-issued identifier.
const SENSITIVE_IDENTIFIER_SYSTEMS = [
  'http://hl7.org/fhir/sid/us-ssn',
  'urn:oid:2.16.840.1.113883.4.1',
  'http://hl7.org/fhir/sid/us-itin',
  'urn:oid:2.16.840.1.113883.4.2',
  'http://hl7.org/fhir/sid/us-dl',
  'http://hl7.org/fhir/sid/passport'
];
const SENSITIVE_IDENTIFIER_SYSTEM_PREFIXES = [
  'urn:oid:2.16.840.1.113883.4.3.',          // state-issued driver's licence / id
  'http://hl7.org/fhir/sid/passport-'        // passport, per country
];
const SENSITIVE_IDENTIFIER_TYPE_CODES = ['SS', 'SB', 'SSN4', 'SSN5', 'ITIN', 'DL', 'STID', 'PPN'];

// Error thrown for a request that cannot be used. `code` is 'invalid-params'
// so a method can rethrow it as a Meteor.Error and a route can answer 400.
export class MatchInputError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MatchInputError';
    this.code = 'invalid-params';
  }
}

function refuse(message) {
  throw new MatchInputError(message);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

// Escape text so it can sit inside a RegExp as a literal.
export function escapeRegExp(text) {
  return String(text === undefined || text === null ? '' : text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// The first operator key ('$ne', '$where', ...) anywhere inside a value, a
// marker for a value that is not plain JSON data, or null.
export function findOperatorKey(value, depth) {
  const level = typeof depth === 'number' ? depth : 0;
  if (level > 8) {
    return '(nested too deeply)';
  }
  if (value === null || typeof value !== 'object') {
    return null;
  }
  if (Array.isArray(value)) {
    if (value.length > 200) {
      return '(list too long)';
    }
    for (let index = 0; index < value.length; index++) {
      const found = findOperatorKey(value[index], level + 1);
      if (found) {
        return found;
      }
    }
    return null;
  }
  if (!isPlainObject(value)) {
    return '(not a plain object)';
  }
  const keys = Object.keys(value);
  for (let index = 0; index < keys.length; index++) {
    const key = keys[index];
    if (key.charAt(0) === '$') {
      return key;
    }
    const found = findOperatorKey(value[key], level + 1);
    if (found) {
      return found;
    }
  }
  return null;
}

// A plain string of bounded length, or undefined when absent or empty.
function text(value, name) {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  if (typeof value !== 'string') {
    refuse(name + ' must be a string.');
  }
  if (value.length > MAX_TEXT_LENGTH) {
    refuse(name + ' is too long.');
  }
  return value;
}

function list(value, name) {
  if (value === undefined || value === null) {
    return [];
  }
  const items = Array.isArray(value) ? value : [value];
  if (items.length > MAX_LIST_ITEMS) {
    refuse(name + ' has too many entries.');
  }
  return items;
}

function entry(value, name) {
  if (!isPlainObject(value)) {
    refuse(name + ' must be an object.');
  }
  return value;
}

function compact(object) {
  const result = {};
  Object.keys(object).forEach(function(key) {
    const value = object[key];
    if (value !== undefined && !(Array.isArray(value) && value.length === 0)) {
      result[key] = value;
    }
  });
  return result;
}

// The Patient a caller sent, reduced to the plain-string demographics a match
// uses. Throws MatchInputError for anything that is not plain data.
export function sanitizeMatchPatient(input) {
  if (!isPlainObject(input)) {
    refuse('patient must be an object.');
  }
  const operator = findOperatorKey(input);
  if (operator) {
    refuse('patient may not contain ' + operator + '.');
  }

  const names = list(input.name, 'patient.name').map(function(raw, index) {
    const name = entry(raw, 'patient.name[' + index + ']');
    return compact({
      family: text(name.family, 'patient.name.family'),
      given: list(name.given, 'patient.name.given').map(function(given) {
        return text(given, 'patient.name.given');
      }).filter(Boolean),
      text: text(name.text, 'patient.name.text')
    });
  }).filter(function(name) { return Object.keys(name).length > 0; });

  const birthDate = text(input.birthDate, 'patient.birthDate');
  if (birthDate !== undefined && !BIRTH_DATE.test(birthDate)) {
    refuse('patient.birthDate must be a date (YYYY, YYYY-MM or YYYY-MM-DD).');
  }

  let gender = text(input.gender, 'patient.gender');
  if (gender !== undefined) {
    gender = gender.toLowerCase();
    if (!GENDERS.includes(gender)) {
      refuse('patient.gender must be one of: ' + GENDERS.join(', ') + '.');
    }
  }

  const identifiers = list(input.identifier, 'patient.identifier').map(function(raw, index) {
    const identifier = entry(raw, 'patient.identifier[' + index + ']');
    return compact({
      system: text(identifier.system, 'patient.identifier.system'),
      value: text(identifier.value, 'patient.identifier.value')
    });
  }).filter(function(identifier) { return typeof identifier.value === 'string'; });

  const addresses = list(input.address, 'patient.address').map(function(raw, index) {
    const address = entry(raw, 'patient.address[' + index + ']');
    return compact({
      line: list(address.line, 'patient.address.line').map(function(line) {
        return text(line, 'patient.address.line');
      }).filter(Boolean),
      city: text(address.city, 'patient.address.city'),
      state: text(address.state, 'patient.address.state'),
      postalCode: text(address.postalCode, 'patient.address.postalCode'),
      country: text(address.country, 'patient.address.country')
    });
  }).filter(function(address) { return Object.keys(address).length > 0; });

  const telecoms = list(input.telecom, 'patient.telecom').map(function(raw, index) {
    const telecom = entry(raw, 'patient.telecom[' + index + ']');
    return compact({
      system: text(telecom.system, 'patient.telecom.system'),
      value: text(telecom.value, 'patient.telecom.value'),
      use: text(telecom.use, 'patient.telecom.use')
    });
  }).filter(function(telecom) { return typeof telecom.value === 'string'; });

  return compact({
    resourceType: 'Patient',
    name: names,
    birthDate: birthDate,
    gender: gender,
    identifier: identifiers,
    address: addresses,
    telecom: telecoms
  });
}

function identifierClause(identifier) {
  const elementMatch = { value: identifier.value };
  if (typeof identifier.system === 'string') {
    elementMatch.system = identifier.system;
  }
  return { identifier: { $elemMatch: elementMatch } };
}

function exactText(value) {
  return new RegExp('^' + escapeRegExp(value) + '$', 'i');
}

// Candidate selector for a probabilistic match: any record sharing an
// identifier, a family name, a given name or the birth date with the request.
// `clean` must come from sanitizeMatchPatient. Returns null when the request
// carries nothing to search on (the caller refuses it; it must not fall back
// to "every patient").
export function buildCandidateSelector(clean) {
  const clauses = [];
  (clean.identifier || []).forEach(function(identifier) {
    clauses.push(identifierClause(identifier));
  });
  (clean.name || []).forEach(function(name) {
    if (name.family) {
      clauses.push({ 'name.family': exactText(name.family) });
    }
    (name.given || []).forEach(function(given) {
      clauses.push({ 'name.given': exactText(given) });
    });
  });
  if (clean.birthDate) {
    clauses.push({ birthDate: clean.birthDate });
  }
  if (clauses.length === 0) {
    return null;
  }
  return { $or: clauses };
}

// Selector for the demographic routes, which require every supplied field to
// agree: name (exact, or "contains" when options.contains is true, always
// case-insensitive and escaped), birth date and gender. Returns null when the
// request carries none of them.
export function buildDemographicSelector(clean, options) {
  const contains = options && options.contains === true;
  const pattern = function(value) {
    return contains ? new RegExp(escapeRegExp(value), 'i') : exactText(value);
  };
  const selector = {};
  const name = (clean.name || [])[0] || {};
  if (name.family) {
    selector['name.family'] = pattern(name.family);
  }
  if (name.given && name.given.length > 0) {
    selector['name.given'] = pattern(name.given[0]);
  }
  if (clean.birthDate) {
    selector.birthDate = clean.birthDate;
  }
  if (Object.keys(selector).length === 0) {
    return null;
  }
  if (clean.gender) {
    selector.gender = clean.gender;
  }
  return selector;
}

// A whole number between 1 and maximum; anything else is the fallback.
export function clampResultCount(value, fallback, maximum) {
  const ceiling = Number.isInteger(maximum) && maximum > 0 ? Math.min(maximum, MAX_MATCH_RESULTS) : MAX_MATCH_RESULTS;
  const start = Number.isInteger(fallback) && fallback > 0 ? Math.min(fallback, ceiling) : Math.min(10, ceiling);
  if (!Number.isInteger(value) || value < 1) {
    return start;
  }
  return Math.min(value, ceiling);
}

// Whether a stored identifier is a government-issued one (SSN, ITIN, driver's
// licence, state id, passport) that a match result or a patient list must not
// carry.
export function isSensitiveIdentifier(identifier) {
  if (!identifier || typeof identifier !== 'object') {
    return false;
  }
  const system = typeof identifier.system === 'string' ? identifier.system.toLowerCase() : '';
  if (SENSITIVE_IDENTIFIER_SYSTEMS.includes(system)) {
    return true;
  }
  if (SENSITIVE_IDENTIFIER_SYSTEM_PREFIXES.some(function(prefix) { return system.indexOf(prefix) === 0; })) {
    return true;
  }
  const codings = identifier.type && Array.isArray(identifier.type.coding) ? identifier.type.coding : [];
  return codings.some(function(coding) {
    return coding && typeof coding.code === 'string' && SENSITIVE_IDENTIFIER_TYPE_CODES.includes(coding.code.toUpperCase());
  });
}

function pick(source, keys) {
  const result = {};
  keys.forEach(function(key) {
    if (source && source[key] !== undefined && source[key] !== null) {
      result[key] = source[key];
    }
  });
  return result;
}

// The Patient resource a match result carries: the demographics needed to tell
// candidates apart, the record's FHIR id, and its non-government identifiers.
// Not the stored record: no SSN / licence / passport, no extensions, contacts,
// photo, links, or anything else on the chart.
export function minimalMatchResource(patient) {
  const source = patient && typeof patient === 'object' ? patient : {};
  const resource = { resourceType: 'Patient' };
  if (typeof source.id === 'string' && source.id.length > 0) {
    resource.id = source.id;
  } else if (typeof source._id === 'string') {
    resource.id = source._id;
  }
  if (typeof source.active === 'boolean') {
    resource.active = source.active;
  }
  const identifiers = (Array.isArray(source.identifier) ? source.identifier : []).filter(function(identifier) {
    return identifier && typeof identifier === 'object' && !isSensitiveIdentifier(identifier);
  }).map(function(identifier) {
    return pick(identifier, ['use', 'type', 'system', 'value']);
  });
  if (identifiers.length > 0) {
    resource.identifier = identifiers;
  }
  const names = (Array.isArray(source.name) ? source.name : []).map(function(name) {
    return pick(name, ['use', 'text', 'family', 'given', 'prefix', 'suffix']);
  });
  if (names.length > 0) {
    resource.name = names;
  }
  if (typeof source.birthDate === 'string') {
    resource.birthDate = source.birthDate;
  }
  if (typeof source.gender === 'string') {
    resource.gender = source.gender;
  }
  const addresses = (Array.isArray(source.address) ? source.address : []).map(function(address) {
    return pick(address, ['use', 'type', 'line', 'city', 'state', 'postalCode', 'country']);
  });
  if (addresses.length > 0) {
    resource.address = addresses;
  }
  const telecoms = (Array.isArray(source.telecom) ? source.telecom : []).map(function(telecom) {
    return pick(telecom, ['system', 'value', 'use']);
  });
  if (telecoms.length > 0) {
    resource.telecom = telecoms;
  }
  return resource;
}

// Numeric match weights a caller may override; anything else is dropped.
export function sanitizeWeights(input) {
  const weights = {};
  if (!isPlainObject(input)) {
    return weights;
  }
  ['identifier', 'name', 'birthDate', 'gender', 'address', 'telecom'].forEach(function(key) {
    const value = input[key];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1) {
      weights[key] = value;
    }
  });
  return weights;
}
