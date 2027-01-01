// npmPackages/international-patient-summary/client/components/GeneratePatientNarrativeModal.jsx
//
// Self-contained "Generate IPS / TOC Narrative" modal.
//
// - Delegates provider/model selection & live model discovery to
//   @node-on-fhir/byollmk's LlmProviderPicker.
// - Offers narrative format (IPS Structured, Transitions of Care, Clinical
//   Prose, Plain Language), target language, and an explicit "De-identify
//   before sending" switch for Cloud API calls (default ON; one-click toggle).
// - Uses patient-first 21st Century Cures privacy framing (no BAA nagging)
//   while preserving the session-once destination confirmation dialog.
// - Writes Session.ipsComposition + Session.ipsCompositionPatientId +
//   Session.ipsGenerationMeta and invokes onGenerated(narrative, result).
//
// Rendered by both the IPS page and the Chronicle workstation footer.
// Props: { open, onClose, onGenerated }.

import React, { useState, useEffect } from 'react';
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
  Divider,
  IconButton,
  LinearProgress,
  MenuItem,
  Paper,
  Switch,
  TextField,
  Tooltip,
  Typography
} from '@mui/material';
import { alpha, darken, lighten } from '@mui/material/styles';

import HelpOutlineIcon from '@mui/icons-material/HelpOutline';
import ShieldOutlinedIcon from '@mui/icons-material/ShieldOutlined';
import WarningIcon from '@mui/icons-material/Warning';

import {
  LlmProviderPicker,
  DEFAULT_LLM_SELECTION,
  isLlmSelectionReady,
  checkLlmEndpoint,
  destinationUrlForSelection
} from '@node-on-fhir/byollmk';

import { NARRATIVE_FORMATS, NARRATIVE_LANGUAGES } from '../../lib/ipsPromptBuilder.js';
import { generateNarrative, currentNarrativePatientId } from '../lib/narrativeEngine.js';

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
  const [format, setFormat] = useState('structured');
  const [language, setLanguage] = useState('English');
  const [deidentify, setDeidentify] = useState(true);

  const [loading, setLoading] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [generationStatus, setGenerationStatus] = useState('');
  const [downloadProgress, setDownloadProgress] = useState(0);
  const [errorMessage, setErrorMessage] = useState('');
  const [endpointError, setEndpointError] = useState('');
  // { origin, host } awaiting explicit user confirmation, or null
  const [pendingDestination, setPendingDestination] = useState(null);

  const canGenerate = !loading && isLlmSelectionReady(selection, savedKeyStatus);
  const activeFormatMeta = NARRATIVE_FORMATS.find(function(f) { return f.id === format; }) || NARRATIVE_FORMATS[0];

  // Live elapsed timer during generation so 10-25s model calls feel responsive.
  useEffect(function() {
    if (!loading) {
      setElapsedSeconds(0);
      return;
    }
    const started = Date.now();
    const timer = setInterval(function() {
      setElapsedSeconds(Math.floor((Date.now() - started) / 1000));
    }, 1000);
    return function() { clearInterval(timer); };
  }, [loading]);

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
    setGenerationStatus('Gathering your health records…');
    setDownloadProgress(0);

    try {
      const patientId = currentNarrativePatientId();
      const config = {
        patientId: patientId,
        mode: selection.mode,
        provider: selection.mode,
        apiProvider: selection.apiProvider,
        model: selection.model,
        useSavedKey: selection.useSavedKey,
        apiKey: selection.useSavedKey ? '' : selection.apiKey,
        saveKeyToProfile: selection.saveKeyToProfile,
        endpoint: selection.endpoint,
        format: format,
        language: language,
        deidentify: selection.mode === 'byollmk' ? deidentify : false,
        rehydrateName: true,
        onProgress: function(status, progress) {
          setGenerationStatus(status);
          if (typeof progress === 'number') {
            setDownloadProgress(progress);
          }
        }
      };

      const result = await generateNarrative(config);
      const narrative = typeof result === 'string' ? result : get(result, 'narrative', '');

      Session.set('ipsComposition', narrative);
      Session.set('ipsCompositionPatientId', patientId || '');
      Session.set('ipsGenerationMeta', typeof result === 'object' ? {
        provider: result.provider,
        model: result.model,
        format: result.format,
        language: result.language,
        deidentified: Boolean(result.deidentified),
        truncated: Boolean(result.truncated),
        totalResources: result.totalResources || 0,
        emptySections: result.emptySections || [],
        generatedAt: result.generatedAt || new Date().toISOString()
      } : null);

      if (typeof onGenerated === 'function') {
        onGenerated(narrative, result);
      }

      setGenerationStatus('Summary ready.');
      setTimeout(function() {
        setLoading(false);
        setGenerationStatus('');
        setDownloadProgress(0);
        if (typeof onClose === 'function') {
          onClose();
        }
      }, 650);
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
            Generate Summary Narrative
          </Typography>
          <Tooltip title="Builds a defensive, source-bounded text narrative from all documented sections in your record, ready to embed into an IPS or Transitions of Care (TOC) FHIR Composition.">
            <IconButton size="small" aria-label="About summary generation">
              <HelpOutlineIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        </Box>
      </DialogTitle>

      <DialogContent dividers sx={{ py: 2.25, display: 'flex', flexDirection: 'column', gap: 2 }}>
        {/* Summary Format & Language */}
        <Box sx={{ display: 'flex', gap: 1.5, flexWrap: { xs: 'wrap', sm: 'nowrap' } }}>
          <TextField
            select
            fullWidth
            size="small"
            disabled={loading}
            label="Narrative style"
            value={format}
            onChange={function(e) { setFormat(e.target.value); }}
            helperText={activeFormatMeta.description}
          >
            {NARRATIVE_FORMATS.map(function(item) {
              return (
                <MenuItem key={item.id} value={item.id}>
                  {item.label}
                </MenuItem>
              );
            })}
          </TextField>

          <TextField
            select
            size="small"
            disabled={loading}
            label="Language"
            value={language}
            onChange={function(e) { setLanguage(e.target.value); }}
            sx={{ minWidth: { xs: '100%', sm: 165 }, flexShrink: 0 }}
          >
            {NARRATIVE_LANGUAGES.map(function(lang) {
              return (
                <MenuItem key={lang} value={lang}>
                  {lang}
                </MenuItem>
              );
            })}
          </TextField>
        </Box>

        <Divider />

        {/* Shared BYOLLMK Provider & Live Model Picker */}
        <LlmProviderPicker
          value={selection}
          onChange={handleSelectionChange}
          disabled={loading}
          onSavedKeyStatusChange={setSavedKeyStatus}
        />

        {/* Explicit De-identification Toggle for Cloud API calls */}
        {selection.mode === 'byollmk' && (
          <Box
            id="ipsDeidentifyToggleRow"
            sx={function(theme) {
              return {
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 1.5,
                px: 1.5,
                py: 1,
                borderRadius: 1.5,
                border: '1px solid',
                borderColor: deidentify ? alpha(theme.palette.primary.main, 0.35) : 'divider',
                bgcolor: deidentify ? alpha(theme.palette.primary.main, theme.palette.mode === 'dark' ? 0.12 : 0.05) : 'transparent'
              };
            }}
          >
            <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, minWidth: 0 }}>
              <ShieldOutlinedIcon sx={{ fontSize: 18, color: deidentify ? 'primary.main' : 'text.secondary', mt: 0.25, flexShrink: 0 }} />
              <Box>
                <Typography variant="body2" sx={{ fontWeight: 500, color: 'text.primary' }}>
                  De-identify before sending
                </Typography>
                <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', lineHeight: 1.35 }}>
                  {deidentify
                    ? 'Strips your name, MRN, address, and exact birth date before sending; restores your name locally.'
                    : 'Sends your full demographics along with clinical records using your personal API key.'}
                </Typography>
              </Box>
            </Box>
            <Switch
              id="ipsDeidentifySwitch"
              size="small"
              disabled={loading}
              checked={deidentify}
              onChange={function(e) { setDeidentify(e.target.checked); }}
              inputProps={{ 'aria-label': 'De-identify before sending' }}
            />
          </Box>
        )}

        {endpointError && (
          <Alert id="narrativeEndpointError" severity="error" sx={alertSx('error')}>
            <AlertTitle>Endpoint cannot be used</AlertTitle>
            <Typography variant="body2">{endpointError}</Typography>
          </Alert>
        )}

        {errorMessage && (
          <Alert id="narrativeGenerationError" severity="error" sx={alertSx('error')}>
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
                {generationStatus}{elapsedSeconds > 0 ? ' (' + elapsedSeconds + 's)' : ''}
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
            <Typography variant="h6" component="span">Send summary data to this endpoint?</Typography>
          </Box>
        </DialogTitle>
        <DialogContent dividers>
          <Typography variant="body2" sx={{ color: 'text.primary', mb: 2 }}>
            {selection.mode === 'byollmk' && deidentify
              ? 'Generating this summary sends your de-identified clinical data (problems, allergies, medications, labs, vitals, and procedures — without your name, MRN, address, or exact DOB) to:'
              : 'Generating this summary sends your health record data (demographics, problems, allergies, medications, labs, vitals, and procedures) to:'}
          </Typography>
          <Paper variant="outlined" sx={{ p: 1.5, mb: 2, bgcolor: 'action.hover' }}>
            <Typography id="confirmNarrativeDestinationHost" variant="subtitle1" fontFamily="monospace" sx={{ color: 'text.primary', wordBreak: 'break-all' }}>
              {get(pendingDestination, 'host', '')}
            </Typography>
            <Typography variant="caption" sx={{ color: 'text.secondary', wordBreak: 'break-all' }}>
              {get(pendingDestination, 'origin', '')}
            </Typography>
          </Paper>
          <Alert severity="info" sx={alertSx('info')}>
            <AlertTitle>Your personal API key · 21st Century Cures access</AlertTitle>
            <Typography variant="body2">
              This request is sent under your own API key and that provider's terms (outside HIPAA).
              Continue only if you are comfortable sharing this summary with the host shown above.
              The request is sent by this server and recorded in your local audit log.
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
