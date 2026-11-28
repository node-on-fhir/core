// npmPackages/provider-directory/lib/umlsKey.mjs
//
// Pure helpers for the National Library of Medicine (NLM) Value Set Authority
// Center (VSAC). UMLS keys belong to one person each, so the app ships without
// one. No Meteor or npm imports: runs under node --test.

// Health Care Provider Taxonomy (NUCC), as expanded by VSAC.
export const NUCC_OID = '2.16.840.1.114222.4.11.1066';

const VSAC_FHIR_BASE = 'https://cts.nlm.nih.gov/fhir';

// Digits and dots only, first arc 0-2, no empty or zero-padded arcs. The value
// goes into a URL path, so nothing else is let through.
export function isValidOid(value) {
  if (typeof value !== 'string' || value.length > 64) {
    return false;
  }
  return /^[0-2](\.(0|[1-9][0-9]*))+$/.test(value);
}

function usable(value) {
  return typeof value === 'string' ? value.trim() : '';
}

// Which key to use, in order: the caller's own saved key, the settings file
// (current name, then the old name), then the environment.
export function pickUmlsKey(candidates) {
  const input = candidates || {};
  const ordered = [
    { apiKey: usable(input.accountKey), source: 'account' },
    { apiKey: usable(input.settingsVsacKey), source: 'settings' },
    { apiKey: usable(input.settingsLegacyKey), source: 'settings' },
    { apiKey: usable(input.envKey), source: 'environment' }
  ];
  const found = ordered.find(function(candidate) { return candidate.apiKey.length > 0; });
  return found || { apiKey: '', source: null };
}

// VSAC wants HTTP Basic with the literal user name "apikey".
export function vsacAuthHeader(apiKey) {
  return 'Basic ' + btoa('apikey:' + apiKey);
}

export function vsacValueSetUrl(oid) {
  return VSAC_FHIR_BASE + '/ValueSet/' + oid;
}

export function vsacExpandUrl(oid) {
  return vsacValueSetUrl(oid) + '/$expand';
}

// The only part of a key that is ever shown.
export function keySuffix(apiKey) {
  const value = usable(apiKey);
  return value.length > 8 ? value.slice(-4) : '';
}
