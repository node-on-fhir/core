// npmPackages/international-patient-summary/client/components/GeneratePatientNarrativeModal.jsx
//
// Self-contained "Generate IPS Narrative" modal. Delegates provider/model
// selection and live model discovery to @node-on-fhir/byollmk's
// LlmProviderPicker, enforces the session-once destination confirmation before
// PHI leaves the browser, runs narrativeEngine, and writes Session.ipsComposition.
//
// Rendered by both the IPS page and the Chronicle workstation footer.
// Props: { open, onClose, onGenerated }.

import React, { useState } from 'react';
import { Session } from 'meteor/session';
import { get } from 'lodash';

import {
  Alert,
  AlertTitle,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  LinearProgress,
  Paper,
  Tooltip,
  Typography
} from '@mui/material';
import { darken, lighten } from '@mui/material/styles';

import HelpOutlineIcon from '@mui/icons-material/HelpOutline';
import WarningIcon from '@mui/icons-material/Warning';

import {
  LlmProviderPicker,
  DEFAULT_LLM_SELECTION,
  isLlmSelectionReady,
  checkLlmEndpoint,
  destinationUrlForSelection
} from '@node-on-fhir/byollmk';

import { generateNarrative } from '../lib/narrativeEngine.js';

// Destinations (URL origins) the user has already confirmed sending health
// information to. Module scope = this browser session: survives closing and
// reopening the dialog and is forgotten on reload. Deliberately not persisted.
const confirmedDestinations = new Set();

function alertSx(severity) {
  return function(theme) {
    if (theme.palette.mode !== 'dark') { return {}; }
    const main = get(theme.palette, severity + '.main', theme.palette.info.main);
    const bg = darken(main, 0.65);
    return {
      bgcolor: bg,
      color: theme.palette.getContrastText(bg),
      '& .MuiAlert-icon': { color: lighten(main, 0.35) },
      '& .MuiAlertTitle-root': { color: 'inherit' }
    };
  };
}

function GeneratePatientNarrativeModal({ open, onClose, onGenerated }) {
  const [selection, setSelection] = useState(DEFAULT_LLM_SELECTION);
  const [savedKeyStatus, setSavedKeyStatus] = useState({});
  const [loading, setLoading] = useState(false);
  const [generationStatus, setGenerationStatus] = useState('');
  const [downloadProgress, setDownloadProgress] = useState(0);
  const [errorMessage, setErrorMessage] = useState('');
  const [endpointError, setEndpointError] = useState('');
  // { origin, host } awaiting explicit user confirmation, or null
  const [pendingDestination, setPendingDestination] = useState(null);

  const canGenerate = !loading && isLlmSelectionReady(selection, savedKeyStatus);

  function handleSelectionChange(next) {
    setEndpointError('');
    setErrorMessage('');
    setSelection(next);
  }

  // Generate button: anything that leaves the browser requires explicit user
  // confirmation the first time a given destination origin is used this session.
  function handleGenerateClick() {
    setEndpointError('');
    setErrorMessage('');

    const destinationUrl = destinationUrlForSelection({
      mode: selection.mode,
      apiProvider: selection.apiProvider,
      model: selection.model,
      endpoint: selection.endpoint
    });

    if (destinationUrl === null) {
      handleGenerate();
      return;
    }

    const checked = checkLlmEndpoint(destinationUrl);
    if (!checked.ok) {
      console.warn('[GeneratePatientNarrativeModal] endpoint refused:', checked.reason);
      setEndpointError(checked.reason);
      return;
    }

    if (confirmedDestinations.has(checked.origin)) {
      handleGenerate();
      return;
    }

    setPendingDestination({ origin: checked.origin, host: checked.host });
  }

  function handleConfirmDestination() {
    if (pendingDestination) {
      confirmedDestinations.add(pendingDestination.origin);
    }
    setPendingDestination(null);
    handleGenerate();
  }

  function handleDeclineDestination() {
    setPendingDestination(null);
  }

  async function handleGenerate() {
    setLoading(true);
    setErrorMessage('');
    setGenerationStatus('Preparing narrative…');
    setDownloadProgress(0);

    try {
      const config = {
        mode: selection.mode,
        provider: selection.mode,
        apiProvider: selection.apiProvider,
        model: selection.model,
        useSavedKey: selection.useSavedKey,
        apiKey: selection.useSavedKey ? '' : selection.apiKey,
        saveKeyToProfile: selection.saveKeyToProfile,
        endpoint: selection.endpoint,
        onProgress: function(status, progress) {
          setGenerationStatus(status);
          if (typeof progress === 'number') {
            setDownloadProgress(progress);
          }
        }
      };

      const narrative = await generateNarrative(config);
      Session.set('ipsComposition', narrative);
      if (typeof onGenerated === 'function') {
        onGenerated(narrative);
      }

      setGenerationStatus('Narrative generated.');
      setTimeout(function() {
        setLoading(false);
        setGenerationStatus('');
        setDownloadProgress(0);
        if (typeof onClose === 'function') {
          onClose();
        }
      }, 900);
    } catch (error) {
      console.error('[GeneratePatientNarrativeModal] Error generating narrative:', error);
      setErrorMessage(error.reason || error.message || 'Narrative generation failed.');
      setGenerationStatus('');
      setDownloadProgress(0);
      setLoading(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={loading ? undefined : onClose}
      maxWidth="sm"
      fullWidth
    >
      <DialogTitle sx={{ pb: 1.5 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <Typography variant="h6" component="span" sx={{ fontWeight: 600 }}>
            Generate IPS Narrative
          </Typography>
          <Tooltip title="Choose a saved Cloud API key (Anthropic, OpenAI, Google, xAI), an in-browser WebLLM model, or a local Ollama server. API keys are managed in My Profile and stay server-side.">
            <IconButton size="small" aria-label="About LLM options">
              <HelpOutlineIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        </Box>
      </DialogTitle>

      <DialogContent dividers sx={{ py: 2.5 }}>
        <LlmProviderPicker
          value={selection}
          onChange={handleSelectionChange}
          disabled={loading}
          onSavedKeyStatusChange={setSavedKeyStatus}
        />

        {endpointError && (
          <Alert id="narrativeEndpointError" severity="error" sx={[{ mt: 2 }, alertSx('error')]}>
            <AlertTitle>Endpoint cannot be used</AlertTitle>
            <Typography variant="body2">{endpointError}</Typography>
          </Alert>
        )}

        {errorMessage && (
          <Alert id="narrativeGenerationError" severity="error" sx={[{ mt: 2 }, alertSx('error')]}>
            <Typography variant="body2">{errorMessage}</Typography>
          </Alert>
        )}
      </DialogContent>

      <DialogActions sx={{ px: 3, py: 1.5 }}>
        <Box sx={{ flex: 1, mr: 2, minWidth: 0 }}>
          {loading && (
            <Box>
              {downloadProgress > 0 && downloadProgress < 100 && (
                <LinearProgress
                  variant="determinate"
                  value={downloadProgress}
                  sx={{ mb: 0.5, borderRadius: 1 }}
                />
              )}
              <Typography variant="caption" sx={{ color: 'text.secondary' }} noWrap>
                {generationStatus}
              </Typography>
            </Box>
          )}
        </Box>
        <Button onClick={onClose} disabled={loading} sx={{ textTransform: 'none' }}>
          Cancel
        </Button>
        <Button
          id="generateNarrativeButton"
          onClick={handleGenerateClick}
          variant="contained"
          disabled={!canGenerate}
          startIcon={loading ? <CircularProgress size={16} color="inherit" /> : null}
          sx={{ textTransform: 'none' }}
        >
          {loading ? 'Generating…' : 'Generate Narrative'}
        </Button>
      </DialogActions>

      {/* Explicit confirmation before health information is sent to an external
          destination for the first time in this session. Theme tokens only. */}
      <Dialog
        id="confirmNarrativeDestinationDialog"
        open={Boolean(pendingDestination)}
        onClose={handleDeclineDestination}
        maxWidth="sm"
        fullWidth
      >
        <DialogTitle>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <WarningIcon sx={{ color: 'warning.main' }} />
            <Typography variant="h6" component="span">Send health information to this endpoint?</Typography>
          </Box>
        </DialogTitle>
        <DialogContent dividers>
          <Typography variant="body2" sx={{ color: 'text.primary', mb: 2 }}>
            Generating this narrative sends the selected patient's health information
            (demographics, problems, allergies and medications) to:
          </Typography>
          <Paper variant="outlined" sx={{ p: 1.5, mb: 2, bgcolor: 'action.hover' }}>
            <Typography id="confirmNarrativeDestinationHost" variant="subtitle1" fontFamily="monospace" sx={{ color: 'text.primary', wordBreak: 'break-all' }}>
              {get(pendingDestination, 'host', '')}
            </Typography>
            <Typography variant="caption" sx={{ color: 'text.secondary', wordBreak: 'break-all' }}>
              {get(pendingDestination, 'origin', '')}
            </Typography>
          </Paper>
          <Alert severity="warning" sx={alertSx('warning')}>
            <AlertTitle>This endpoint is outside this system's control</AlertTitle>
            <Typography variant="body2">
              Once sent, the information is handled by whoever operates that endpoint, under their
              terms, not this system's. Continue only if it is your own model or a service you are
              permitted to share this information with. The request is made by this application's
              server, and the send is recorded in the audit log with the destination shown above.
            </Typography>
          </Alert>
          <Typography variant="caption" sx={{ display: 'block', mt: 2, color: 'text.secondary' }}>
            You will not be asked again for this endpoint until the page is reloaded.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button id="declineNarrativeDestinationButton" onClick={handleDeclineDestination}>
            Cancel
          </Button>
          <Button
            id="confirmNarrativeDestinationButton"
            onClick={handleConfirmDestination}
            variant="contained"
            color="warning"
          >
            Send to {get(pendingDestination, 'host', 'endpoint')}
          </Button>
        </DialogActions>
      </Dialog>
    </Dialog>
  );
}

export { GeneratePatientNarrativeModal };
export default GeneratePatientNarrativeModal;
