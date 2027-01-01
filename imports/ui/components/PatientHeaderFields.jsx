// imports/ui/components/PatientHeaderFields.jsx
//
// The demographic cells of the patient header, rendered from an ordered field
// list (see imports/lib/patientHeaderProfileCore.js). Used by the header
// itself (ProminentHeader) and by the preview in PatientHeaderDisplayDialog,
// so the preview is the real thing and cannot drift from it.
//
// This component only reads the Patient it is given. It never writes.

import React from 'react';

import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Tooltip from '@mui/material/Tooltip';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';

import { get } from 'lodash';
import moment from 'moment';

import { pluckGender, pluckBirthSex, pluckSexForClinicalUse, pluckKaryotype } from '/imports/lib/PatientSexGender';
import patientHeaderProfileCore from '/imports/lib/patientHeaderProfileCore.js';

const {
  pluckPronouns,
  pluckGenderIdentity,
  pluckRace,
  pluckEthnicity,
  pluckFitzpatrick,
  pluckLanguage,
  pluckMaritalStatus,
  pluckDeceased,
  pluckEmail,
  pluckAddress
} = patientHeaderProfileCore;

function textInfo(value){
  return value ? { label: value, confirmed: true } : null;
}

// One demographic cell. Renders nothing when there is no value, unless
// `showEmpty` asks for a "not recorded" placeholder (the dialog preview does,
// so a chosen field is visible even when this record has no value for it).
// A value marked `confirmed === false` is INFERRED from other recorded data:
// shown greyed/italic with a warning icon and a tooltip naming its basis, and
// never written back to the record.
export function DemographicItem({ label, info, showEmpty }){
  if(!info || !info.label){
    if(!showEmpty){
      return null;
    }
    return (
      <Box>
        <Typography variant="caption" sx={{ opacity: 0.7 }}>{label}</Typography>
        <Typography variant="body2" sx={{ fontStyle: 'italic', opacity: 0.5 }}>not recorded</Typography>
      </Box>
    );
  }

  const inferred = info.confirmed === false;
  let tooltipText = '';
  if(inferred){
    let source = info.inferredFrom || 'other data';
    if(info.inferredFrom === 'gender'){
      source = 'administrative gender';
    } else if(info.inferredFrom === 'birth sex'){
      source = 'recorded birth sex';
    } else if(info.inferredFrom === 'race'){
      source = 'recorded race';
    } else if(info.inferredFrom === 'ethnicity'){
      source = 'recorded ethnicity';
    }
    tooltipText = 'Inferred from ' + source + ' — not a recorded value and not saved to the record.';
  }

  return (
    <Box>
      <Typography variant="caption" sx={{ opacity: 0.7 }}>{label}</Typography>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
        <Typography
          variant="body2"
          sx={{ fontStyle: inferred ? 'italic' : 'normal', opacity: inferred ? 0.6 : 1 }}
        >
          {info.label}
        </Typography>
        {inferred && (
          <Tooltip title={tooltipText}>
            <WarningAmberIcon fontSize="small" sx={{ opacity: 0.8 }} />
          </Tooltip>
        )}
      </Box>
    </Box>
  );
}

// Identifier display is type-aware: an MR-typed identifier renders as "MRN",
// other identifiers as their type code; the raw FHIR Patient id only appears
// (labeled "ID") when the record carries no identifiers.
function identifierCell(patient){
  // FHIR identifier is 0..* (an array), but imported and legacy records
  // sometimes carry a bare object or string; normalize so a malformed record
  // cannot crash the header.
  const rawIdentifiers = get(patient, 'identifier', []);
  const identifiers = Array.isArray(rawIdentifiers) ? rawIdentifiers : (rawIdentifiers ? [rawIdentifiers] : []);
  const mrIdentifier = identifiers.find(function(identifier){
    return (get(identifier, 'type.coding', []) || []).some(function(coding){
      return get(coding, 'code') === 'MR';
    });
  });
  let label = 'ID';
  let value = '';
  if(mrIdentifier){
    label = 'MRN';
    value = get(mrIdentifier, 'value', '');
  } else if(identifiers.length > 0){
    label = String(
      get(identifiers[0], 'type.coding.0.code') || get(identifiers[0], 'type.text') || 'Identifier'
    ).toUpperCase();
    value = get(identifiers[0], 'value', '');
  }
  if(!value){
    return { label: 'ID', info: textInfo(get(patient, 'id', '')) };
  }
  return { label: label, info: textInfo(value) };
}

function phoneOf(patient){
  let phone = '';
  const telecoms = get(patient, 'telecom', []);
  (Array.isArray(telecoms) ? telecoms : []).forEach(function(telecom){
    if(get(telecom, 'system') === 'phone'){
      phone = get(telecom, 'value', '');
    }
  });
  return phone;
}

function ageOf(patient){
  const birthDate = get(patient, 'birthDate', '');
  if(!birthDate || !moment(birthDate).isValid()){
    return '';
  }
  // Age is counted to the date of death when one is recorded.
  const deceased = get(patient, 'deceasedDateTime', '');
  const until = (deceased && moment(deceased).isValid()) ? moment(deceased) : moment();
  const years = until.diff(moment(birthDate), 'years');
  return years >= 0 ? String(years) : '';
}

// Resolve one field to { label, info }. `policy` carries the deployment's two
// inference switches (imports/lib/MedicalPolicies.js).
function resolveCell(field, patient, policy){
  const flags = policy || {};
  switch(field.key){
    case 'identifier':
      // The identifier's label always says what kind of identifier this
      // record actually carries (MRN, another type, or the raw id); a profile
      // cannot relabel it, since a fixed label could mislabel the value.
      return identifierCell(patient);
    case 'birthDate': {
      const birthDate = get(patient, 'birthDate', '');
      return { label: field.label, info: textInfo(birthDate ? moment(birthDate).format('MMM DD, YYYY') : '') };
    }
    case 'age':
      return { label: field.label, info: textInfo(ageOf(patient)) };
    case 'karyotype':
      return { label: field.label, info: pluckKaryotype(patient, { inferFromGender: flags.inferKaryotypeFromGender }) };
    case 'birthSex':
      return { label: field.label, info: pluckBirthSex(patient, { inferFromGender: flags.inferBirthSexFromGender }) };
    case 'sex':
      return { label: field.label, info: pluckSexForClinicalUse(patient) };
    case 'gender':
      return { label: field.label, info: pluckGender(patient) };
    case 'genderIdentity':
      return { label: field.label, info: pluckGenderIdentity(patient) };
    case 'pronouns':
      return { label: field.label, info: pluckPronouns(patient) };
    case 'fitzpatrick':
      return { label: field.label, info: pluckFitzpatrick(patient, { inferFromRace: flags.inferFitzpatrickFromRace !== false }) };
    case 'race':
      // Back-compat for settings/preferences that configured Fitzpatrick as
      // { key: 'race', label: 'Fitzpatrick I–VI' } before the dedicated key existed.
      if(/fitzpatrick/i.test(field.label || '')){
        return { label: field.label, info: pluckFitzpatrick(patient, { inferFromRace: flags.inferFitzpatrickFromRace !== false }) };
      }
      return { label: field.label, info: pluckRace(patient) };
    case 'ethnicity':
      return { label: field.label, info: pluckEthnicity(patient) };
    case 'language':
      return { label: field.label, info: pluckLanguage(patient) };
    case 'maritalStatus':
      return { label: field.label, info: pluckMaritalStatus(patient) };
    case 'deceased':
      return { label: field.label, info: pluckDeceased(patient) };
    case 'phone':
      return { label: field.label, info: textInfo(phoneOf(patient)) };
    case 'email':
      return { label: field.label, info: pluckEmail(patient) };
    case 'address':
      return { label: field.label, info: pluckAddress(patient) };
    default:
      return { label: field.label, info: null };
  }
}

export function PatientHeaderFields({ patient, fields, policy, showEmpty }){
  if(!patient){
    return null;
  }
  return (
    <React.Fragment>
      {(fields || []).map(function(field){
        const cell = resolveCell(field, patient, policy);
        return <DemographicItem key={field.key} label={cell.label} info={cell.info} showEmpty={showEmpty} />;
      })}
    </React.Fragment>
  );
}

export default PatientHeaderFields;
