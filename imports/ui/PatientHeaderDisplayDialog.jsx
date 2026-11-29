// imports/ui/PatientHeaderDisplayDialog.jsx
//
// Opened by the ID-card button in the Header. This dialog will hold the
// choices for how the patient header (ProminentHeader) displays a person's
// information. It is deliberately empty for now: the button and the dialog
// are wired first, and the contents are designed separately.

import React from 'react';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Typography from '@mui/material/Typography';

export function PatientHeaderDisplayDialog(props) {
  const { open, onClose } = props;

  return (
    <Dialog
      id="patientHeaderDisplayDialog"
      open={open === true}
      onClose={onClose}
      fullWidth
      maxWidth="sm"
      aria-labelledby="patientHeaderDisplayDialogTitle"
    >
      <DialogTitle id="patientHeaderDisplayDialogTitle">Patient header display</DialogTitle>
      <DialogContent dividers>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          Choices for how the patient header shows a person's information will go here.
        </Typography>
      </DialogContent>
      <DialogActions>
        <Button id="patientHeaderDisplayDialogCloseButton" onClick={onClose}>Close</Button>
      </DialogActions>
    </Dialog>
  );
}

export default PatientHeaderDisplayDialog;
