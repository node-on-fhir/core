// imports/ui-vault-server/MlDsaKeyGeneratorCard.jsx
//
// Server-configuration card: generate ML-DSA (post-quantum) signing keys on
// the server and show them once as a settings snippet for the operator to
// paste beside `private.x509`. The keys are held in this component's state
// only until the card is cleared or the page is left; they are never written
// to the console, the Session or storage.

import React, { useState } from 'react';
import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';

import {
  Alert,
  AlertTitle,
  Box,
  Button,
  Card,
  CardActions,
  CardContent,
  CardHeader,
  CircularProgress,
  FormControl,
  InputLabel,
  MenuItem,
  Select,
  TextField,
  Typography
} from '@mui/material';

const ALGORITHMS = [
  { value: 'ML-DSA-87', label: 'ML-DSA-87 (largest, recommended)' },
  { value: 'ML-DSA-65', label: 'ML-DSA-65' },
  { value: 'ML-DSA-44', label: 'ML-DSA-44 (smallest signatures)' }
];

export function MlDsaKeyGeneratorCard() {
  const [algorithm, setAlgorithm] = useState('ML-DSA-87');
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState(null);
  const [snippet, setSnippet] = useState('');
  const [keys, setKeys] = useState([]);
  const [copied, setCopied] = useState(false);

  async function handleGenerate() {
    setGenerating(true);
    setError(null);
    setCopied(false);
    try {
      const result = await Meteor.rpc('serverConfiguration.generateMlDsaKeys', { algorithm: algorithm });
      setSnippet(get(result, 'settingsSnippet', ''));
      setKeys(get(result, 'keys', []));
    } catch (rpcError) {
      setSnippet('');
      setKeys([]);
      setError(get(rpcError, 'reason') || get(rpcError, 'message') || 'Key generation failed.');
    } finally {
      setGenerating(false);
    }
  }

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(snippet);
      setCopied(true);
    } catch (clipboardError) {
      setError('Could not copy to the clipboard. Select the text and copy it by hand.');
    }
  }

  function handleClear() {
    setSnippet('');
    setKeys([]);
    setCopied(false);
  }

  return (
    <Card id="mlDsaKeyGeneratorCard" sx={{ mb: 2, width: '100%' }}>
      <CardHeader
        title="Post-quantum signing keys (ML-DSA)"
        subheader="Generate one ML-DSA key per purpose and paste the result into your settings file, beside private.x509."
      />
      <CardContent>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          The keys are generated on the server and shown here once. They are not saved anywhere:
          copy the snippet into a settings file that is not committed, then restart the server.
          Requires the admin or sysadmin role.
        </Typography>

        <FormControl sx={{ minWidth: 280, mb: 2 }} size="small">
          <InputLabel id="mlDsaAlgorithmLabel">Parameter set</InputLabel>
          <Select
            labelId="mlDsaAlgorithmLabel"
            id="mlDsaAlgorithmSelect"
            value={algorithm}
            label="Parameter set"
            onChange={function(event) { setAlgorithm(event.target.value); }}
            disabled={generating}
          >
            {ALGORITHMS.map(function(option) {
              return <MenuItem key={option.value} value={option.value}>{option.label}</MenuItem>;
            })}
          </Select>
        </FormControl>

        {error && (
          <Alert severity="error" sx={{ mb: 2 }}>
            <AlertTitle>Keys were not generated</AlertTitle>
            {error}
          </Alert>
        )}

        {snippet && (
          <Box>
            <Alert severity="warning" sx={{ mb: 2 }}>
              <AlertTitle>Shown once</AlertTitle>
              These are private keys. Copy them now; they cannot be shown again. Paste the
              "mlDsa" block under "private" in your settings file, next to "x509".
            </Alert>
            <TextField
              id="mlDsaSettingsSnippet"
              label="Settings snippet"
              value={snippet}
              multiline
              fullWidth
              minRows={8}
              maxRows={18}
              InputProps={{ readOnly: true, sx: { fontFamily: 'monospace', fontSize: '0.8rem' } }}
              sx={{ mb: 2 }}
            />
            {keys.map(function(key) {
              return (
                <Typography key={key.purpose} variant="body2" sx={{ fontFamily: 'monospace', wordBreak: 'break-all' }}>
                  {key.purpose}: {key.algorithm}, kid {key.kid}
                </Typography>
              );
            })}
          </Box>
        )}
      </CardContent>
      <CardActions sx={{ justifyContent: 'flex-end' }}>
        {snippet && (
          <Button id="mlDsaClearButton" onClick={handleClear}>Clear</Button>
        )}
        {snippet && (
          <Button id="mlDsaCopyButton" variant="outlined" onClick={handleCopy}>{copied ? 'Copied' : 'Copy snippet'}</Button>
        )}
        <Button
          id="mlDsaGenerateButton"
          variant="contained"
          onClick={handleGenerate}
          disabled={generating}
          startIcon={generating ? <CircularProgress size={16} /> : null}
        >
          {snippet ? 'Generate new keys' : 'Generate ML-DSA keys'}
        </Button>
      </CardActions>
    </Card>
  );
}

export default MlDsaKeyGeneratorCard;
