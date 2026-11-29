// npmPackages/provider-directory/client/UmlsKeyGuard.jsx
//
// Wraps anything that needs the National Library of Medicine. With a UMLS key
// available it renders its children. Without one it explains why a key is
// needed and takes one. The key is saved to the signed-in person's own
// account (core per-user key store, `umls` slot) and never comes back to the
// browser. A host can supply a key in settings instead, in which case there
// is nothing to enter here.
//
// Theme tokens only. Works inside a dialog and on the setup page.

import React, { useState, useEffect, useCallback } from 'react';
import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';

import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Link,
  TextField,
  Typography
} from '@mui/material';

const SOURCE_LABELS = {
  account: 'your account',
  settings: 'the server settings',
  environment: 'the server environment'
};

function errorText(error) {
  return get(error, 'reason') || get(error, 'message') || 'Something went wrong.';
}

export function UmlsKeyGuard(props) {
  const { children, lead } = props;

  const [status, setStatus] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [keyValue, setKeyValue] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const [notice, setNotice] = useState(null);

  const loadStatus = useCallback(async function() {
    try {
      const result = await Meteor.rpc('providerDirectory.umlsKeyStatus', {});
      setStatus(result);
      setLoadError(null);
    } catch (error) {
      setLoadError(errorText(error));
    }
  }, []);

  useEffect(function() {
    loadStatus();
  }, [loadStatus]);

  async function handleSave() {
    setSaving(true);
    setSaveError(null);
    setNotice(null);
    try {
      const saved = await Meteor.rpc('userApiKeys.save', { provider: 'umls', value: keyValue });
      const checked = await Meteor.rpc('providerDirectory.umlsKeyStatus', { verify: true });
      if (get(checked, 'verified') === false) {
        // NLM refused it: do not leave a key that cannot work in the account.
        await Meteor.rpc('userApiKeys.remove', { keyId: get(saved, 'keyId') });
        setSaveError(get(checked, 'verifyMessage') || 'The National Library of Medicine did not accept this key.');
        await loadStatus();
      } else {
        if (get(checked, 'verified') === null && get(checked, 'verifyMessage')) {
          setNotice('The key was saved but could not be checked. ' + get(checked, 'verifyMessage'));
        }
        setKeyValue('');
        setStatus(checked);
      }
    } catch (error) {
      setSaveError(errorText(error));
    } finally {
      setSaving(false);
    }
  }

  if (loadError) {
    return (
      <Alert severity="error" id="umlsKeyGuardError">
        The UMLS key status could not be read. {loadError}
      </Alert>
    );
  }

  if (!status) {
    return (
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, py: 1 }} id="umlsKeyGuardLoading">
        <CircularProgress size={16} color="inherit" sx={{ color: 'text.secondary' }} />
        <Typography variant="body2" color="text.secondary">Checking for a UMLS key…</Typography>
      </Box>
    );
  }

  if (get(status, 'configured')) {
    return (
      <Box id="umlsKeyGuardReady">
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>
          Using the UMLS key from {SOURCE_LABELS[get(status, 'source')] || 'the server'}
          {get(status, 'keySuffix') ? ' (ending ' + get(status, 'keySuffix') + ')' : ''}.
        </Typography>
        {lead ? (
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>{lead}</Typography>
        ) : null}
        {notice ? <Alert severity="warning" sx={{ mb: 1 }}>{notice}</Alert> : null}
        {typeof children === 'function' ? children(status) : children}
      </Box>
    );
  }

  return (
    <Box id="umlsKeyGuard" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
      <Typography variant="body2" color="text.secondary">
        {lead ? lead + ' ' : ''}
        It needs a UMLS key, which the National Library of Medicine issues to one person at a
        time, so the app does not come with one. Find yours under My Profile at{' '}
        <Link href="https://uts.nlm.nih.gov/uts/" target="_blank" rel="noopener noreferrer" color="text.primary" underline="always">uts.nlm.nih.gov</Link>.
        It is saved to your account on this server and is not shown again.
      </Typography>
      <Box sx={{ display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, gap: 1, alignItems: { sm: 'flex-start' } }}>
        <TextField
          id="umlsKeyInput"
          // Not type="password": browsers offer saved logins for any password
          // field and ignore autoComplete="off" there, so the box arrived
          // pre-filled with an unrelated password. A text field with masked
          // characters hides the key the same way without inviting autofill.
          type="text"
          name="umls-api-key"
          label="UMLS API key"
          size="small"
          fullWidth
          autoComplete="off"
          inputProps={{
            autoCorrect: 'off',
            autoCapitalize: 'off',
            spellCheck: false,
            'data-1p-ignore': 'true',
            'data-lpignore': 'true',
            'data-bwignore': 'true',
            'data-form-type': 'other',
            style: { WebkitTextSecurity: 'disc' }
          }}
          value={keyValue}
          disabled={saving}
          onChange={function(event) { setKeyValue(event.target.value); }}
        />
        <Button
          id="umlsKeySaveButton"
          variant="contained"
          disabled={saving || keyValue.trim().length === 0}
          onClick={handleSave}
          sx={{ flexShrink: 0 }}
        >
          {saving ? 'Checking…' : 'Save key'}
        </Button>
      </Box>
      {saveError ? <Alert severity="error" id="umlsKeySaveError">{saveError}</Alert> : null}
    </Box>
  );
}

export default UmlsKeyGuard;
