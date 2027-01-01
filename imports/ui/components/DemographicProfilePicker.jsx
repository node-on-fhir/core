// imports/ui/components/DemographicProfilePicker.jsx
//
// Shared radio-list selector for Sex & Gender and Race / Ethnicity display
// modalities. Used by both /onramping (collapsible checklist rows) and
// PatientHeaderDisplayDialog so both surfaces stay visually and functionally
// aligned.

import React, { useState } from 'react';
import { Box, Button, Chip, Collapse, Link, Radio, Typography } from '@mui/material';
import CodeIcon from '@mui/icons-material/Code';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';

export const STANDARDS_DISCLAIMER =
  'The following standards of care have varying levels of documentation and formalization, ' +
  'and are subject to modification and clarification as we refine the representations.';

function fieldSummary(fields) {
  return (fields || []).map(function(field) { return field.label; }).join(' · ');
}

// Build a compact, realistic FHIR R4 JSON example showing how a record is
// modeled for a given profile's fields.
function buildFhirExample(profile) {
  const keys = (profile.fields || []).map(function(f) { return f.key; });
  const extensions = [];
  const patient = {
    resourceType: 'Patient',
    id: 'example',
    name: [{ family: 'Doe', given: ['Alex'] }]
  };

  if (keys.indexOf('birthDate') !== -1 || keys.indexOf('age') !== -1) {
    patient.birthDate = '1985-06-15';
  }
  if (keys.indexOf('gender') !== -1) {
    patient.gender = 'female';
  }
  if (keys.indexOf('birthSex') !== -1) {
    extensions.push({
      url: 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-birthsex',
      valueCode: 'F'
    });
  }
  if (keys.indexOf('sex') !== -1) {
    extensions.push({
      url: 'http://hl7.org/fhir/StructureDefinition/patient-sexForClinicalUse',
      extension: [
        {
          url: 'value',
          valueCodeableConcept: {
            coding: [{
              system: 'http://terminology.hl7.org/CodeSystem/sex-for-clinical-use',
              code: 'female',
              display: 'Female'
            }]
          }
        }
      ]
    });
  }
  if (keys.indexOf('genderIdentity') !== -1) {
    extensions.push({
      url: 'http://hl7.org/fhir/StructureDefinition/individual-genderIdentity',
      extension: [
        {
          url: 'value',
          valueCodeableConcept: {
            coding: [{
              system: 'http://snomed.info/sct',
              code: '446141000124107',
              display: 'Female'
            }]
          }
        }
      ]
    });
  }
  if (keys.indexOf('pronouns') !== -1) {
    extensions.push({
      url: 'http://hl7.org/fhir/StructureDefinition/individual-pronouns',
      extension: [
        {
          url: 'value',
          valueCodeableConcept: {
            coding: [{
              system: 'http://loinc.org',
              code: 'LA29519-8',
              display: 'she/her/her/hers/herself'
            }]
          }
        }
      ]
    });
  }
  if (keys.indexOf('fitzpatrick') !== -1 || (keys.indexOf('race') !== -1 && profile.id === 'fitzpatrick-scale')) {
    extensions.push({
      url: 'http://hl7.org/fhir/StructureDefinition/patient-skinPhototype',
      valueCodeableConcept: {
        coding: [{
          system: 'http://loinc.org',
          code: 'LA15255-5',
          display: 'Fitzpatrick Skin Type III'
        }]
      }
    });
  } else if (keys.indexOf('race') !== -1) {
    extensions.push({
      url: 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-race',
      extension: [
        { url: 'ombCategory', valueCoding: { system: 'urn:oid:2.16.840.1.113883.6.238', code: '2106-3', display: 'White' } },
        { url: 'text', valueString: 'White' }
      ]
    });
  }
  if (keys.indexOf('ethnicity') !== -1) {
    if (profile.id === 'genetic-allele-groups') {
      extensions.push({
        url: 'http://hl7.org/fhir/StructureDefinition/patient-geneticAncestry',
        valueCodeableConcept: {
          text: 'Northern & Western European (EUR-CEU)'
        }
      });
    } else if (profile.id === 'ethnicity') {
      extensions.push({
        url: 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-ethnicity',
        extension: [
          { url: 'text', valueString: 'Mediterranean, Italian' }
        ]
      });
    } else {
      extensions.push({
        url: 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-ethnicity',
        extension: [
          { url: 'ombCategory', valueCoding: { system: 'urn:oid:2.16.840.1.113883.6.238', code: '2186-5', display: 'Not Hispanic or Latino' } },
          { url: 'text', valueString: 'Not Hispanic or Latino' }
        ]
      });
    }
  }

  if (extensions.length > 0) {
    patient.extension = extensions;
  }

  if (keys.indexOf('karyotype') !== -1) {
    const karyotypeObs = {
      resourceType: 'Observation',
      status: 'final',
      code: {
        coding: [{ system: 'http://loinc.org', code: '62389-2', display: 'Karyotype' }]
      },
      subject: { reference: 'Patient/example' },
      valueCodeableConcept: { text: '46,XX' }
    };
    return JSON.stringify([patient, karyotypeObs], null, 2);
  }

  return JSON.stringify(patient, null, 2);
}

export function DemographicProfilePicker({
  id,
  ariaLabel = 'Display profiles',
  profiles = [],
  selectedId = '',
  onSelect,
  showDisclaimer = true,
  showFhirExample = true,
  disabled = false
}) {
  const [expandedExampleId, setExpandedExampleId] = useState(null);

  function toggleExample(event, profileId) {
    event.stopPropagation();
    setExpandedExampleId(function(current) {
      return current === profileId ? null : profileId;
    });
  }

  return (
    <Box>
      {showDisclaimer && (
        <Typography
          variant="caption"
          sx={{
            display: 'block',
            color: 'text.secondary',
            fontStyle: 'italic',
            mb: 1.5,
            px: 1
          }}
        >
          {STANDARDS_DISCLAIMER}
        </Typography>
      )}
      <Box
        id={id}
        role="radiogroup"
        aria-label={ariaLabel}
        sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}
      >
        {profiles.map(function(profile) {
          const selected = profile.id === selectedId;
          const source = profile.source || null;
          const exampleOpen = expandedExampleId === profile.id;

          return (
            <Box
              key={profile.id}
              data-testid={'profileOption-' + profile.id}
              sx={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 1,
                py: 1,
                px: 1,
                borderRadius: 1,
                cursor: disabled ? 'default' : 'pointer',
                opacity: disabled ? 0.65 : 1,
                backgroundColor: selected ? 'action.selected' : 'transparent',
                '&:hover': disabled ? undefined : {
                  backgroundColor: selected ? 'action.selected' : 'action.hover'
                }
              }}
              onClick={function() {
                if (!disabled && onSelect) { onSelect(profile.id); }
              }}
            >
              <Radio
                checked={selected}
                disabled={disabled}
                onChange={function() {
                  if (!disabled && onSelect) { onSelect(profile.id); }
                }}
                value={profile.id}
                inputProps={{ 'aria-label': profile.title }}
                size="small"
                sx={{ mt: -0.5 }}
              />
              <Box sx={{ minWidth: 0, flex: 1 }}>
                <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap' }}>
                  <Typography variant="body1" sx={{ fontWeight: selected ? 600 : 500 }}>
                    {profile.title}
                  </Typography>
                  {Array.isArray(profile.ethics) && profile.ethics.length > 0 && (
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flexWrap: 'wrap', justifyContent: 'flex-end', ml: 'auto' }}>
                      {profile.ethics.map(function(tag) {
                        return (
                          <Chip
                            key={tag}
                            label={tag}
                            size="small"
                            variant="outlined"
                            sx={{
                              height: 20,
                              fontSize: 11,
                              color: 'text.secondary',
                              borderColor: 'divider'
                            }}
                          />
                        );
                      })}
                    </Box>
                  )}
                </Box>

                <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap' }}>
                  <Typography variant="body2" sx={{ color: 'text.secondary', fontSize: 12.5 }}>
                    {fieldSummary(profile.fields)}
                  </Typography>
                  {showFhirExample && (
                    <Button
                      size="small"
                      variant="text"
                      startIcon={exampleOpen ? <ExpandLessIcon sx={{ fontSize: 14 }} /> : <CodeIcon sx={{ fontSize: 14 }} />}
                      onClick={function(e) { toggleExample(e, profile.id); }}
                      sx={{
                        minWidth: 0,
                        py: 0,
                        px: 0.75,
                        fontSize: 11,
                        textTransform: 'none',
                        color: 'text.secondary',
                        ml: 'auto'
                      }}
                    >
                      {exampleOpen ? 'Hide FHIR example' : 'FHIR example'}
                    </Button>
                  )}
                </Box>

                {profile.description ? (
                  <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5, fontSize: 13 }}>
                    {profile.description}
                  </Typography>
                ) : null}

                {source ? (
                  <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mt: 0.5 }}>
                    {source.reading}
                    {source.url ? (
                      <React.Fragment>
                        {source.reading ? ' ' : ''}
                        <Link
                          href={source.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={function(event) { event.stopPropagation(); }}
                        >
                          Source
                        </Link>
                      </React.Fragment>
                    ) : null}
                    {source.readOn ? ' (read ' + source.readOn + ')' : ''}
                  </Typography>
                ) : null}

                {showFhirExample && (
                  <Collapse in={exampleOpen} unmountOnExit>
                    <Box
                      component="pre"
                      onClick={function(e) { e.stopPropagation(); }}
                      sx={function(theme) {
                        return {
                          mt: 1,
                          mb: 0.5,
                          p: 1.5,
                          borderRadius: 1,
                          border: '1px solid',
                          borderColor: 'divider',
                          bgcolor: theme.palette.mode === 'dark' ? 'rgba(0, 0, 0, 0.35)' : 'rgba(0, 0, 0, 0.04)',
                          color: 'text.primary',
                          fontFamily: 'monospace',
                          fontSize: 11.5,
                          lineHeight: 1.45,
                          overflowX: 'auto',
                          cursor: 'text',
                          userSelect: 'text'
                        };
                      }}
                    >
                      {buildFhirExample(profile)}
                    </Box>
                  </Collapse>
                )}
              </Box>
            </Box>
          );
        })}
      </Box>
    </Box>
  );
}

export default DemographicProfilePicker;
