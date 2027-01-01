// imports/ui/PatientHeaderDisplayDialog.jsx
//
// Opened by the ID-card button in the Header. Lets the signed-in person
// choose how the patient header (ProminentHeader) shows demographics:
//
//   - a live preview of the header, rendered by the same component the real
//     header uses;
//   - a list of display profiles: the built-in one, plus any the deployment
//     supplies in settings.public.patientHeader.profiles;
//   - a Customize switch, to pick and order the fields directly.
//
// The choice is saved per person (not per patient) and changes display only.
// Nothing on any Patient record is changed here. This component takes no
// position on which profile is right; it lists what the deployment offers and
// attributes each profile to the source the deployment gives for it.

import React, { useState, useEffect } from 'react';

import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Divider from '@mui/material/Divider';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import Link from '@mui/material/Link';
import Radio from '@mui/material/Radio';
import Switch from '@mui/material/Switch';
import Typography from '@mui/material/Typography';
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';
import { useTheme as useMuiTheme } from '@mui/material/styles';

import { Meteor } from 'meteor/meteor';
import { Session } from 'meteor/session';
import { useTracker } from 'meteor/react-meteor-data';
import { get } from 'lodash';

import { FhirUtilities } from '../FhirUtilities';
import { PatientHeaderFields } from './components/PatientHeaderFields.jsx';
import { DemographicProfilePicker } from './components/DemographicProfilePicker.jsx';
import { usePatientHeaderDisplay } from './hooks/usePatientHeaderDisplay.js';
import patientHeaderProfileCore from '/imports/lib/patientHeaderProfileCore.js';

const { DEFAULT_PROFILE_ID, FIELD_CATALOG, ADDITIONAL_DETAIL_KEYS, normalizeFields } = patientHeaderProfileCore;

// Shown in the preview when no patient is selected. Fictional, and
// deliberately sparse: it has a name, a birth date and an administrative
// gender, so most fields preview as "not recorded".
const SAMPLE_PATIENT = {
  resourceType: 'Patient',
  id: 'sample',
  name: [{ text: 'Sample Person', family: 'Person', given: ['Sample'] }],
  birthDate: '1980-01-01',
  gender: 'unknown'
};

function fieldSummary(fields){
  return (fields || []).map(function(field){ return field.label; }).join(' · ');
}

export function PatientHeaderDisplayDialog(props) {
  const { open, onClose } = props;
  const muiTheme = useMuiTheme();
  const headerDisplay = usePatientHeaderDisplay();

  const selectedPatient = useTracker(function(){ return Session.get('selectedPatient'); }, []);
  const signedIn = useTracker(function(){ return Boolean(Meteor.userId()); }, []);

  // The draft being edited. It becomes the saved preference only on Save.
  const [profileId, setProfileId] = useState(headerDisplay.resolved.profileId);
  const [raceProfileId, setRaceProfileId] = useState(
    headerDisplay.preference.raceProfileId || headerDisplay.defaultRaceProfileId || ''
  );
  const [additionalFields, setAdditionalFields] = useState(
    headerDisplay.preference.additionalFields || headerDisplay.defaultAdditionalFields || []
  );
  const [customized, setCustomized] = useState(headerDisplay.resolved.customized);
  // The customized list as [{ key, label }], so a profile's own labels are
  // kept when customizing starts from it.
  const [customFields, setCustomFields] = useState([]);
  // True once anything in the draft has been changed in this visit.
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  // Each time the dialog opens, start from what is currently in effect.
  useEffect(function(){
    if(open === true){
      setProfileId(headerDisplay.resolved.profileId);
      setRaceProfileId(headerDisplay.preference.raceProfileId || headerDisplay.defaultRaceProfileId || '');
      setAdditionalFields(headerDisplay.preference.additionalFields || headerDisplay.defaultAdditionalFields || []);
      setCustomized(headerDisplay.resolved.customized);
      setCustomFields(headerDisplay.resolved.fields);
      setTouched(false);
      setError(null);
    }
  }, [open]);

  // Hide the built-in "Installation" fallback when deployment profiles are configured.
  const allProfiles = headerDisplay.profiles;
  const visibleProfiles = allProfiles.length > 1
    ? allProfiles.filter(function(p){ return p.id !== DEFAULT_PROFILE_ID; })
    : allProfiles;
  const raceProfiles = headerDisplay.raceProfiles || [];
  const draftProfile = visibleProfiles.find(function(profile){ return profile.id === profileId; })
    || allProfiles.find(function(profile){ return profile.id === profileId; })
    || visibleProfiles[0];
  const draftRaceProfile = raceProfiles.find(function(profile){ return profile.id === raceProfileId; }) || null;
  const baseProfileKeys = normalizeFields(
    draftProfile.fields.concat(draftRaceProfile ? draftRaceProfile.fields : [])
  ).map(function(field){ return field.key; });
  const profileCombinedFields = normalizeFields(
    draftProfile.fields
      .concat(draftRaceProfile ? draftRaceProfile.fields : [])
      .concat(additionalFields)
  );
  const draftFields = customized
    ? normalizeFields(customFields)
    : profileCombinedFields;
  const customKeys = customFields.map(function(field){ return field.key; });

  const previewPatient = selectedPatient || SAMPLE_PATIENT;
  const previewName = FhirUtilities.pluckName(previewPatient) || get(previewPatient, 'name.0.text', '');

  function chooseProfile(id){
    // Picking a profile shows that profile as published; any customizing is
    // set aside (it is not saved unless Save is pressed while it is on).
    setProfileId(id);
    setCustomized(false);
    setTouched(true);
  }

  function chooseRaceProfile(id){
    setRaceProfileId(id);
    setTouched(true);
  }

  function toggleAdditionalField(key){
    setTouched(true);
    setAdditionalFields(function(current){
      const present = current.indexOf(key) !== -1;
      return present
        ? current.filter(function(item){ return item !== key; })
        : current.concat([key]);
    });
  }

  function toggleCustomized(event){
    const next = event.target.checked;
    if(next){
      // Start from the combined fields currently active (Sex & Gender +
      // Race & Ethnicity + Additional details), preserving profile labels.
      setCustomFields(profileCombinedFields);
    }
    setCustomized(next);
    setTouched(true);
  }

  function toggleField(key){
    setTouched(true);
    setCustomFields(function(current){
      const present = current.some(function(field){ return field.key === key; });
      return present
        ? current.filter(function(field){ return field.key !== key; })
        : current.concat(normalizeFields([key]));
    });
  }

  function moveField(key, offset){
    setTouched(true);
    setCustomFields(function(current){
      const index = current.findIndex(function(field){ return field.key === key; });
      const target = index + offset;
      if(index === -1 || target < 0 || target >= current.length){
        return current;
      }
      const next = current.slice();
      const moved = next.splice(index, 1)[0];
      next.splice(target, 0, moved);
      return next;
    });
  }

  async function handleSave(){
    // Nothing changed: leave the saved choice (or the absence of one) as it
    // is, so a person who has never chosen keeps following the deployment's
    // default if that default later changes.
    if(!touched){
      onClose();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await Meteor.rpc('patientHeader.savePreference', {
        preference: {
          profileId: draftProfile.id,
          raceProfileId: raceProfileId || undefined,
          additionalFields: additionalFields,
          customized: customized,
          customFields: customized ? draftFields : []
        }
      });
      onClose();
    } catch (saveError) {
      setError(get(saveError, 'reason') || get(saveError, 'message') || 'The choice could not be saved.');
    } finally {
      setSaving(false);
    }
  }

  // Customize list: the chosen fields in their order, then the rest.
  const unchosen = FIELD_CATALOG.filter(function(entry){ return customKeys.indexOf(entry.key) === -1; });
  const customRows = draftFields.concat(unchosen.map(function(entry){
    return { key: entry.key, label: entry.label };
  }));
  const nothingChosen = customized && draftFields.length === 0;

  return (
    <Dialog
      id="patientHeaderDisplayDialog"
      open={open === true}
      onClose={onClose}
      fullWidth
      maxWidth="md"
      aria-labelledby="patientHeaderDisplayDialogTitle"
    >
      <DialogTitle id="patientHeaderDisplayDialogTitle">Patient header display</DialogTitle>
      <DialogContent dividers>
        <Typography variant="body2" sx={{ color: 'text.secondary', mb: 2 }}>
          Choose which demographics the patient header shows, and in what order. This changes
          what is displayed for you. It does not change any patient's record.
        </Typography>

        {/* Preview: the real header cells, on the header's own colors */}
        <Typography variant="overline" sx={{ color: 'text.secondary' }}>
          {selectedPatient ? 'Preview' : 'Preview (sample record; no patient is selected)'}
        </Typography>
        <Box
          id="patientHeaderDisplayPreview"
          sx={{
            display: 'flex', alignItems: 'center', gap: 3, px: 3, minHeight: '64px',
            overflowX: 'auto', whiteSpace: 'nowrap', borderRadius: 1,
            backgroundColor: muiTheme.palette.appbar?.main || muiTheme.palette.primary.main,
            color: muiTheme.palette.appbar?.contrastText || muiTheme.palette.primary.contrastText
          }}
        >
          <Typography variant="h6" sx={{ fontWeight: 300 }}>{previewName}</Typography>
          <Divider orientation="vertical" flexItem sx={{ borderColor: 'currentColor', opacity: 0.3 }} />
          <PatientHeaderFields patient={previewPatient} fields={draftFields} policy={headerDisplay.policy} showEmpty />
        </Box>
        <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mt: 1, mb: 3 }}>
          A warning icon marks a value assumed from other recorded data, not a recorded value.
          "Not recorded" means this record holds no value for that field; the header itself leaves such a field out.
        </Typography>

        {/* Sex & Gender Profiles */}
        <Typography variant="overline" sx={{ color: 'text.secondary' }}>Sex &amp; gender</Typography>
        <Box sx={{ mb: 3 }}>
          <DemographicProfilePicker
            id="patientHeaderDisplayProfiles"
            ariaLabel="Sex and gender display profiles"
            profiles={visibleProfiles}
            selectedId={draftProfile.id}
            onSelect={chooseProfile}
            showDisclaimer
            showFhirExample
          />
        </Box>

        {/* Race & Ethnicity Profiles */}
        {raceProfiles.length > 0 && (
          <Box sx={{ mb: 3 }}>
            <Typography variant="overline" sx={{ color: 'text.secondary' }}>Race &amp; ethnicity</Typography>
            <DemographicProfilePicker
              id="patientHeaderDisplayRaceProfiles"
              ariaLabel="Race and ethnicity display profiles"
              profiles={raceProfiles}
              selectedId={raceProfileId}
              onSelect={chooseRaceProfile}
              showDisclaimer={false}
              showFhirExample
            />
          </Box>
        )}

        {/* Additional details (orthogonal optional fields on top of the selected profiles) */}
        <Box sx={{ mb: 3 }}>
          <Typography variant="overline" sx={{ color: 'text.secondary' }}>Additional details</Typography>
          <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mb: 1 }}>
            Optional fields appended to the selected profiles whenever recorded on the patient.
          </Typography>
          <Box
            id="patientHeaderDisplayAdditionalFields"
            sx={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(175px, 1fr))',
              columnGap: 1,
              rowGap: 0.25,
              opacity: customized ? 0.55 : 1
            }}
          >
            {(ADDITIONAL_DETAIL_KEYS || []).map(function(key){
              const entry = FIELD_CATALOG.find(function(item){ return item.key === key; });
              if(!entry){
                return null;
              }
              const fromProfile = baseProfileKeys.indexOf(key) !== -1;
              const checked = fromProfile || additionalFields.indexOf(key) !== -1;
              return (
                <FormControlLabel
                  key={key}
                  disabled={customized || fromProfile}
                  control={
                    <Checkbox
                      size="small"
                      checked={checked}
                      onChange={function(){ toggleAdditionalField(key); }}
                    />
                  }
                  label={
                    <Typography variant="body2">
                      {entry.label}
                      {fromProfile ? (
                        <Typography component="span" variant="caption" sx={{ color: 'text.secondary', ml: 0.5 }}>
                          (in profile)
                        </Typography>
                      ) : null}
                    </Typography>
                  }
                />
              );
            })}
          </Box>
        </Box>

        {/* Customize */}
        <FormControlLabel
          control={<Switch id="patientHeaderDisplayCustomizeSwitch" checked={customized} onChange={toggleCustomized} />}
          label="Customize: choose and order the fields myself"
        />
        {customized ? (
          <Box id="patientHeaderDisplayCustomFields" sx={{ mt: 1 }}>
            <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mb: 1 }}>
              {'Starting from "' + draftProfile.title + '". Your list is saved as your own; the profile is not changed.'}
            </Typography>
            {customRows.map(function(row){
              const position = customKeys.indexOf(row.key);
              const chosen = position !== -1;
              return (
                <Box key={row.key} sx={{ display: 'flex', alignItems: 'center' }}>
                  <FormControlLabel
                    sx={{ flexGrow: 1 }}
                    control={<Checkbox size="small" checked={chosen} onChange={function(){ toggleField(row.key); }} />}
                    label={row.label}
                  />
                  <IconButton
                    size="small"
                    aria-label={'Move ' + row.label + ' earlier'}
                    disabled={!chosen || position === 0}
                    onClick={function(){ moveField(row.key, -1); }}
                  >
                    <ArrowUpwardIcon fontSize="small" />
                  </IconButton>
                  <IconButton
                    size="small"
                    aria-label={'Move ' + row.label + ' later'}
                    disabled={!chosen || position === customKeys.length - 1}
                    onClick={function(){ moveField(row.key, 1); }}
                  >
                    <ArrowDownwardIcon fontSize="small" />
                  </IconButton>
                </Box>
              );
            })}
          </Box>
        ) : null}

        {nothingChosen ? (
          <Alert severity="info" sx={{ mt: 2 }}>Choose at least one field to save a customized header.</Alert>
        ) : null}
        {!signedIn ? (
          <Alert severity="info" sx={{ mt: 2 }}>Sign in to save a choice. The preview still works.</Alert>
        ) : null}
        {error ? (
          <Alert severity="error" sx={{ mt: 2 }}>{error}</Alert>
        ) : null}
      </DialogContent>
      <DialogActions>
        <Button id="patientHeaderDisplayDialogCancelButton" onClick={onClose}>Cancel</Button>
        <Button
          id="patientHeaderDisplayDialogSaveButton"
          variant="contained"
          disabled={!signedIn || saving || nothingChosen}
          onClick={handleSave}
        >
          {saving ? 'Saving…' : 'Save'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export default PatientHeaderDisplayDialog;
