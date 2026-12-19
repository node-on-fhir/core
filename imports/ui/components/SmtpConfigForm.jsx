// imports/ui/components/SmtpConfigForm.jsx
//
// Outbound SMTP relay configuration form used on /onramping (and reusable in
// settings/profile surfaces). Uses only MUI theme tokens so it adapts cleanly
// to light and dark modes. Credentials are never returned by email.smtpStatus.

import React, { useState, useEffect } from 'react';
import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';
import {
  Box,
  Button,
  Divider,
  FormControlLabel,
  IconButton,
  Stack,
  Switch,
  TextField,
  Typography
} from '@mui/material';
import VisibilityIcon from '@mui/icons-material/Visibility';
import VisibilityOffIcon from '@mui/icons-material/VisibilityOff';
import SendIcon from '@mui/icons-material/Send';
import { notify } from '/imports/lib/notify.js';

export function SmtpConfigForm({ smtpStatus, defaultEmail = '', onSaved }) {
  const [host, setHost] = useState('');
  const [port, setPort] = useState('587');
  const [secure, setSecure] = useState(false);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [from, setFrom] = useState('');
  const [saving, setSaving] = useState(false);

  const [testTo, setTestTo] = useState(defaultEmail);
  const [sendingTest, setSendingTest] = useState(false);

  // Hydrate non-secret fields from redacted smtpStatus when it loads.
  useEffect(function() {
    if (!smtpStatus) { return; }
    if (smtpStatus.host && !host) { setHost(smtpStatus.host); }
    if (smtpStatus.port) { setPort(String(smtpStatus.port)); }
    if (smtpStatus.protocol) { setSecure(smtpStatus.protocol === 'smtps'); }
    if (smtpStatus.from && !from) { setFrom(smtpStatus.from); }
  }, [smtpStatus]);

  useEffect(function() {
    if (defaultEmail && !testTo) { setTestTo(defaultEmail); }
  }, [defaultEmail]);

  function handleSecureChange(e) {
    const nextSecure = e.target.checked;
    setSecure(nextSecure);
    // Keep standard default ports in sync unless the user typed a custom one.
    if (nextSecure && port === '587') { setPort('465'); }
    if (!nextSecure && port === '465') { setPort('587'); }
  }

  async function handleSave() {
    const cleanHost = host.trim();
    const numericPort = Number(port) || (secure ? 465 : 587);
    if (!cleanHost) { return; }
    setSaving(true);
    try {
      const updated = await Meteor.rpc('email.saveSmtpConfig', {
        host: cleanHost,
        port: numericPort,
        secure: secure,
        username: username.trim(),
        password: password,
        from: from.trim()
      });
      setPassword('');
      notify({ title: 'SMTP relay saved', severity: 'success' });
      if (onSaved) { onSaved(updated); }
    } catch (error) {
      notify({ title: 'Could not save SMTP settings', message: error.reason || error.message, severity: 'error' });
    } finally {
      setSaving(false);
    }
  }

  async function handleSendTest() {
    const target = testTo.trim();
    if (!target) { return; }
    setSendingTest(true);
    try {
      const result = await Meteor.rpc('email.sendTestEmail', { to: target });
      if (get(result, 'ok')) {
        notify({ title: 'Test email sent', message: 'Check the inbox at ' + target, severity: 'success' });
      } else {
        notify({ title: 'Test email failed', message: get(result, 'error', 'Unknown error'), severity: 'error' });
      }
    } catch (error) {
      notify({ title: 'Test email error', message: error.reason || error.message, severity: 'error' });
    } finally {
      setSendingTest(false);
    }
  }

  const configured = Boolean(get(smtpStatus, 'configured', false));
  const managedByEnv = get(smtpStatus, 'source') === 'env';
  const canSave = host.trim().length > 0 && !saving;

  return (
    <Stack spacing={2} sx={{ py: 0.5 }}>
      {configured && (
        <Typography variant="caption" color="text.secondary" sx={{ fontFamily: 'monospace' }}>
          Active relay: {smtpStatus.protocol}://{smtpStatus.host}{smtpStatus.port ? ':' + smtpStatus.port : ''}
          {managedByEnv ? ' (from server MAIL_URL)' : ' (saved in ServerConfiguration)'}
        </Typography>
      )}

      <Box sx={{ display: 'flex', gap: 1.5, alignItems: 'center', flexWrap: { xs: 'wrap', sm: 'nowrap' } }}>
        <TextField
          size="small"
          label="SMTP host or IP"
          placeholder="smtp.example.com or 10.0.0.25"
          value={host}
          onChange={function(e) { setHost(e.target.value); }}
          autoComplete="off"
          sx={{ flex: 1, minWidth: 200 }}
        />
        <TextField
          size="small"
          label="Port"
          placeholder={secure ? '465' : '587'}
          value={port}
          onChange={function(e) { setPort(e.target.value.replace(/[^\d]/g, '')); }}
          autoComplete="off"
          sx={{ width: 96, flexShrink: 0 }}
        />
        <FormControlLabel
          control={<Switch size="small" checked={secure} onChange={handleSecureChange} />}
          label={<Typography variant="body2" color="text.secondary">TLS / SSL</Typography>}
          sx={{ ml: 0, mr: 0, flexShrink: 0 }}
        />
      </Box>

      <Box sx={{ display: 'flex', gap: 1.5, flexWrap: { xs: 'wrap', sm: 'nowrap' } }}>
        <TextField
          size="small"
          label="Username (optional)"
          placeholder="you@example.com"
          name="smtp-relay-username"
          autoComplete="off"
          value={username}
          onChange={function(e) { setUsername(e.target.value); }}
          inputProps={{
            autoCorrect: 'off',
            autoCapitalize: 'off',
            spellCheck: false,
            'data-1p-ignore': 'true',
            'data-lpignore': 'true',
            'data-bwignore': 'true'
          }}
          sx={{ flex: 1, minWidth: 180 }}
        />
        <TextField
          size="small"
          type="text"
          label="Password (optional)"
          placeholder={configured && get(smtpStatus, 'hasCredentials') ? '•••••••• (saved)' : 'App password or SMTP secret'}
          name="smtp-relay-password"
          autoComplete="off"
          value={password}
          onChange={function(e) { setPassword(e.target.value); }}
          inputProps={{
            autoCorrect: 'off',
            autoCapitalize: 'off',
            spellCheck: false,
            'data-1p-ignore': 'true',
            'data-lpignore': 'true',
            'data-bwignore': 'true',
            'data-form-type': 'other',
            style: (showPassword || !password) ? undefined : { WebkitTextSecurity: 'disc' }
          }}
          InputProps={{
            endAdornment: (
              <IconButton size="small" onClick={function() { setShowPassword(!showPassword); }} edge="end">
                {showPassword ? <VisibilityOffIcon sx={{ fontSize: 16 }} /> : <VisibilityIcon sx={{ fontSize: 16 }} />}
              </IconButton>
            )
          }}
          sx={{ flex: 1, minWidth: 180 }}
        />
      </Box>

      <Box sx={{ display: 'flex', gap: 1.5, alignItems: 'center', flexWrap: { xs: 'wrap', sm: 'nowrap' } }}>
        <TextField
          size="small"
          label="From address (optional)"
          placeholder="noreply@example.com"
          value={from}
          onChange={function(e) { setFrom(e.target.value); }}
          autoComplete="off"
          sx={{ flex: 1, minWidth: 200 }}
        />
        <Button
          variant="outlined"
          data-testid="smtpConfigSave"
          disabled={!canSave}
          onClick={handleSave}
          sx={{ height: 40, px: 2.5, flexShrink: 0 }}
        >
          {saving ? 'Saving…' : configured ? 'Update relay' : 'Save relay'}
        </Button>
      </Box>

      {configured && (
        <React.Fragment>
          <Divider />
          <Box sx={{ display: 'flex', gap: 1.5, alignItems: 'center', flexWrap: { xs: 'wrap', sm: 'nowrap' } }}>
            <TextField
              size="small"
              label="Send test email to"
              placeholder="you@example.com"
              value={testTo}
              onChange={function(e) { setTestTo(e.target.value); }}
              sx={{ flex: 1, minWidth: 200 }}
            />
            <Button
              variant="text"
              startIcon={<SendIcon sx={{ fontSize: 16 }} />}
              disabled={!testTo.trim() || sendingTest}
              onClick={handleSendTest}
              sx={{ height: 40, px: 2, flexShrink: 0, whiteSpace: 'nowrap' }}
            >
              {sendingTest ? 'Sending…' : 'Send test'}
            </Button>
          </Box>
        </React.Fragment>
      )}
    </Stack>
  );
}

export default SmtpConfigForm;
