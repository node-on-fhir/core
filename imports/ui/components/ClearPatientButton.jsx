// imports/ui/components/ClearPatientButton.jsx
//
// The "Clear Patient" button. It lives at the right edge of the patient
// banner (extensible/ProminentHeader.jsx); Header.jsx shows it in the main
// toolbar instead when the banner is off or replaced by a brand override,
// so there is always exactly one.

import React from 'react';

import Button from '@mui/material/Button';
import { useTheme as useMuiTheme } from '@mui/material/styles';

import { Meteor } from 'meteor/meteor';
import { Session } from 'meteor/session';

// Clears the selected patient and everything scoped to them.
export function clearSelectedPatient() {
  Session.set('selectedPatient', null);
  Session.set('selectedPatientId', null);
  Session.set('ipsComposition', "");
  // ContextSidebar expiry contract: CLEAR PATIENT empties the stash entirely
  // (pins included).
  Meteor.rpc('contextStash.clear').catch(function(error) {
    const log = Meteor.Logger ? Meteor.Logger.for('ClearPatientButton') : console;
    log.warn('contextStash.clear failed', { reason: error.reason || error.message });
  });
}

export function ClearPatientButton({ sx = {} }) {
  const muiTheme = useMuiTheme();

  return (
    <Button
      id="clearPatientButton"
      onClick={clearSelectedPatient}
      sx={{
        color: muiTheme.palette.appbar?.contrastText || muiTheme.palette.primary.contrastText,
        whiteSpace: 'nowrap',
        flexShrink: 0,
        ...sx
      }}
    >
      Clear Patient
    </Button>
  );
}

export default ClearPatientButton;
