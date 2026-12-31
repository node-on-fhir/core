// imports/ui/AboutDialog.jsx
//
// About + update-status dialog. Opened from the Header info icon or
// Cmd/Ctrl+Shift+A (Session key ABOUT_DIALOG_OPEN). Shows the app version,
// host runtime info (OS, node, electron), and the cached result of the
// startup /releases.json check (server/UpdateChecker.js), with a manual
// re-check button. Settings-gated: when settings.public.updates is absent
// the update section explains itself instead of erroring.
//
// The content is imports/ui/components/SystemInformation.jsx, fed by
// imports/ui/hooks/useUpdateStatus.js; an About page can show the same thing.

import React from 'react';
import {
  Dialog, DialogTitle, DialogContent, DialogActions, Button, Typography,
  CircularProgress
} from '@mui/material';
import RefreshIcon from '@mui/icons-material/Refresh';
import { Meteor } from 'meteor/meteor';
import { Session } from 'meteor/session';
import { useTracker } from 'meteor/react-meteor-data';
import { get } from 'lodash';
import { ABOUT_DIALOG_OPEN } from '/imports/lib/SessionKeys.js';
import { useUpdateStatus } from '/imports/ui/hooks/useUpdateStatus.js';
import { SystemInformation } from '/imports/ui/components/SystemInformation.jsx';

function AboutDialog() {
  const open = useTracker(function() {
    return !!Session.get(ABOUT_DIALOG_OPEN);
  }, []);

  // Ask only while the dialog is open; reopening asks again.
  const update = useUpdateStatus({ enabled: open });

  function handleClose() {
    Session.set(ABOUT_DIALOG_OPEN, false);
  }

  const appTitle = get(Meteor, 'settings.public.title', 'Node on FHIR');
  const currentVersion = get(update.info, 'currentVersion', '') || get(update.status, 'current', '');

  return (
    <Dialog id="aboutDialog" open={open} onClose={handleClose} maxWidth="sm" fullWidth>
      <DialogTitle>
        About {appTitle}
        {currentVersion ? (
          <Typography variant="body2" color="text.secondary">
            Version {currentVersion}
          </Typography>
        ) : null}
      </DialogTitle>
      <DialogContent>
        <SystemInformation update={update} />
      </DialogContent>
      <DialogActions>
        <Button
          id="aboutDialogCheckButton"
          startIcon={update.checking ? <CircularProgress size={16} color="inherit" /> : <RefreshIcon />}
          onClick={update.checkNow}
          disabled={update.checking || !get(update.info, 'configured', false)}
        >
          {update.checking ? 'Checking…' : 'Check for updates'}
        </Button>
        <Button id="aboutDialogCloseButton" onClick={handleClose}>Close</Button>
      </DialogActions>
    </Dialog>
  );
}

export default AboutDialog;
