// /Volumes/MobileDev/Code/honeycomb/imports/lib/PatientSexGender.js
//
// Single source of truth for Patient sex/gender/karyotype value sets, labels,
// and extraction. Isomorphic (no Meteor deps) so it can be unit-tested and used
// from client, server, and the DICOM mapper alike.
//
// Terminology stack this module owns (deliberately kept as FOUR independent
// concepts — a Patient may carry all of them without them agreeing):
//   - Patient.gender ............ administrative gender (FHIR normative, worldwide)
//   - us-core-birthsex .......... sex assigned at birth (valueCode M/F/UNK/ASKU)
//   - us-core-sex ............... Sex for Clinical Use / SFCU (USCDI v7 direction)
//   - patient-karyotype ......... genotype (custom extension, SNOMED CodeableConcept)
//
// Pluckers return { code, label, confirmed, inferredFrom } or null when there is
// nothing to show. `confirmed: false` means the value was EXTRAPOLATED from other
// data (not recorded) and must be surfaced as provisional and never written back.

import patientHeaderProfileCore from './patientHeaderProfileCore.js';

const { karyotypeAssumptionBasis } = patientHeaderProfileCore;

// Dependency-free dot-path reader so this module runs on a bare checkout
// without lodash/node_modules (same tier as patientHeaderProfileCore.js).
function get(obj, path, fallback){
  if(obj === null || obj === undefined){
    return fallback;
  }
  const parts = String(path).split('.');
  let cur = obj;
  for(let i = 0; i < parts.length; i++){
    if(cur === null || cur === undefined){
      return fallback;
    }
    cur = cur[parts[i]];
  }
  return cur === undefined ? fallback : cur;
}

// ---------------------------------------------------------------------------
// Extension URLs + code systems
// ---------------------------------------------------------------------------
export const US_CORE_BIRTHSEX_URL = 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-birthsex';
export const US_CORE_SEX_URL      = 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-sex';
export const US_CORE_INDIVIDUAL_SEX_URL = 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-individual-sex';
export const PATIENT_SEX_FOR_CLINICAL_USE_URL = 'http://hl7.org/fhir/StructureDefinition/patient-sexForClinicalUse';
export const PATIENT_SPCU_URL = 'http://hl7.org/fhir/StructureDefinition/patient-sexParameterForClinicalUse';
export const PATIENT_KARYOTYPE_URL = 'http://hl7.org/fhir/StructureDefinition/patient-karyotype';

export const SNOMED_SYSTEM = 'http://snomed.info/sct';
export const SEX_FOR_CLINICAL_USE_SYSTEM = 'http://terminology.hl7.org/CodeSystem/sex-for-clinical-use';

// ---------------------------------------------------------------------------
// Value sets (with display labels)
// ---------------------------------------------------------------------------

// Patient.gender — FHIR administrative-gender
export const ADMINISTRATIVE_GENDER = [
  { value: 'male',    label: 'Male' },
  { value: 'female',  label: 'Female' },
  { value: 'other',   label: 'Other' },
  { value: 'unknown', label: 'Unknown' }
];

// us-core-birthsex valueCode
export const BIRTH_SEX_OPTIONS = [
  { value: 'M',    label: 'Male' },
  { value: 'F',    label: 'Female' },
  { value: 'UNK',  label: 'Unknown' },
  { value: 'ASKU', label: 'Choose Not to Disclose' }
];

// us-core-sex — Sex for Clinical Use (SFCU).
//
// VALUE-SET CHURN NOTICE: USCDI v7 (draft) restricts "Sex" to a TWO-code SNOMED
// value set (Female 248152002 / Male 248153007). That is expected to overcorrect
// — it recreates the intersex/undisclosed erasure the gender approach avoided —
// so a v8+ is likely to re-expand toward something neither ultra-restrictive nor
// ultra-permissive. This map is the single extension point for that churn: it
// tolerates the SFCU CodeSystem codes, the v7 SNOMED codes, and bare values, each
// resolving to a label. To adopt a future value set, add its codes here only.
export const SEX_FOR_CLINICAL_USE_OPTIONS = [
  { value: 'male-typical',   label: 'Male (typical)' },
  { value: 'female-typical', label: 'Female (typical)' },
  { value: 'specified',      label: 'Specified' },
  { value: 'unknown',        label: 'Unknown' }
];

// USCDI v7 restricted SNOMED value set — kept explicit for traceability.
export const USCDI_V7_SEX = {
  '248152002': 'Female',
  '248153007': 'Male'
};

// SNOMED CT sex findings used across US Core Sex (VSAC 2.16.840.1.113762.1.4.1240.3),
// US Core Individual Sex / Federal Administrative Sex (2.16.840.1.113762.1.4.1021.121),
// C-CDA Sex Observation, and international FHIR patient demographic extensions.
export const SNOMED_SEX_CODES = {
  '248152002': 'Female',            // Female (finding)
  '248153007': 'Male',              // Male (finding)
  '184115007': 'Unknown',           // Patient sex unknown (finding)
  '261665006': 'Unknown',           // Unknown (qualifier value)
  '32570681000036106': 'Indeterminate', // Indeterminate sex (finding)
  '32570691000036108': 'Intersex',  // Intersex (finding)
  '74964007': 'Other',              // Other (qualifier value)
  '407374003': 'Transsexual',       // Transsexual (finding)
  '407376001': 'Male-to-female',    // Male-to-female transsexual (finding)
  '407377005': 'Female-to-male',    // Female-to-male transsexual (finding)
  '33791000087105': 'Non-binary',   // Identifies as nonbinary gender (finding)
  '446141000124107': 'Female',      // Identifies as female gender (finding)
  '446151000124109': 'Male',        // Identifies as male gender (finding)
  '446131000124102': 'Non-conforming' // Identifies as non-conforming gender (finding)
};

// HL7 DataAbsentReason, NullFlavor, and bare sex codes seen on us-core-sex.
export const SEX_FALLBACK_LABELS = {
  'asked-declined': 'Asked, Declined',
  'asked-unknown': 'Unknown',
  'not-asked': 'Not Asked',
  'unknown': 'Unknown',
  'UNK': 'Unknown',
  'ASKU': 'Choose Not to Disclose',
  'OTH': 'Other',
  'M': 'Male',
  'F': 'Female',
  'male': 'Male',
  'female': 'Female',
  'other': 'Other'
};

// patient-karyotype — SNOMED valueCodeableConcept. Single source shared with the
// patient edit form (PatientFormView / PatientDetail).
export const KARYOTYPE_OPTIONS = [
  { value: '734002005', label: 'XX' },
  { value: '734003000', label: 'XY' },
  { value: '80427008',  label: 'X0 (Turner Syndrome)' },
  { value: '41979000',  label: 'XXY (Klinefelter Syndrome)' },
  { value: '20704005',  label: "XYY (Jacob's Syndrome)" },
  { value: '30699003',  label: 'XXX (Triple X Syndrome)' },
  { value: '261665006', label: 'Unknown' },
  { value: 'OTH',       label: 'Other' }
];

// Karyotype inferred from a recorded sex where no karyotype is recorded
// (display-only, never persisted, shown with a warning icon). Keyed by
// 'female' / 'male'; see karyotypeAssumptionBasis for which record the
// inference is drawn from. The constant's name predates that rule.
export const KARYOTYPE_BY_GENDER = {
  female: '734002005', // XX (Typical Female)
  male:   '734003000'  // XY (Typical Male)
};

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------
function labelFor(options, code, fallback){
  if(!code){
    return fallback;
  }
  const match = options.find(function(option){ return option.value === code; });
  if(match){
    return match.label;
  }
  return (fallback !== undefined) ? fallback : code;
}

function normalizeCode(raw){
  if(raw === undefined || raw === null){
    return '';
  }
  return String(raw).trim();
}

function findExtension(patient, url){
  const extensions = get(patient, 'extension', []);
  if(!Array.isArray(extensions)){
    return null;
  }
  return extensions.find(function(ext){ return get(ext, 'url') === url; }) || null;
}

// ---------------------------------------------------------------------------
// Pluckers
// ---------------------------------------------------------------------------

// Patient.gender → { code, label, confirmed: true } | null
export function pluckGender(patient){
  const code = normalizeCode(get(patient, 'gender', ''));
  if(!code){
    return null;
  }
  const label = labelFor(ADMINISTRATIVE_GENDER, code, null) || SNOMED_SEX_CODES[code] || code;
  return { code: code, label: label, confirmed: true };
}

// us-core-birthsex → recorded value, else (opt-in) inferred from Patient.gender.
// Inference is marked `confirmed: false` + `inferredFrom: 'gender'` and must never
// be persisted back to the resource.
export function pluckBirthSex(patient, options){
  options = options || {};

  const ext = findExtension(patient, US_CORE_BIRTHSEX_URL);
  const code = normalizeCode(get(ext, 'valueCode', ''));
  if(code){
    const label = labelFor(BIRTH_SEX_OPTIONS, code, null) || SNOMED_SEX_CODES[code] || code;
    return { code: code, label: label, confirmed: true };
  }

  if(options.inferFromGender){
    const gender = get(patient, 'gender', '');
    const inferred = { male: 'M', female: 'F' }[gender]; // only the unambiguous mappings
    if(inferred){
      return {
        code: inferred,
        label: labelFor(BIRTH_SEX_OPTIONS, inferred, inferred),
        confirmed: false,
        inferredFrom: 'gender'
      };
    }
  }

  return null;
}

// us-core-sex / us-core-individual-sex / sex-for-clinical-use → { code, label, confirmed: true } | null. No inference.
export function pluckSexForClinicalUse(patient){
  const ext = findExtension(patient, US_CORE_SEX_URL)
    || findExtension(patient, US_CORE_INDIVIDUAL_SEX_URL)
    || findExtension(patient, PATIENT_SPCU_URL)
    || findExtension(patient, PATIENT_SEX_FOR_CLINICAL_USE_URL);
  if(!ext){
    return null;
  }

  // Tolerate valueCodeableConcept, valueCoding (US Core Individual Sex),
  // bare valueCode (US Core Sex), or complex nested `value` sub-extension (SPCU).
  let code = normalizeCode(get(ext, 'valueCodeableConcept.coding.0.code', ''));
  let display = get(ext, 'valueCodeableConcept.coding.0.display', '')
    || get(ext, 'valueCodeableConcept.text', '');

  if(!code){
    code = normalizeCode(get(ext, 'valueCoding.code', ''));
    display = display || get(ext, 'valueCoding.display', '');
  }
  if(!code){
    code = normalizeCode(get(ext, 'valueCode', ''));
  }
  if(!code && Array.isArray(ext.extension)){
    const valueSub = ext.extension.find(function(sub){ return get(sub, 'url') === 'value'; });
    if(valueSub){
      code = normalizeCode(get(valueSub, 'valueCodeableConcept.coding.0.code', ''))
        || normalizeCode(get(valueSub, 'valueCoding.code', ''))
        || normalizeCode(get(valueSub, 'valueCode', ''));
      display = display
        || get(valueSub, 'valueCodeableConcept.coding.0.display', '')
        || get(valueSub, 'valueCodeableConcept.text', '')
        || get(valueSub, 'valueCoding.display', '');
    }
  }
  if(!code){
    return null;
  }

  // Resolve a human label across the tolerated encodings (SFCU codes, SNOMED CT,
  // DataAbsentReason / NullFlavor / bare administrative codes, or recorded display).
  let label = labelFor(SEX_FOR_CLINICAL_USE_OPTIONS, code, null);
  if(!label){
    label = SNOMED_SEX_CODES[code] || USCDI_V7_SEX[code] || SEX_FALLBACK_LABELS[code] || display || code;
  }
  return { code: code, label: label, confirmed: true };
}

// patient-karyotype → recorded value, else (opt-in) an inferred one. The
// inference is drawn from a RECORDED birth sex when there is one, and from
// administrative gender only when no birth sex is recorded. The option is still
// named inferFromGender (and the policy flag inferKaryotypeFromGender) so
// existing settings keep working. The result is marked
// `confirmed: false` + `inferredFrom: 'birth sex' | 'gender'` and must never be
// persisted back to the resource.
export function pluckKaryotype(patient, options){
  options = options || {};

  const ext = findExtension(patient, PATIENT_KARYOTYPE_URL);
  const coding = ext ? get(ext, 'valueCodeableConcept.coding.0', null) : null;
  if(coding){
    const code = get(coding, 'code', '');
    const display = get(coding, 'display', '');
    if(code || display){
      return { code: code, label: display || labelFor(KARYOTYPE_OPTIONS, code, code), confirmed: true };
    }
  }

  if(options.inferFromGender){
    const birthSexExtension = findExtension(patient, US_CORE_BIRTHSEX_URL);
    const basis = karyotypeAssumptionBasis({
      birthSexCode: get(birthSexExtension, 'valueCode', ''),
      gender: get(patient, 'gender', '')
    });
    const inferred = basis ? KARYOTYPE_BY_GENDER[basis.sex] : null; // only the unambiguous mappings
    if(inferred){
      return {
        code: inferred,
        label: labelFor(KARYOTYPE_OPTIONS, inferred, inferred),
        confirmed: false,
        inferredFrom: basis.inferredFrom
      };
    }
  }

  return null;
}
