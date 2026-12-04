// imports/ui/DICOM/utils/dicomValueHelpers.js
//
// Small DICOM value helpers the metadata adapter (DcmjsMetadata.js) needs and
// the published @dcmjs-org/fhir package does not export: value coercion for
// naturalized datasets, and the two US Core sex extensions derived from DICOM
// PatientSex. Plain ESM with no imports, so it loads under Meteor and under
// `node --test` alike.

/**
 * Coerce a naturalized value to a trimmed string, or null.
 * Handles scalars, single/multi-value arrays (first value wins), and
 * numbers (IS/DS naturalize to Number).
 */
export function asString(value) {
  if (value === undefined || value === null) {
    return null;
  }
  if (Array.isArray(value)) {
    return value.length > 0 ? asString(value[0]) : null;
  }
  if (typeof value === 'number') {
    return String(value);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  return null;
}

/**
 * Coerce a naturalized value to a finite number, or null.
 */
export function asNumber(value) {
  if (value === undefined || value === null) {
    return null;
  }
  if (Array.isArray(value)) {
    return value.length > 0 ? asNumber(value[0]) : null;
  }
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

/**
 * DICOM PatientSex -> US Core birthsex code (M/F/UNK).
 */
export function sexToBirthSex(dicomSex) {
  const mapping = { M: 'M', F: 'F', O: 'UNK' };
  return mapping[asString(dicomSex)] || 'UNK';
}

/**
 * US Core birthsex extension for a DICOM PatientSex value, or null.
 */
export function birthSexExtension(dicomSex) {
  if (!asString(dicomSex)) {
    return null;
  }
  return {
    url: 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-birthsex',
    valueCode: sexToBirthSex(dicomSex)
  };
}

/**
 * US Core sex extension (sex-for-clinical-use) for a DICOM PatientSex value,
 * or null.
 */
export function sexExtension(dicomSex) {
  const sex = asString(dicomSex);
  if (!sex) {
    return null;
  }
  const mapping = {
    M: 'male-typical',
    F: 'female-typical',
    O: 'specified'
  };
  return {
    url: 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-sex',
    valueCodeableConcept: {
      coding: [
        {
          system: 'http://terminology.hl7.org/CodeSystem/sex-for-clinical-use',
          code: mapping[sex] || 'unknown',
          display: mapping[sex] || 'Unknown'
        }
      ]
    }
  };
}

/**
 * DICOM DA (+ optional TM) -> ISO date or local date-time, or null.
 * "20010101", "102231" -> "2001-01-01T10:22:31". The time is the wall-clock
 * time recorded in the file, with no timezone, which is the shape the metadata
 * stored by this app has always used. (@dcmjs-org/fhir's function of the same
 * name returns the date alone unless the file also states a UTC offset.)
 */
export function dicomDateTimeToIso(dicomDate, dicomTime) {
  const date = asString(dicomDate);
  if (!date || date.length < 8) {
    return null;
  }
  let iso = date.substring(0, 4) + '-' + date.substring(4, 6) + '-' + date.substring(6, 8);
  const time = asString(dicomTime);
  if (time && time.length >= 6) {
    iso += 'T' + time.substring(0, 2) + ':' + time.substring(2, 4) + ':' + time.substring(4, 6);
  }
  return iso;
}
