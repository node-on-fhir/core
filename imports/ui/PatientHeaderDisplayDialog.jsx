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
import { usePatientHeaderDisplay } from './hooks/usePatientHeaderDisplay.js';
import patientHeaderProfileCore from '/imports/lib/patientHeaderProfileCore.js';

const { FIELD_CATALOG, normalizeFields } = patientHeaderProfileCore;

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
      setCustomized(headerDisplay.resolved.customized);
      setCustomFields(headerDisplay.resolved.fields);
      setTouched(false);
      setError(null);
    }
  }, [open]);

  const profiles = headerDisplay.profiles;
  const draftProfile = profiles.find(function(profile){ return profile.id === profileId; }) || profiles[0];
  const draftFields = customized ? normalizeFields(customFields) : draftProfile.fields;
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

  function toggleCustomized(event){
    const next = event.target.checked;
    if(next){
      // Start from the fields of the profile currently selected, with the
      // labels that profile gives them.
      setCustomFields(draftProfile.fields);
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
        preference: { profileId: draftProfile.id, customized: customized, customFields: customized ? draftFields : [] }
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

        {/* Profiles */}
        <Typography variant="overline" sx={{ color: 'text.secondary' }}>Display profiles</Typography>
        <Box id="patientHeaderDisplayProfiles" role="radiogroup" aria-label="Display profiles" sx={{ display: 'flex', flexDirection: 'column', mb: 2 }}>
          {profiles.map(function(profile){
            const selected = profile.id === draftProfile.id;
            const source = profile.source || null;
            return (
              <Box
                key={profile.id}
                sx={{
                  display: 'flex', alignItems: 'flex-start', gap: 1, py: 1, px: 1, borderRadius: 1, cursor: 'pointer',
                  backgroundColor: selected ? 'action.selected' : 'transparent',
                  '&:hover': { backgroundColor: selected ? 'action.selected' : 'action.hover' }
                }}
                onClick={function(){ chooseProfile(profile.id); }}
              >
                <Radio
                  checked={selected}
                  onChange={function(){ chooseProfile(profile.id); }}
                  value={profile.id}
                  inputProps={{ 'aria-label': profile.title }}
                  size="small"
                  sx={{ mt: -0.5 }}
                />
                <Box sx={{ minWidth: 0, flexGrow: 1 }}>
                  <Box sx={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 2 }}>
                    <Typography variant="body1">{profile.title}</Typography>
                    {profile.version ? (
                      <Typography variant="caption" sx={{ color: 'text.secondary', whiteSpace: 'nowrap', flexShrink: 0 }}>
                        {'version ' + profile.version}
                      </Typography>
                    ) : null}
                  </Box>
                  <Typography variant="body2" sx={{ color: 'text.secondary' }}>{fieldSummary(profile.fields)}</Typography>
                  {profile.description ? (
                    <Typography variant="body2" sx={{ color: 'text.secondary' }}>{profile.description}</Typography>
                  ) : null}
                  {source ? (
                    <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary' }}>
                      {source.reading}
                      {source.url ? (
                        <React.Fragment>
                          {source.reading ? ' ' : ''}
                          <Link
                            href={source.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={function(event){ event.stopPropagation(); }}
                          >
                            Source
                          </Link>
                        </React.Fragment>
                      ) : null}
                      {source.readOn ? ' (read ' + source.readOn + ')' : ''}
                    </Typography>
                  ) : null}
                </Box>
              </Box>
            );
          })}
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
