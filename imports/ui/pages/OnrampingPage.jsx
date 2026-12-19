// imports/ui/pages/OnrampingPage.jsx
//
// /onramping: the setup checklist a new account is offered after sign-up.
// Each row shows whether the step is done and opens the form for it in place.
// Nothing here is required; "Open my workstation" is always available.
// The steps and their done-state come from imports/lib/onrampingChecklist.js.

import React, { useState, useEffect, useCallback } from 'react';
import { Meteor } from 'meteor/meteor';
import { useTracker } from 'meteor/react-meteor-data';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { get } from 'lodash';
import { Box, Paper, Typography, Button, Collapse, Alert, Stack } from '@mui/material';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import RadioButtonUncheckedIcon from '@mui/icons-material/RadioButtonUnchecked';

import WorkflowNavigation from '/imports/lib/WorkflowNavigation.js';
import OnrampingChecklist from '/imports/lib/onrampingChecklist.js';
import patientHeaderProfileCore from '/imports/lib/patientHeaderProfileCore.js';
import { KNOWN_PROVIDERS, ProviderSlotsForm } from '/imports/ui/profile/cards/ApiKeysCard.jsx';
import { DemographicsStep } from '/imports/ui/components/WelcomeDialog.jsx';
import { SmtpConfigForm } from '/imports/ui/components/SmtpConfigForm.jsx';
import { DemographicProfilePicker } from '/imports/ui/components/DemographicProfilePicker.jsx';
import { usePatientHeaderDisplay } from '/imports/ui/hooks/usePatientHeaderDisplay.js';
import { notify } from '/imports/lib/notify.js';

const { sanitizeReturnPath } = WorkflowNavigation;
const { AI_MODEL_PROVIDERS, buildOnrampingChecklist } = OnrampingChecklist;
const { DEFAULT_PROFILE_ID } = patientHeaderProfileCore;
const EXTERNAL_SERVICE_PROVIDERS = ['googleMaps', 'umls'];
const AI_MODEL_SLOTS = KNOWN_PROVIDERS.filter(function(p) {
  return AI_MODEL_PROVIDERS.indexOf(p.id) !== -1;
});
const EXTERNAL_SERVICE_SLOTS = KNOWN_PROVIDERS.filter(function(p) {
  return EXTERNAL_SERVICE_PROVIDERS.indexOf(p.id) !== -1;
});
const log = (Meteor.Logger ? Meteor.Logger.for('OnrampingPage') : console);

function ChecklistRow({ item, open, onToggle, children }) {
  return (
    <Paper variant="outlined" data-testid={'onramping-' + item.id} data-done={item.done ? 'true' : 'false'}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, px: 2.5, py: 2 }}>
        {item.done
          ? <CheckCircleIcon color="success" />
          : <RadioButtonUncheckedIcon sx={{ color: 'text.disabled' }} />}
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography sx={{ fontWeight: 600 }}>{item.title}</Typography>
          <Typography variant="body2" color="text.secondary">{item.detail}</Typography>
        </Box>
        <Button
          variant={item.done || open ? 'text' : 'outlined'}
          size="small"
          onClick={onToggle}
          sx={{ flexShrink: 0, whiteSpace: 'nowrap' }}
        >
          {open ? 'Close' : item.done ? 'Review' : 'Set up'}
        </Button>
      </Box>
      <Collapse in={open} unmountOnExit>
        <Box sx={{ px: 2.5, pb: 2.5, borderTop: '1px solid', borderColor: 'divider', pt: 2 }}>
          {children}
        </Box>
      </Collapse>
    </Paper>
  );
}

export default function OnrampingPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const user = useTracker(function() { return Meteor.user(); }, []);

  const [apiKeys, setApiKeys] = useState(null);   // null = not loaded yet
  const [smtpStatus, setSmtpStatus] = useState(null);
  const [savingHeaderPref, setSavingHeaderPref] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [openId, setOpenId] = useState(null);

  const headerDisplay = usePatientHeaderDisplay();
  const visibleSexGenderProfiles = headerDisplay.profiles.length > 1
    ? headerDisplay.profiles.filter(function(p) { return p.id !== DEFAULT_PROFILE_ID; })
    : headerDisplay.profiles;
  const raceProfiles = headerDisplay.raceProfiles || [];
  const selectedSexGenderId = headerDisplay.preference.profileId || headerDisplay.resolved.profileId || '';
  const selectedRaceId = headerDisplay.preference.raceProfileId || headerDisplay.defaultRaceProfileId || '';

  async function saveHeaderModality(patch, label) {
    setSavingHeaderPref(true);
    try {
      const nextPref = {
        profileId: patch.profileId !== undefined ? patch.profileId : headerDisplay.preference.profileId,
        raceProfileId: patch.raceProfileId !== undefined ? patch.raceProfileId : headerDisplay.preference.raceProfileId,
        customized: patch.profileId !== undefined ? false : headerDisplay.preference.customized,
        customFields: patch.profileId !== undefined ? [] : headerDisplay.preference.customFields
      };
      await Meteor.rpc('patientHeader.savePreference', { preference: nextPref });
      notify({ title: label + ' preference saved', severity: 'success' });
    } catch (err) {
      notify({ title: 'Could not save preference', message: err.reason || err.message, severity: 'error' });
    } finally {
      setSavingHeaderPref(false);
    }
  }

  const loadKeys = useCallback(async function() {
    try {
      const result = await Meteor.rpc('userApiKeys.list', {});
      setApiKeys(Array.isArray(result) ? result : []);
      setLoadError('');
    } catch (err) {
      log.warn('Could not read saved API keys', { error: err });
      setApiKeys([]);
      setLoadError(err.reason || err.message || 'Could not read your saved keys.');
    }
  }, []);

  const loadSmtpStatus = useCallback(async function() {
    try {
      const result = await Meteor.rpc('email.smtpStatus', {});
      setSmtpStatus(result || { configured: false, host: null, port: null, protocol: null });
    } catch (err) {
      log.warn('Could not read SMTP status', { error: err });
      setSmtpStatus({ configured: false, host: null, port: null, protocol: null });
    }
  }, []);

  useEffect(function() { loadKeys(); }, [loadKeys]);
  useEffect(function() { loadSmtpStatus(); }, [loadSmtpStatus]);

  const checklist = buildOnrampingChecklist({
    apiKeys: apiKeys || [],
    patientId: get(user, 'patientId', '')
  });

  // Open the first unfinished step once, after the saved keys have loaded.
  useEffect(function() {
    if (apiKeys === null || openId !== null) { return; }
    const first = checklist.items.find(function(item) { return !item.done; });
    setOpenId(first ? first.id : '');
  }, [apiKeys]);

  function toggle(id) {
    setOpenId(openId === id ? '' : id);
  }

  function openWorkstation() {
    const returnTo = sanitizeReturnPath(searchParams.get('returnTo'));
    const preferredHome = get(user, 'profile.preferences.homePage', '');
    navigate(returnTo || preferredHome || '/');
  }

  const forms = {
    aiModelKey: (
      <ProviderSlotsForm
        providers={AI_MODEL_SLOTS}
        existingKeys={apiKeys || []}
        onSaved={loadKeys}
        showAddButton={false}
      />
    ),
    demographics: <DemographicsStep user={user} />
  };

  const demographicsItem = checklist.items.find(function(item) { return item.id === 'demographics'; });
  const aiModelKeyItem = checklist.items.find(function(item) { return item.id === 'aiModelKey'; });

  const hasExternalServiceKey = (apiKeys || []).some(function(entry) {
    return Boolean(entry) && EXTERNAL_SERVICE_PROVIDERS.indexOf(entry.provider) !== -1;
  });

  return (
    <Box id="onrampingPage" sx={{ height: '100%', overflow: 'auto' }}>
      <Box sx={{ maxWidth: 760, mx: 'auto', px: { xs: 2, md: 3 }, py: { xs: 3, md: 6 } }}>
        <Typography variant="h4" sx={{ mb: 1 }}>Set up your workstation</Typography>
        <Typography variant="body1" color="text.secondary" sx={{ mb: 3 }}>
          {checklist.complete
            ? 'Everything is set up.'
            : checklist.remaining + ' of ' + checklist.items.length + ' steps left. You can skip any of them and finish later from My Profile.'}
        </Typography>

        {loadError && <Alert severity="warning" sx={{ mb: 2 }}>{loadError}</Alert>}

        <Stack spacing={1.5} sx={{ mb: 4 }}>
          {demographicsItem && (
            <ChecklistRow
              item={demographicsItem}
              open={openId === demographicsItem.id}
              onToggle={function() { toggle(demographicsItem.id); }}
            >
              {forms[demographicsItem.id]}
            </ChecklistRow>
          )}
          <ChecklistRow
            item={{
              id: 'sexGender',
              title: 'Select how to handle sex and gender',
              detail: 'Choose the clinical and ethics modality used to display sex, gender, karyotype, and pronouns across headers and reports.',
              done: Boolean(headerDisplay.preference.profileId)
            }}
            open={openId === 'sexGender'}
            onToggle={function() { toggle('sexGender'); }}
          >
            <DemographicProfilePicker
              id="onrampingSexGenderProfiles"
              ariaLabel="Sex and gender display profiles"
              profiles={visibleSexGenderProfiles}
              selectedId={selectedSexGenderId}
              disabled={savingHeaderPref}
              onSelect={function(id) { saveHeaderModality({ profileId: id }, 'Sex and gender'); }}
              showDisclaimer
              showFhirExample
            />
          </ChecklistRow>
          {raceProfiles.length > 0 && (
            <ChecklistRow
              item={{
                id: 'raceEthnicity',
                title: 'Select how to handle race and ethnicity',
                detail: 'Choose how ancestry, ethnicity, genetic allele groups, or skin phototype are displayed and grouped.',
                done: Boolean(headerDisplay.preference.raceProfileId)
              }}
              open={openId === 'raceEthnicity'}
              onToggle={function() { toggle('raceEthnicity'); }}
            >
              <DemographicProfilePicker
                id="onrampingRaceProfiles"
                ariaLabel="Race and ethnicity display profiles"
                profiles={raceProfiles}
                selectedId={selectedRaceId}
                disabled={savingHeaderPref}
                onSelect={function(id) { saveHeaderModality({ raceProfileId: id }, 'Race and ethnicity'); }}
                showDisclaimer
                showFhirExample
              />
            </ChecklistRow>
          )}
          {aiModelKeyItem && (
            <ChecklistRow
              item={aiModelKeyItem}
              open={openId === aiModelKeyItem.id}
              onToggle={function() { toggle(aiModelKeyItem.id); }}
            >
              {forms[aiModelKeyItem.id]}
            </ChecklistRow>
          )}
          <ChecklistRow
            item={{
              id: 'externalServices',
              title: 'Connect external services',
              detail: 'Optional API keys for Google Maps Platform and National Library of Medicine.',
              done: hasExternalServiceKey
            }}
            open={openId === 'externalServices'}
            onToggle={function() { toggle('externalServices'); }}
          >
            <ProviderSlotsForm
              providers={EXTERNAL_SERVICE_SLOTS}
              existingKeys={apiKeys || []}
              onSaved={loadKeys}
            />
          </ChecklistRow>
          {get(smtpStatus, 'canEdit', false) && (
            <ChecklistRow
              item={{
                id: 'smtp',
                title: 'Configure email services',
                detail: 'Optional SMTP relay host or IP for sending verification, invite, and notification emails.',
                done: Boolean(get(smtpStatus, 'configured', false))
              }}
              open={openId === 'smtp'}
              onToggle={function() { toggle('smtp'); }}
            >
              <SmtpConfigForm
                smtpStatus={smtpStatus}
                defaultEmail={get(user, 'emails.0.address', '')}
                onSaved={setSmtpStatus}
              />
            </ChecklistRow>
          )}
        </Stack>

        <Button
          variant="contained"
          color="primary"
          size="large"
          fullWidth
          data-testid="onramping-open"
          onClick={openWorkstation}
        >
          {checklist.complete ? 'Open my workstation →' : 'Skip the rest and open my workstation →'}
        </Button>
      </Box>
    </Box>
  );
}
