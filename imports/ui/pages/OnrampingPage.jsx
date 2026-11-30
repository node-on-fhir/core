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
import { AddKeyForm } from '/imports/ui/profile/cards/ApiKeysCard.jsx';
import { DemographicsStep } from '/imports/ui/components/WelcomeDialog.jsx';

const { sanitizeReturnPath } = WorkflowNavigation;
const { buildOnrampingChecklist } = OnrampingChecklist;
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
  const [loadError, setLoadError] = useState('');
  const [openId, setOpenId] = useState(null);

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

  useEffect(function() { loadKeys(); }, [loadKeys]);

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
    aiModelKey: <AddKeyForm existingKeys={apiKeys || []} onSaved={loadKeys} />,
    demographics: <DemographicsStep user={user} />
  };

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
          {checklist.items.map(function(item) {
            return (
              <ChecklistRow
                key={item.id}
                item={item}
                open={openId === item.id}
                onToggle={function() { toggle(item.id); }}
              >
                {forms[item.id]}
              </ChecklistRow>
            );
          })}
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
