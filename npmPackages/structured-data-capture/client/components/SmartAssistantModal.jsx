// npmPackages/structured-data-capture/client/components/SmartAssistantModal.jsx
//
// Smart Assistant (FillBot) dialog for Structured Data Capture assessments.
// Uses @node-on-fhir/byollmk (Cloud API BYOK, Browser WebLLM, or Local Ollama)
// to prefill a FHIR Questionnaire from the patient's saved IPS Narrative
// Composition + structured demographics, with a human-in-the-loop review step
// before applying answers to the form.

import React, { useState, useEffect, useMemo } from 'react';
import { Meteor } from 'meteor/meteor';
import { Session } from 'meteor/session';
import { get } from 'lodash';

import {
  Alert,
  AlertTitle,
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  FormControlLabel,
  LinearProgress,
  MenuItem,
  Paper,
  Stack,
  Switch,
  TextField,
  Typography
} from '@mui/material';
import { alpha } from '@mui/material/styles';

import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import DescriptionOutlinedIcon from '@mui/icons-material/DescriptionOutlined';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import CheckCircleOutlineIcon from '@mui/icons-material/CheckCircleOutline';
import RefreshIcon from '@mui/icons-material/Refresh';

import {
  LlmProviderPicker,
  DEFAULT_LLM_SELECTION,
  isLlmSelectionReady,
  checkLlmEndpoint,
  destinationUrlForSelection,
  runWebLlmCompletion
} from '@node-on-fhir/byollmk';

import { PrefillUtils } from '../../lib/PrefillUtils.js';

// Session-scoped confirmed destinations (same pattern as GeneratePatientNarrativeModal).
const confirmedDestinations = new Set();

function formatDateShort(raw) {
  if (!raw || typeof raw !== 'string') { return ''; }
  return raw.slice(0, 10);
}

export function SmartAssistantModal({
  open,
  onClose,
  questionnaire,
  patient,
  patientId,
  onApplyAnswers,
  onOpenIps
}) {
  const [selection, setSelection] = useState(DEFAULT_LLM_SELECTION);
  const [savedKeyStatus, setSavedKeyStatus] = useState({});
  const [includeDemographics, setIncludeDemographics] = useState(true);

  // Loaded IPS Composition context
  const [contextLoading, setContextLoading] = useState(false);
  const [compositions, setCompositions] = useState([]);
  const [selectedCompositionId, setSelectedCompositionId] = useState('');
  const [selectedNarrative, setSelectedNarrative] = useState('');
  const [sessionNarrative, setSessionNarrative] = useState('');

  // Run state
  const [running, setRunning] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [statusMessage, setStatusMessage] = useState('');
  const [downloadProgress, setDownloadProgress] = useState(0);
  const [errorMessage, setErrorMessage] = useState('');
  const [endpointError, setEndpointError] = useState('');
  const [pendingDestination, setPendingDestination] = useState(null);

  // Proposed answers for review before applying
  const [proposal, setProposal] = useState(null); // { answers, totalQuestions, provider, model, truncated, compositionTitle }
  const [checkedLinkIds, setCheckedLinkIds] = useState({});

  const questionCatalog = useMemo(function() {
    const items = PrefillUtils.flattenAnswerableItems(questionnaire);
    const map = {};
    items.forEach(function(item) { map[item.linkId] = item; });
    return { items: items, byLinkId: map };
  }, [questionnaire]);

  // Load saved IPS Compositions for this patient whenever the dialog opens.
  useEffect(function() {
    if (!open || !patientId) { return undefined; }
    let cancelled = false;

    setContextLoading(true);
    setErrorMessage('');
    setEndpointError('');
    setProposal(null);
    setCheckedLinkIds({});

    // Check Session fallback only if it belongs to this patient (or untagged).
    const rawSessionNarrative = Session.get('ipsComposition') || '';
    const sessionPatId = Session.get('ipsCompositionPatientId') || '';
    const currentMongoId = get(patient, '_id', '');
    const currentFhirId = get(patient, 'id', '');
    const sessionMatches = Boolean(rawSessionNarrative) && (
      !sessionPatId
      || sessionPatId === patientId
      || (currentMongoId && sessionPatId === currentMongoId)
      || (currentFhirId && sessionPatId === currentFhirId)
    );
    setSessionNarrative(sessionMatches ? String(rawSessionNarrative) : '');

    Meteor.rpc('sdc.getPrefillContext', { patientId: patientId })
      .then(function(ctx) {
        if (cancelled) { return; }
        const comps = get(ctx, 'compositions', []);
        setCompositions(comps);
        setSelectedCompositionId(get(ctx, 'selectedCompositionId', '') || (comps[0] ? comps[0]._id : ''));
        setSelectedNarrative(get(ctx, 'selectedNarrative', ''));
      })
      .catch(function(err) {
        if (cancelled) { return; }
        console.warn('[SmartAssistantModal] getPrefillContext failed:', err.reason || err.message);
        setCompositions([]);
        setSelectedCompositionId('');
        setSelectedNarrative('');
      })
      .finally(function() {
        if (!cancelled) { setContextLoading(false); }
      });

    return function() { cancelled = true; };
  }, [open, patientId, patient]);

  // Fetch full narrative if the user picks a different saved Composition.
  function handleCompositionChange(nextId) {
    setSelectedCompositionId(nextId);
    setProposal(null);
    if (!nextId || !patientId) { return; }
    Meteor.rpc('sdc.getPrefillContext', { patientId: patientId, compositionId: nextId })
      .then(function(ctx) {
        setSelectedNarrative(get(ctx, 'selectedNarrative', ''));
      })
      .catch(function() { /* server will also resolve compositionId directly */ });
  }

  // Live elapsed timer during LLM call.
  useEffect(function() {
    if (!running) {
      setElapsedSeconds(0);
      return undefined;
    }
    const started = Date.now();
    const timer = setInterval(function() {
      setElapsedSeconds(Math.floor((Date.now() - started) / 1000));
    }, 1000);
    return function() { clearInterval(timer); };
  }, [running]);

  const activeComposition = compositions.find(function(c) { return c._id === selectedCompositionId; }) || null;
  const hasNarrativeSource = Boolean(activeComposition || sessionNarrative);
  const canRun = !running && !contextLoading && hasNarrativeSource && isLlmSelectionReady(selection, savedKeyStatus);

  function handleSelectionChange(next) {
    setEndpointError('');
    setErrorMessage('');
    setSelection(next);
  }

  function handleRunClick() {
    setEndpointError('');
    setErrorMessage('');

    const destinationUrl = destinationUrlForSelection({
      mode: selection.mode,
      apiProvider: selection.apiProvider,
      model: selection.model,
      endpoint: selection.endpoint
    });

    if (destinationUrl === null) {
      runAssistant();
      return;
    }

    const checked = checkLlmEndpoint(destinationUrl);
    if (!checked.ok) {
      setEndpointError(checked.reason);
      return;
    }

    if (confirmedDestinations.has(checked.origin)) {
      runAssistant();
      return;
    }

    setPendingDestination({ origin: checked.origin, host: checked.host });
  }

  function handleConfirmDestination() {
    if (pendingDestination) {
      confirmedDestinations.add(pendingDestination.origin);
    }
    setPendingDestination(null);
    runAssistant();
  }

  async function runAssistant() {
    setRunning(true);
    setErrorMessage('');
    setProposal(null);
    setDownloadProgress(0);
    setStatusMessage('Analyzing IPS summary against ' + questionCatalog.items.length + ' assessment questions…');

    try {
      let result;

      if (selection.mode === 'webllm') {
        const narrativeText = selectedNarrative || sessionNarrative;
        if (!narrativeText) {
          throw new Error('No IPS Narrative Summary found for this patient.');
        }
        const prompt = PrefillUtils.buildPrefillPrompt(questionnaire, narrativeText, {
          patient: includeDemographics ? patient : null
        });
        const rawText = await runWebLlmCompletion({
          model: selection.model,
          systemPrompt: PrefillUtils.PREFILL_SYSTEM_PROMPT,
          prompt: prompt,
          onProgress: function(msg, pct) {
            setStatusMessage(msg);
            if (typeof pct === 'number') { setDownloadProgress(pct); }
          }
        });
        const answers = PrefillUtils.parsePrefillAnswers(rawText, questionnaire);
        result = {
          answers: answers,
          totalQuestions: questionCatalog.items.length,
          provider: 'webllm',
          model: selection.model,
          truncated: false,
          compositionTitle: activeComposition ? activeComposition.title : 'IPS Narrative (session)'
        };
      } else {
        const provider = selection.mode === 'ollama' ? 'ollama' : selection.apiProvider;
        result = await Meteor.rpc('sdc.prefillFromIps', {
          questionnaire: questionnaire,
          patientId: patientId,
          compositionId: selectedCompositionId || undefined,
          narrative: !selectedCompositionId && sessionNarrative ? sessionNarrative : undefined,
          includeDemographics: includeDemographics,
          provider: provider,
          model: selection.model || undefined,
          apiKey: selection.mode === 'byollmk' && !selection.useSavedKey ? selection.apiKey : undefined,
          saveKeyToProfile: selection.mode === 'byollmk' && !selection.useSavedKey ? Boolean(selection.saveKeyToProfile) : false,
          endpoint: selection.endpoint || undefined
        });
      }

      const answers = get(result, 'answers', []);
      const initialChecked = {};
      answers.forEach(function(ans) { initialChecked[ans.linkId] = true; });
      setCheckedLinkIds(initialChecked);
      setProposal(result);
    } catch (err) {
      console.error('[SmartAssistantModal] prefill failed:', err);
      setErrorMessage(err.reason || err.message || 'Smart Assistant failed to analyze the assessment.');
    } finally {
      setRunning(false);
      setStatusMessage('');
      setDownloadProgress(0);
    }
  }

  function toggleChecked(linkId) {
    setCheckedLinkIds(function(prev) {
      return Object.assign({}, prev, { [linkId]: !prev[linkId] });
    });
  }

  function handleApply() {
    if (!proposal || !Array.isArray(proposal.answers)) { return; }
    const selectedAnswers = proposal.answers.filter(function(ans) {
      return checkedLinkIds[ans.linkId] !== false;
    });
    if (selectedAnswers.length === 0) { return; }
    if (typeof onApplyAnswers === 'function') {
      onApplyAnswers(selectedAnswers, proposal);
    }
    if (typeof onClose === 'function') {
      onClose();
    }
  }

  const selectedAnswerCount = proposal && Array.isArray(proposal.answers)
    ? proposal.answers.filter(function(a) { return checkedLinkIds[a.linkId] !== false; }).length
    : 0;

  return (
    <React.Fragment>
      <Dialog
        id="sdcSmartAssistantDialog"
        open={open === true}
        onClose={running ? undefined : onClose}
        maxWidth="sm"
        fullWidth
      >
        <DialogTitle sx={{ pb: 1.5 }}>
          <Stack direction="row" spacing={1} alignItems="center">
            <AutoAwesomeIcon color="primary" fontSize="small" />
            <Typography variant="h6" component="span" sx={{ fontWeight: 600 }}>
              Smart Assistant
            </Typography>
          </Stack>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.25 }}>
            Prefill &ldquo;{get(questionnaire, 'title', 'this assessment')}&rdquo; from the patient&apos;s IPS Narrative Composition.
          </Typography>
        </DialogTitle>

        <DialogContent dividers sx={{ py: 2.25, display: 'flex', flexDirection: 'column', gap: 2 }}>
          {/* Source IPS Composition section */}
          <Paper
            variant="outlined"
            sx={{
              p: 1.75,
              borderColor: 'divider',
              bgcolor: function(theme) {
                return theme.palette.mode === 'dark' ? alpha('#ffffff', 0.02) : alpha('#000000', 0.015);
              }
            }}
          >
            <Stack direction="row" spacing={1} alignItems="center" justifyContent="space-between" sx={{ mb: 1 }}>
              <Stack direction="row" spacing={0.75} alignItems="center">
                <DescriptionOutlinedIcon fontSize="small" color="action" />
                <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
                  Source IPS Narrative
                </Typography>
              </Stack>
              {activeComposition && (
                <Chip
                  size="small"
                  variant="outlined"
                  label={activeComposition.narrativeLength.toLocaleString() + ' chars'}
                  sx={{ height: 20, fontSize: 11 }}
                />
              )}
            </Stack>

            {contextLoading ? (
              <Stack direction="row" spacing={1} alignItems="center" sx={{ py: 0.5 }}>
                <CircularProgress size={16} />
                <Typography variant="body2" color="text.secondary">
                  Checking saved IPS Compositions…
                </Typography>
              </Stack>
            ) : compositions.length > 1 ? (
              <TextField
                select
                fullWidth
                size="small"
                label="Saved IPS Composition"
                value={selectedCompositionId}
                disabled={running}
                onChange={function(e) { handleCompositionChange(e.target.value); }}
                sx={{ mb: 1 }}
              >
                {compositions.map(function(comp) {
                  return (
                    <MenuItem key={comp._id} value={comp._id}>
                      {comp.title}{comp.date ? ' · ' + formatDateShort(comp.date) : ''}
                    </MenuItem>
                  );
                })}
              </TextField>
            ) : activeComposition ? (
              <Box>
                <Typography variant="body2" sx={{ fontWeight: 500 }}>
                  {activeComposition.title}
                  {activeComposition.date ? (
                    <Typography component="span" variant="caption" color="text.secondary" sx={{ ml: 1 }}>
                      {formatDateShort(activeComposition.date)}
                    </Typography>
                  ) : null}
                </Typography>
                {activeComposition.excerpt && (
                  <Typography
                    variant="caption"
                    color="text.secondary"
                    sx={{
                      display: '-webkit-box',
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: 'vertical',
                      overflow: 'hidden',
                      mt: 0.5
                    }}
                  >
                    {activeComposition.excerpt}
                  </Typography>
                )}
              </Box>
            ) : sessionNarrative ? (
              <Box>
                <Typography variant="body2" sx={{ fontWeight: 500 }}>
                  Unsaved IPS Narrative (current session)
                </Typography>
                <Typography
                  variant="caption"
                  color="text.secondary"
                  sx={{
                    display: '-webkit-box',
                    WebkitLineClamp: 2,
                    WebkitBoxOrient: 'vertical',
                    overflow: 'hidden',
                    mt: 0.5
                  }}
                >
                  {sessionNarrative.slice(0, 220)}
                </Typography>
              </Box>
            ) : (
              <Alert
                severity="warning"
                action={onOpenIps ? (
                  <Button color="inherit" size="small" onClick={onOpenIps}>
                    Open IPS
                  </Button>
                ) : null}
              >
                No IPS Narrative Summary is saved for this patient yet. Generate and save one on the International Patient Summary page first.
              </Alert>
            )}

            <FormControlLabel
              sx={{ mt: 1, ml: -0.5 }}
              control={
                <Switch
                  size="small"
                  checked={includeDemographics}
                  disabled={running}
                  onChange={function(e) { setIncludeDemographics(e.target.checked); }}
                />
              }
              label={
                <Typography variant="caption" color="text.secondary">
                  Also include recorded patient demographics (name, birth date, phone, address)
                </Typography>
              }
            />
          </Paper>

          {/* BYOLLMK Provider & Model Picker */}
          {!proposal && (
            <LlmProviderPicker
              open={open}
              value={selection}
              onChange={handleSelectionChange}
              onSavedKeyStatusChange={setSavedKeyStatus}
              disabled={running}
            />
          )}

          {/* Running indicator */}
          {running && (
            <Box>
              <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 0.5 }}>
                <Typography variant="caption" color="text.secondary">
                  {statusMessage || 'Analyzing…'}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  {elapsedSeconds}s
                </Typography>
              </Stack>
              <LinearProgress
                variant={downloadProgress > 0 ? 'determinate' : 'indeterminate'}
                value={downloadProgress}
              />
            </Box>
          )}

          {endpointError && (
            <Alert severity="error" onClose={function() { setEndpointError(''); }}>
              {endpointError}
            </Alert>
          )}

          {errorMessage && (
            <Alert severity="error" onClose={function() { setErrorMessage(''); }}>
              {errorMessage}
            </Alert>
          )}

          {/* Proposed answers review list */}
          {proposal && (
            <Box>
              <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 1 }}>
                <Stack direction="row" spacing={0.75} alignItems="center">
                  <CheckCircleOutlineIcon color="success" fontSize="small" />
                  <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
                    {proposal.answers.length} of {proposal.totalQuestions || questionCatalog.items.length} questions matched
                  </Typography>
                </Stack>
                <Button
                  size="small"
                  startIcon={<RefreshIcon fontSize="small" />}
                  onClick={function() { setProposal(null); }}
                >
                  Change model
                </Button>
              </Stack>

              {proposal.truncated && (
                <Alert severity="warning" sx={{ mb: 1.5 }}>
                  The model output reached its token limit; some trailing answers may be omitted.
                </Alert>
              )}

              {proposal.answers.length === 0 ? (
                <Alert severity="info">
                  <AlertTitle>No directly supported answers found</AlertTitle>
                  The patient&apos;s IPS summary did not contain documented facts matching this assessment&apos;s questions, so the assistant left all fields blank rather than guessing.
                </Alert>
              ) : (
                <Paper variant="outlined" sx={{ maxHeight: 320, overflow: 'auto', borderColor: 'divider' }}>
                  {proposal.answers.map(function(ans, idx) {
                    const qItem = questionCatalog.byLinkId[ans.linkId];
                    const checked = checkedLinkIds[ans.linkId] !== false;
                    return (
                      <React.Fragment key={ans.linkId}>
                        {idx > 0 && <Divider />}
                        <Box
                          onClick={function() { toggleChecked(ans.linkId); }}
                          sx={{
                            display: 'flex',
                            alignItems: 'flex-start',
                            gap: 1,
                            p: 1.25,
                            cursor: 'pointer',
                            '&:hover': { bgcolor: 'action.hover' }
                          }}
                        >
                          <Checkbox
                            size="small"
                            checked={checked}
                            onChange={function() { toggleChecked(ans.linkId); }}
                            onClick={function(e) { e.stopPropagation(); }}
                            sx={{ p: 0.25, mt: 0.25 }}
                          />
                          <Box sx={{ flex: 1, minWidth: 0 }}>
                            <Stack direction="row" spacing={1} alignItems="baseline" justifyContent="space-between" flexWrap="wrap">
                              <Typography variant="body2" sx={{ fontWeight: 600 }}>
                                {get(qItem, 'text') || ans.linkId}
                              </Typography>
                              {get(qItem, 'section') && (
                                <Typography variant="caption" color="text.secondary">
                                  {qItem.section}
                                </Typography>
                              )}
                            </Stack>
                            <Typography variant="body2" color="primary.main" sx={{ mt: 0.25, fontWeight: 500 }}>
                              {PrefillUtils.formatAnswerDisplay(ans)}
                            </Typography>
                            {ans.reason && (
                              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.25 }}>
                                {ans.reason}
                              </Typography>
                            )}
                          </Box>
                        </Box>
                      </React.Fragment>
                    );
                  })}
                </Paper>
              )}

              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
                Unchecked or unsupported fields stay untouched. Applied answers are marked as AI-suggested until you review or edit them.
              </Typography>
            </Box>
          )}
        </DialogContent>

        <DialogActions sx={{ px: 3, py: 1.5 }}>
          <Button onClick={onClose} disabled={running}>
            Cancel
          </Button>
          {proposal ? (
            <Button
              id="sdcSmartAssistantApplyButton"
              variant="contained"
              disabled={selectedAnswerCount === 0}
              onClick={handleApply}
            >
              Apply {selectedAnswerCount} {selectedAnswerCount === 1 ? 'answer' : 'answers'} to form
            </Button>
          ) : (
            <Button
              id="sdcSmartAssistantRunButton"
              variant="contained"
              startIcon={running ? <CircularProgress size={16} color="inherit" /> : <AutoAwesomeIcon />}
              disabled={!canRun}
              onClick={handleRunClick}
            >
              {running ? 'Analyzing…' : 'Analyze & Suggest Answers'}
            </Button>
          )}
        </DialogActions>
      </Dialog>

      {/* External destination confirmation (once per host per browser session) */}
      <Dialog
        open={Boolean(pendingDestination)}
        onClose={function() { setPendingDestination(null); }}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <WarningAmberIcon color="warning" />
          Confirm External AI Endpoint
        </DialogTitle>
        <DialogContent>
          <Typography variant="body2" paragraph>
            Smart Assistant is about to send this patient&apos;s IPS summary{includeDemographics ? ' and demographics' : ''} to{' '}
            <strong>{get(pendingDestination, 'host', '')}</strong> using your API key to suggest form answers.
          </Typography>
          <Typography variant="caption" color="text.secondary">
            Only directly documented facts are extracted, and nothing is saved to the form until you review and apply the suggestions.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={function() { setPendingDestination(null); }}>Cancel</Button>
          <Button variant="contained" onClick={handleConfirmDestination}>Continue</Button>
        </DialogActions>
      </Dialog>
    </React.Fragment>
  );
}

export default SmartAssistantModal;
