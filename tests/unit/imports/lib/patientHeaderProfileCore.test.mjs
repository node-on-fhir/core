// tests/unit/imports/lib/patientHeaderProfileCore.test.mjs
//
// Unit tests for the patient-header display profile core: profile and
// preference validation, which fields the header resolves to, the readers for
// pronouns / gender identity / race / ethnicity, and the karyotype assumption
// rule. Bare-checkout tier (node --test, no npm install).
//
// Run: npm run test:patient-header-profiles

import { test } from 'node:test';
import assert from 'node:assert/strict';
import core from '../../../../imports/lib/patientHeaderProfileCore.js';

const {
  DEFAULT_PROFILE_ID,
  FIELD_CATALOG,
  normalizeFields,
  normalizeProfile,
  buildDefaultProfile,
  listProfiles,
  listRaceProfiles,
  normalizePreference,
  resolveHeaderFields,
  pluckPronouns,
  pluckGenderIdentity,
  pluckRace,
  pluckEthnicity,
  pluckFitzpatrick,
  pluckLanguage,
  pluckMaritalStatus,
  pluckDeceased,
  pluckEmail,
  pluckAddress,
  karyotypeAssumptionBasis
} = core;

function keys(fields) {
  return fields.map(function(field) { return field.key; });
}

// ---------------------------------------------------------------------------
// fields and profiles

test('fields: unknown keys are dropped, duplicates kept once, labels default to the catalog', function() {
  const fields = normalizeFields(['birthDate', 'notAField', { key: 'gender', label: '  Gender identity  ' }, 'birthDate', { key: 'pronouns' }, 42, null]);
  assert.deepEqual(fields, [
    { key: 'birthDate', label: 'Birth Date' },
    { key: 'gender', label: 'Gender identity' },
    { key: 'pronouns', label: 'Pronouns' }
  ]);
  assert.deepEqual(normalizeFields(undefined), []);
});

test('profile: needs an id, a title and at least one known field', function() {
  assert.equal(normalizeProfile(null), null);
  assert.equal(normalizeProfile({ title: 'No id', fields: ['age'] }), null);
  assert.equal(normalizeProfile({ id: 'x', fields: ['age'] }), null);
  assert.equal(normalizeProfile({ id: 'x', title: 'No fields', fields: ['nope'] }), null);
  const profile = normalizeProfile({ id: 'x', title: 'X', fields: ['age'], version: 2 });
  assert.deepEqual(profile, { id: 'x', title: 'X', description: '', fields: [{ key: 'age', label: 'Age' }], version: '2' });
});

test('profile: attribution is kept, and only web links survive', function() {
  const profile = normalizeProfile({
    id: 'x', title: 'X', fields: ['age'],
    source: { reading: 'Our reading of a published position', url: 'https://example.org/position', readOn: '2026-11-29' }
  });
  assert.deepEqual(profile.source, { reading: 'Our reading of a published position', url: 'https://example.org/position', readOn: '2026-11-29' });

  const unsafe = normalizeProfile({ id: 'y', title: 'Y', fields: ['age'], source: { reading: 'r', url: 'javascript:alert(1)' } });
  assert.equal(unsafe.source.url, '');
  assert.equal(normalizeProfile({ id: 'z', title: 'Z', fields: ['age'], source: {} }).source, undefined);
});

test('built-in profile mirrors the existing demographic policy', function() {
  // Policy defaults: gender and birth sex shown, sex and karyotype not.
  assert.deepEqual(keys(buildDefaultProfile({ showGender: true, showBirthSex: true, showSex: false, showKaryotype: false }).fields),
    ['identifier', 'birthDate', 'birthSex', 'gender', 'phone']);
  // Everything on: the order the header has always used.
  assert.deepEqual(keys(buildDefaultProfile({ showGender: true, showBirthSex: true, showSex: true, showKaryotype: true }).fields),
    ['identifier', 'karyotype', 'birthDate', 'birthSex', 'gender', 'sex', 'phone']);
  assert.deepEqual(keys(buildDefaultProfile({ showGender: false, showBirthSex: false }).fields),
    ['identifier', 'birthDate', 'phone']);
  // Flags are read by truthiness, as the header read them before profiles.
  assert.deepEqual(keys(buildDefaultProfile({ showGender: 1, showBirthSex: 0, showKaryotype: 'yes' }).fields),
    ['identifier', 'karyotype', 'birthDate', 'gender', 'phone']);
});

test('listProfiles: an id that is also an object property name is not lost', function() {
  const profiles = listProfiles([{ id: 'constructor', title: 'C', fields: ['age'] }, { id: 'toString', title: 'T', fields: ['age'] }], {});
  assert.deepEqual(profiles.map(function(profile) { return profile.id; }), [DEFAULT_PROFILE_ID, 'constructor', 'toString']);
});

test('customized list keeps the labels it was given', function() {
  const resolved = resolveHeaderFields({
    profiles: listProfiles([], {}),
    preference: { profileId: DEFAULT_PROFILE_ID, customized: true, customFields: [{ key: 'gender', label: 'Administrative gender' }, 'age'] }
  });
  assert.deepEqual(resolved.fields, [{ key: 'gender', label: 'Administrative gender' }, { key: 'age', label: 'Age' }]);
});

test('listProfiles: built-in first, then configured in order; bad and clashing entries skipped', function() {
  const profiles = listProfiles([
    { id: 'b', title: 'B', fields: ['age'] },
    { id: DEFAULT_PROFILE_ID, title: 'Impostor', fields: ['age'] },
    { id: 'a', title: 'A', fields: ['birthDate'] },
    { id: 'b', title: 'B again', fields: ['pronouns'] },
    { title: 'broken' }
  ], {});
  assert.deepEqual(profiles.map(function(profile) { return profile.id; }), [DEFAULT_PROFILE_ID, 'b', 'a']);
  assert.equal(profiles[0].title, 'Installation');
  assert.equal(profiles[1].title, 'B');
  assert.equal(listProfiles(undefined, {}).length, 1);
});

// ---------------------------------------------------------------------------
// preference and resolution

test('preference: always a complete object; customized needs a field list', function() {
  assert.deepEqual(normalizePreference(null), { profileId: null, customized: false, customFields: [] });
  assert.deepEqual(normalizePreference({ profileId: 'x', customized: true, customFields: [] }),
    { profileId: 'x', customized: false, customFields: [] });
  assert.deepEqual(normalizePreference({ profileId: 'x', customized: true, customFields: ['age', 'bogus'] }),
    { profileId: 'x', customized: true, customFields: [{ key: 'age', label: 'Age' }] });
});

test('resolve: nothing saved and nothing configured leaves the header as it was', function() {
  const policy = { showGender: true, showBirthSex: true, showSex: false, showKaryotype: false };
  const resolved = resolveHeaderFields({ profiles: listProfiles([], policy), preference: null });
  assert.equal(resolved.profileId, DEFAULT_PROFILE_ID);
  assert.equal(resolved.customized, false);
  assert.deepEqual(keys(resolved.fields), ['identifier', 'birthDate', 'birthSex', 'gender', 'phone']);
  assert.deepEqual(keys(resolveHeaderFields({ policy: policy }).fields), ['identifier', 'birthDate', 'birthSex', 'gender', 'phone']);
});

test('resolve: own choice, then deployment default, then built-in', function() {
  const profiles = listProfiles([
    { id: 'one', title: 'One', fields: ['age', 'pronouns'] },
    { id: 'two', title: 'Two', fields: ['birthDate', 'karyotype'] }
  ], {});
  assert.equal(resolveHeaderFields({ profiles: profiles, preference: { profileId: 'two' }, defaultProfileId: 'one' }).profileId, 'two');
  assert.equal(resolveHeaderFields({ profiles: profiles, preference: null, defaultProfileId: 'one' }).profileId, 'one');
  assert.equal(resolveHeaderFields({ profiles: profiles, preference: null }).profileId, DEFAULT_PROFILE_ID);
});

test('resolve: a choice that no longer exists falls through instead of emptying the header', function() {
  const profiles = listProfiles([{ id: 'one', title: 'One', fields: ['age'] }], {});
  const resolved = resolveHeaderFields({ profiles: profiles, preference: { profileId: 'removed' }, defaultProfileId: 'also-removed' });
  assert.equal(resolved.profileId, DEFAULT_PROFILE_ID);
  assert.ok(resolved.fields.length > 0);
});

test('resolve: a customized list wins and leaves the profile itself untouched', function() {
  const profiles = listProfiles([{ id: 'one', title: 'One', fields: ['age', 'pronouns'] }], {});
  const resolved = resolveHeaderFields({
    profiles: profiles,
    preference: { profileId: 'one', customized: true, customFields: ['pronouns', 'birthDate'] }
  });
  assert.equal(resolved.customized, true);
  assert.equal(resolved.profileId, 'one');
  assert.deepEqual(keys(resolved.fields), ['pronouns', 'birthDate']);
  assert.deepEqual(keys(profiles[1].fields), ['age', 'pronouns']);
});

test('catalog: every field has a key and a label, and keys are unique', function() {
  const seen = {};
  FIELD_CATALOG.forEach(function(field) {
    assert.ok(field.key && field.label);
    assert.equal(seen[field.key], undefined);
    seen[field.key] = true;
  });
});

// ---------------------------------------------------------------------------
// readers

test('pronouns and gender identity read the recorded value only', function() {
  const patient = {
    extension: [
      { url: 'http://hl7.org/fhir/StructureDefinition/individual-pronouns', extension: [{ url: 'value', valueCodeableConcept: { coding: [{ code: 'LA29519-8', display: 'she/her/her/hers/herself' }] } }] },
      { url: 'http://hl7.org/fhir/StructureDefinition/individual-genderIdentity', extension: [{ url: 'value', valueCodeableConcept: { text: 'Female' } }] }
    ]
  };
  assert.deepEqual(pluckPronouns(patient), { label: 'she/her/her/hers/herself', confirmed: true });
  assert.deepEqual(pluckGenderIdentity(patient), { label: 'Female', confirmed: true });
  assert.equal(pluckPronouns({ gender: 'female' }), null); // never assumed from gender
  assert.equal(pluckGenderIdentity({ gender: 'female' }), null);
  assert.equal(pluckPronouns(null), null);
});

test('gender identity falls back to the US Core extension', function() {
  const patient = { extension: [{ url: 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-genderIdentity', valueCodeableConcept: { coding: [{ code: '446141000124107', display: 'Identifies as female gender' }] } }] };
  assert.deepEqual(pluckGenderIdentity(patient), { label: 'Identifies as female gender', confirmed: true });
});

test('race and ethnicity prefer the recorded text, else join the categories', function() {
  const withText = { extension: [{ url: 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-race', extension: [
    { url: 'ombCategory', valueCoding: { code: '2106-3', display: 'White' } },
    { url: 'text', valueString: 'White, Irish' }
  ] }] };
  assert.deepEqual(pluckRace(withText), { label: 'White, Irish', confirmed: true });

  const categoriesOnly = { extension: [{ url: 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-ethnicity', extension: [
    { url: 'ombCategory', valueCoding: { code: '2186-5', display: 'Not Hispanic or Latino' } }
  ] }] };
  assert.deepEqual(pluckEthnicity(categoriesOnly), { label: 'Not Hispanic or Latino', confirmed: true });
  assert.equal(pluckRace({}), null);
  assert.equal(pluckEthnicity({ extension: [] }), null);
});

// ---------------------------------------------------------------------------
// karyotype assumption

test('karyotype assumption: a recorded birth sex takes precedence over gender', function() {
  assert.deepEqual(karyotypeAssumptionBasis({ birthSexCode: 'M', gender: 'female' }), { sex: 'male', inferredFrom: 'birth sex' });
  assert.deepEqual(karyotypeAssumptionBasis({ birthSexCode: 'F', gender: 'male' }), { sex: 'female', inferredFrom: 'birth sex' });
});

test('karyotype assumption: gender is used only when no birth sex is recorded', function() {
  assert.deepEqual(karyotypeAssumptionBasis({ gender: 'female' }), { sex: 'female', inferredFrom: 'gender' });
  assert.deepEqual(karyotypeAssumptionBasis({ birthSexCode: '', gender: 'male' }), { sex: 'male', inferredFrom: 'gender' });
});

test('karyotype assumption: nothing is assumed from an unknown or undisclosed birth sex, or an ambiguous gender', function() {
  assert.equal(karyotypeAssumptionBasis({ birthSexCode: 'UNK', gender: 'female' }), null);
  assert.equal(karyotypeAssumptionBasis({ birthSexCode: 'ASKU', gender: 'male' }), null);
  assert.equal(karyotypeAssumptionBasis({ gender: 'other' }), null);
  assert.equal(karyotypeAssumptionBasis({ gender: 'unknown' }), null);
  assert.equal(karyotypeAssumptionBasis({}), null);
  assert.equal(karyotypeAssumptionBasis(null), null);
});

test('resolve: orthogonal raceProfileId merges its fields onto the sex/gender profile without duplicates', function() {
  const profiles = listProfiles([
    { id: 'biohacking', title: 'Biohacking', fields: ['birthDate', 'karyotype', 'sex', 'gender'] }
  ], {});
  const raceProfiles = listRaceProfiles();
  const resolved = resolveHeaderFields({
    profiles: profiles,
    raceProfiles: raceProfiles,
    preference: { profileId: 'biohacking', raceProfileId: 'fitzpatrick-scale' }
  });
  assert.equal(resolved.profileId, 'biohacking');
  assert.equal(resolved.raceProfileId, 'fitzpatrick-scale');
  assert.deepEqual(resolved.fields, [
    { key: 'birthDate', label: 'Birth Date' },
    { key: 'karyotype', label: 'Karyotype' },
    { key: 'sex', label: 'Sex' },
    { key: 'gender', label: 'Gender' },
    { key: 'fitzpatrick', label: 'Fitzpatrick I–VI' }
  ]);
});

test('pluckRace and pluckEthnicity fall back to Fitzpatrick skinPhototype and geneticAncestry extensions', function() {
  const fitz = {
    extension: [{
      url: 'http://hl7.org/fhir/StructureDefinition/patient-skinPhototype',
      valueCodeableConcept: { coding: [{ code: 'LA15255-5', display: 'Fitzpatrick Skin Type III' }] }
    }]
  };
  const ancestry = {
    extension: [{
      url: 'http://hl7.org/fhir/StructureDefinition/patient-geneticAncestry',
      valueCodeableConcept: { text: 'Northern & Western European (EUR-CEU)' }
    }]
  };
  assert.deepEqual(pluckRace(fitz), { label: 'Fitzpatrick Skin Type III', confirmed: true });
  assert.deepEqual(pluckEthnicity(ancestry), { label: 'Northern & Western European (EUR-CEU)', confirmed: true });
});

// ---------------------------------------------------------------------------
// Fitzpatrick phototype (recorded + provisional US Core race estimate)

test('pluckFitzpatrick: recorded patient-skinPhototype wins over race and is confirmed', function() {
  const patient = {
    extension: [
      {
        url: 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-race',
        extension: [{ url: 'ombCategory', valueCoding: { code: '2106-3', display: 'White' } }]
      },
      {
        url: 'http://hl7.org/fhir/StructureDefinition/patient-skinPhototype',
        valueCodeableConcept: { coding: [{ system: 'http://loinc.org', code: 'LA15255-5', display: 'Fitzpatrick Skin Type III' }] }
      }
    ]
  };
  assert.deepEqual(pluckFitzpatrick(patient, { inferFromRace: true }), { label: 'III', confirmed: true });
  assert.deepEqual(
    pluckFitzpatrick({
      extension: [{
        url: 'http://hl7.org/fhir/StructureDefinition/patient-skinPhototype',
        valueCodeableConcept: { text: 'Fitzpatrick Skin Type IV' }
      }]
    }),
    { label: 'IV', confirmed: true }
  );
});

test('pluckFitzpatrick: maps US Core OMB race codes to provisional Fitzpatrick ranges', function() {
  function racePatient(code, display) {
    return {
      extension: [{
        url: 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-race',
        extension: [
          { url: 'ombCategory', valueCoding: { system: 'urn:oid:2.16.840.1.113883.6.238', code: code, display: display } },
          { url: 'text', valueString: display }
        ]
      }]
    };
  }

  assert.deepEqual(pluckFitzpatrick(racePatient('2106-3', 'White'), { inferFromRace: true }), { label: 'I–II', confirmed: false, inferredFrom: 'race' });
  assert.deepEqual(pluckFitzpatrick(racePatient('2028-9', 'Asian'), { inferFromRace: true }), { label: 'III–IV', confirmed: false, inferredFrom: 'race' });
  assert.deepEqual(pluckFitzpatrick(racePatient('1002-5', 'American Indian or Alaska Native'), { inferFromRace: true }), { label: 'III–IV', confirmed: false, inferredFrom: 'race' });
  assert.deepEqual(pluckFitzpatrick(racePatient('2076-8', 'Native Hawaiian or Other Pacific Islander'), { inferFromRace: true }), { label: 'IV–V', confirmed: false, inferredFrom: 'race' });
  assert.deepEqual(pluckFitzpatrick(racePatient('2054-5', 'Black or African American'), { inferFromRace: true }), { label: 'V–VI', confirmed: false, inferredFrom: 'race' });

  // Inference disabled returns null when no phototype is recorded.
  assert.equal(pluckFitzpatrick(racePatient('2106-3', 'White'), { inferFromRace: false }), null);
  assert.equal(pluckFitzpatrick(racePatient('2106-3', 'White')), null);
});

test('pluckFitzpatrick: handles text-only race, Hispanic/Latino fallback, and refuses ambiguous/undisclosed race', function() {
  const textOnly = {
    extension: [{
      url: 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-race',
      extension: [{ url: 'text', valueString: 'White' }]
    }]
  };
  assert.deepEqual(pluckFitzpatrick(textOnly, { inferFromRace: true }), { label: 'I–II', confirmed: false, inferredFrom: 'race' });

  const hispanicOnly = {
    extension: [{
      url: 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-ethnicity',
      extension: [{ url: 'ombCategory', valueCoding: { code: '2135-2', display: 'Hispanic or Latino' } }]
    }]
  };
  assert.deepEqual(pluckFitzpatrick(hispanicOnly, { inferFromRace: true }), { label: 'III–IV', confirmed: false, inferredFrom: 'ethnicity' });

  const declined = {
    extension: [{
      url: 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-race',
      extension: [{ url: 'ombCategory', valueCoding: { code: 'ASKU', display: 'Asked but unknown' } }]
    }]
  };
  assert.equal(pluckFitzpatrick(declined, { inferFromRace: true }), null);

  const multiracial = {
    extension: [{
      url: 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-race',
      extension: [
        { url: 'ombCategory', valueCoding: { code: '2106-3', display: 'White' } },
        { url: 'ombCategory', valueCoding: { code: '2054-5', display: 'Black or African American' } }
      ]
    }]
  };
  assert.equal(pluckFitzpatrick(multiracial, { inferFromRace: true }), null);
});

// ---------------------------------------------------------------------------
// Additional Patient demographics (language, marital status, deceased, email, address)

test('pluckLanguage: prefers preferred=true communication, maps BCP-47 codes, tolerates text/display', function() {
  const patient = {
    communication: [
      { language: { coding: [{ code: 'es' }] } },
      { preferred: true, language: { coding: [{ code: 'en-US' }] } }
    ]
  };
  assert.deepEqual(pluckLanguage(patient), { label: 'English (US)', confirmed: true });
  assert.deepEqual(
    pluckLanguage({ communication: [{ language: { text: 'Japanese' } }] }),
    { label: 'Japanese', confirmed: true }
  );
  assert.deepEqual(
    pluckLanguage({ communication: [{ language: { coding: [{ code: 'es-MX', display: 'Spanish (Mexico)' }] } }] }),
    { label: 'Spanish (Mexico)', confirmed: true }
  );
  assert.equal(pluckLanguage({}), null);
});

test('pluckMaritalStatus: maps HL7 v3 codes and preserves descriptive text/display', function() {
  assert.deepEqual(
    pluckMaritalStatus({ maritalStatus: { coding: [{ code: 'M' }] } }),
    { label: 'Married', confirmed: true }
  );
  assert.deepEqual(
    pluckMaritalStatus({ maritalStatus: { coding: [{ code: 'S', display: 'Never Married' }] } }),
    { label: 'Never Married', confirmed: true }
  );
  assert.deepEqual(
    pluckMaritalStatus({ maritalStatus: { text: 'W' } }),
    { label: 'Widowed', confirmed: true }
  );
  assert.equal(pluckMaritalStatus({}), null);
});

test('pluckDeceased: formats deceasedDateTime, handles deceasedBoolean, and hides living patients', function() {
  assert.deepEqual(
    pluckDeceased({ deceasedDateTime: '2024-03-14T10:30:00Z' }),
    { label: 'Mar 14, 2024', confirmed: true }
  );
  assert.deepEqual(
    pluckDeceased({ deceasedBoolean: true }),
    { label: 'Yes', confirmed: true }
  );
  assert.equal(pluckDeceased({ deceasedBoolean: false }), null);
  assert.equal(pluckDeceased({}), null);
});

test('pluckEmail and pluckAddress: extract contact email and compact city/state address', function() {
  const patient = {
    telecom: [
      { system: 'phone', value: '555-0100' },
      { system: 'email', value: 'wilma@example.org' }
    ],
    address: [
      { use: 'work', city: 'Chicago', state: 'IL' },
      { use: 'home', city: 'Madison', state: 'WI', postalCode: '53703' }
    ]
  };
  assert.deepEqual(pluckEmail(patient), { label: 'wilma@example.org', confirmed: true });
  assert.deepEqual(pluckAddress(patient), { label: 'Madison, WI', confirmed: true });
  assert.equal(pluckEmail({}), null);
  assert.equal(pluckAddress({}), null);
});

test('resolve: additionalFields append orthogonally without duplicates and allow explicit empty override', function() {
  const profiles = listProfiles([
    { id: 'biohacking', title: 'Biohacking', fields: ['birthDate', 'karyotype', 'gender'] }
  ], {});
  const raceProfiles = listRaceProfiles();

  const resolved = resolveHeaderFields({
    profiles: profiles,
    raceProfiles: raceProfiles,
    preference: {
      profileId: 'biohacking',
      raceProfileId: 'fitzpatrick-scale',
      additionalFields: ['language', 'maritalStatus', 'deceased', 'gender'] // duplicate 'gender' dropped
    }
  });
  assert.deepEqual(keys(resolved.fields), ['birthDate', 'karyotype', 'gender', 'fitzpatrick', 'language', 'maritalStatus', 'deceased']);

  // Explicit empty additionalFields overrides deployment defaultAdditionalFields.
  const cleared = resolveHeaderFields({
    profiles: profiles,
    defaultAdditionalFields: ['language', 'deceased'],
    preference: { profileId: 'biohacking', additionalFields: [] }
  });
  assert.deepEqual(keys(cleared.fields), ['birthDate', 'karyotype', 'gender']);
});
