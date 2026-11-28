// UMLS Metathesaurus License
// Need to file an annual report on usage

// https://taxonomy.nucc.org/
// https://www.nlm.nih.gov/vsac/support/usingvsac/vsacsvsapiv2.html  
// https://www.nlm.nih.gov/vsac/support/usingvsac/vsacfhirapi.html  

// https://npiprofile.com/
// https://npiprofile.com/validation/1679576722


import React, { useState } from 'react';
import { Meteor } from 'meteor/meteor';
import { Session } from 'meteor/session';
import { get } from 'lodash';

import {
  Alert,
  Box,
  Button,
  DialogContent,
  TextField,
  Typography
} from '@mui/material';

import { getDirectoryDialog, openDirectoryDialog } from './directoryDialog.mjs';
import { NUCC_OID, isValidOid } from '../lib/umlsKey.mjs';
import { UmlsKeyGuard } from './UmlsKeyGuard';
import { loadPickerSet } from './pickerTerminology';

// Fetches one value set from the National Library of Medicine by OID and
// stores it. Everything here needs a UMLS key, so the whole body sits inside
// UmlsKeyGuard. Opened by the classic page's Healthcare Service picker when
// the provider taxonomy set is not in the database yet; after a successful
// fetch it hands over to the normal value-set picker.
export function SearchLibraryOfMedicineDialog(props){
  const { id } = props;

  const [oid, setOid] = useState(NUCC_OID);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState(null);

  const oidIsValid = isValidOid(oid.trim());

  async function handleFetch(){
    setBusy(true);
    setErrorMessage(null);
    const returnKey = get(getDirectoryDialog(), 'returnKey');
    try {
      const result = await Meteor.rpc('valueSets.fetchFromNlm', { oid: oid.trim() });
      await loadPickerSet('ValueSet', get(result, 'id'), { force: true });
      Session.set('selectedValueSet', get(result, 'id'));
      Session.set('lastUpdated', new Date());
      openDirectoryDialog({
        component: 'SearchValueSetsDialog',
        title: get(result, 'name', 'Value set'),
        maxWidth: 'md',
        returnKey: returnKey
      });
    } catch (error) {
      setErrorMessage(get(error, 'reason') || get(error, 'message') || 'The value set could not be fetched.');
    } finally {
      setBusy(false);
    }
  }

  return(
    <DialogContent id={id} className="SearchLibraryOfMedicineDialog" dividers sx={{ width: '100%' }}>
      <UmlsKeyGuard>
        {function(status){
          if(!get(status, 'canFetch')){
            return (
              <Alert severity="info" id="nlmDialogReadOnly">
                This value set has not been loaded yet. Ask an administrator to fetch it from the National Library of Medicine.
              </Alert>
            );
          }
          return (
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <Typography variant="body2" color="text.secondary">
                This value set is published by the National Library of Medicine and is not
                included with the app. Fetch it once and it is stored for everyone on this server.
              </Typography>
              <TextField
                id="nlmDialogOid"
                label="Value set OID"
                fullWidth
                size="small"
                value={oid}
                disabled={busy}
                error={!oidIsValid}
                helperText={oidIsValid ? 'Provider taxonomy is ' + NUCC_OID : 'An OID is digits and dots only.'}
                onChange={function(event){ setOid(event.target.value); }}
              />
              <Box>
                <Button
                  id="nlmDialogFetchButton"
                  variant="contained"
                  disabled={busy || !oidIsValid}
                  onClick={handleFetch}
                >
                  {busy ? 'Fetching…' : 'Fetch from NLM'}
                </Button>
              </Box>
              {errorMessage ? <Alert severity="error" id="nlmDialogError">{errorMessage}</Alert> : null}
            </Box>
          );
        }}
      </UmlsKeyGuard>
    </DialogContent>
  );
}

export default SearchLibraryOfMedicineDialog;
