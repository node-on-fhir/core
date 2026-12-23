// imports/ui-fhir/patients/PatientPreview.jsx

import React from 'react';

import {
  Avatar,
  Chip,
  Divider,
  Typography,
  Box
} from '@mui/material';

import { get } from 'lodash';
import moment from 'moment';

var genderLabels = {
  'male': 'Male',
  'female': 'Female',
  'other': 'Other',
  'unknown': 'Unknown'
};

var maritalStatusLabels = {
  'S': 'Single',
  'M': 'Married',
  'D': 'Divorced',
  'W': 'Widowed',
  'P': 'Domestic Partner',
  'U': 'Unknown'
};

var sexAtBirthLabels = {
  'M': 'Male',
  'F': 'Female',
  'UNK': 'Unknown',
  'ASKU': 'Choose Not to Disclose'
};

function PatientPreview({ resource, resourceId, embedded }) {
  var patient = resource || {};

  // Name
  var givenName = get(patient, 'name[0].given[0]', '');
  var familyName = get(patient, 'name[0].family', '');
  var fullName = get(patient, 'name[0].text', '') || [givenName, familyName].filter(Boolean).join(' ');

  // Demographics
  var gender = get(patient, 'gender', '');
  var genderLabel = get(genderLabels, gender, gender);
  var birthDate = get(patient, 'birthDate', '');
  var formattedBirthDate = birthDate ? moment(birthDate).format('MMMM D, YYYY') : '';

  // Calculate age
  var age = '';
  if (birthDate) {
    age = moment().diff(moment(birthDate), 'years') + ' years';
  }

  // Active status
  var isActive = get(patient, 'active', true);

  // Identifier (MRN)
  var mrn = get(patient, 'identifier[0].value', '');

  // Birth Sex extension
  var birthSexValue = '';
  var birthSexExt = (patient.extension || []).find(function(e) {
    return e.url === 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-birthsex';
  });
  if (birthSexExt) {
    birthSexValue = birthSexExt.valueCode || '';
  }
  var birthSexLabel = get(sexAtBirthLabels, birthSexValue, birthSexValue);

  // Karyotype extension
  var karyotypeDisplay = '';
  var karyotypeExt = (patient.extension || []).find(function(e) {
    return e.url === 'http://hl7.org/fhir/StructureDefinition/patient-karyotype';
  });
  if (karyotypeExt && karyotypeExt.valueCodeableConcept && karyotypeExt.valueCodeableConcept.coding && karyotypeExt.valueCodeableConcept.coding[0]) {
    karyotypeDisplay = karyotypeExt.valueCodeableConcept.coding[0].display || '';
  }

  // Marital Status
  var maritalStatusCode = get(patient, 'maritalStatus.coding[0].code', '');
  var maritalStatusLabel = get(maritalStatusLabels, maritalStatusCode, '') || get(patient, 'maritalStatus.coding[0].display', '');

  // Language
  var language = get(patient, 'communication[0].language.coding[0].display', '') || get(patient, 'communication[0].language.coding[0].code', '');

  // Contact information
  var telecoms = get(patient, 'telecom', []);

  // Address
  var addressLine = get(patient, 'address[0].line[0]', '');
  var city = get(patient, 'address[0].city', '');
  var state = get(patient, 'address[0].state', '');
  var postalCode = get(patient, 'address[0].postalCode', '');
  var country = get(patient, 'address[0].country', '');
  var addressParts = [addressLine, city, state, postalCode, country].filter(Boolean);
  var fullAddress = addressParts.join(', ');

  var isExistingPatient = resourceId && resourceId !== 'new';

  // Current photo: Patient.photo[0], by url or inline bytes
  var photoUrl = get(patient, 'photo[0].url', '');
  if (!photoUrl && get(patient, 'photo[0].data')) {
    photoUrl = 'data:' + get(patient, 'photo[0].contentType', 'image/jpeg') + ';base64,' + get(patient, 'photo[0].data');
  }

  // Demographics, in reading order; only the fields the record has
  var facts = [
    { label: 'Date of Birth', value: formattedBirthDate },
    { label: 'MRN', value: mrn },
    { label: 'Language', value: language },
    { label: 'Birth Sex', value: birthSexLabel },
    { label: 'Karyotype', value: karyotypeDisplay },
    { label: 'Marital Status', value: maritalStatusLabel }
  ].filter(function(fact) { return !!fact.value; });

  var contacts = telecoms.filter(function(t) { return t && t.value; });

  // label over value, left-aligned, as many columns as fit
  var factGridSx = { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', columnGap: 3, rowGap: 2 };

  function renderFact(label, value, key) {
    return (
      <Box key={key} sx={{ minWidth: 0 }}>
        <Typography variant="overline" color="text.secondary" sx={{ display: 'block', lineHeight: 1.6 }}>
          {label}
        </Typography>
        <Typography variant="body1" sx={{ fontWeight: 500, overflowWrap: 'anywhere' }}>
          {value}
        </Typography>
      </Box>
    );
  }

  return (
    <Box sx={{ maxWidth: '8.5in', mx: 'auto', py: 2 }}>
      {/* Photo, name, age and gender; active status on the right */}
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 3 }}>
        <Avatar id="patientPreviewPhoto" src={photoUrl || undefined} variant="rounded" alt={fullName || 'Patient photo'}
          sx={{ width: 88, height: 88, flexShrink: 0, border: '1px solid', borderColor: 'divider' }} />
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography variant="h5" sx={{ fontWeight: 500, overflowWrap: 'anywhere' }}>
            {fullName || 'Unnamed Patient'}
          </Typography>
          {(age || genderLabel) && (
            <Typography variant="subtitle1" color="text.secondary">
              {[genderLabel, age].filter(Boolean).join(' \u2022 ')}
            </Typography>
          )}
        </Box>
        <Chip
          label={isActive ? 'Active' : 'Inactive'}
          color={isActive ? 'success' : 'default'}
          size="small"
          sx={{ alignSelf: 'flex-start' }}
        />
      </Box>

      <Divider />

      {/* Demographics */}
      {facts.length > 0 && (
        <>
          <Box sx={Object.assign({ py: 2.5 }, factGridSx)}>
            {facts.map(function(fact) { return renderFact(fact.label, fact.value, fact.label); })}
          </Box>
          <Divider />
        </>
      )}

      {/* Contact Information */}
      {contacts.length > 0 && (
        <>
          <Box sx={{ py: 2.5 }}>
            <Typography variant="subtitle2" color="text.secondary" sx={{ mb: 1.5 }}>
              Contact Information
            </Typography>
            <Box sx={factGridSx}>
              {contacts.map(function(t, idx) {
                var label = (t.system || 'contact') + (t.use ? ' (' + t.use + ')' : '');
                return renderFact(label, t.value, idx);
              })}
            </Box>
          </Box>
          <Divider />
        </>
      )}

      {/* Address */}
      {fullAddress && (
        <>
          <Box sx={{ py: 2.5 }}>
            <Typography variant="subtitle2" color="text.secondary" sx={{ mb: 1.5 }}>
              Address
            </Typography>
            <Typography variant="body1" sx={{ fontWeight: 500 }}>
              {addressLine && (
                <>{addressLine}<br /></>
              )}
              {[city, state, postalCode].filter(Boolean).join(', ')}
              {country && (
                <><br />{country}</>
              )}
            </Typography>
          </Box>
          <Divider />
        </>
      )}

      {/* Footer with patient ID */}
      {isExistingPatient && (
        <Box sx={{ pt: 2 }}>
          <Typography variant="caption" color="text.secondary">
            Patient ID: {resourceId}
          </Typography>
        </Box>
      )}
    </Box>
  );
}

export default PatientPreview;
