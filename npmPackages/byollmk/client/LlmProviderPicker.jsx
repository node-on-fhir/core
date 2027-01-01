// npmPackages/byollmk/client/LlmProviderPicker.jsx
//
// Reusable, compact LLM provider & model selector shared across Honeycomb
// workflows (IPS narrative generation, PDF extraction, etc.).
//
// Features:
//   - 3-way segmented mode switch: Cloud API (BYOK) · Browser (WebLLM) · Local (Ollama)
//   - Provider pills with live saved-key status from `/my-profile` (never reads
//     or exposes raw keys to the browser)
//   - Always-up-to-date model lists fetched server-side via `byollmk.listModels`
//     (reusing core's `imports/lib/apiKeyChecks.js` endpoints + Ollama `/api/tags`),
//     with featured chips + searchable dropdown when many models exist
//   - Autofill-safe one-off key entry (`type="text"` + `WebkitTextSecurity`)
//   - Collapsed Advanced disclosure for custom endpoints / proxies
//   - Single mode-specific privacy line (100% MUI theme tokens, light & dark safe)

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Meteor } from 'meteor/meteor';
import { useNavigate } from 'react-router-dom';
import { get } from 'lodash';

import {
  Autocomplete,
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  Collapse,
  FormControlLabel,
  IconButton,
  Link,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography
} from '@mui/material';
import { alpha } from '@mui/material/styles';

import CloudQueueIcon from '@mui/icons-material/CloudQueue';
import ComputerIcon from '@mui/icons-material/Computer';
import DnsOutlinedIcon from '@mui/icons-material/DnsOutlined';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import RefreshIcon from '@mui/icons-material/Refresh';
import VisibilityIcon from '@mui/icons-material/Visibility';
import VisibilityOffIcon from '@mui/icons-material/VisibilityOff';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import SecurityIcon from '@mui/icons-material/Security';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import StarOutlineIcon from '@mui/icons-material/StarOutline';
import KeyIcon from '@mui/icons-material/Key';

import {
  CLOUD_PROVIDERS,
  getCloudProviderMeta,
  getFallbackModels,
  destinationUrlForSelection
} from '../lib/modelCatalog.js';
import { detectCachedWebLlmModels, isWebLlmModelCached } from './webllmRunner.js';

export const DEFAULT_LLM_SELECTION = {
  mode: 'byollmk',
  apiProvider: 'anthropic',
  model: 'claude-sonnet-4-6',
  useSavedKey: true,
  apiKey: '',
  saveKeyToProfile: false,
  endpoint: ''
};

// Autofill-safe key box (same posture as ApiKeysCard.jsx and UmlsKeyGuard.jsx):
// browsers ignore autoComplete="off" on type="password" and autofill saved
// login passwords into API key fields.
function MaskedKeyField({ value, onChange, placeholder, disabled, label = 'API key' }) {
  const [visible, setVisible] = useState(false);

  return (
    <TextField
      fullWidth
      size="small"
      type="text"
      name="byollmk-service-api-key"
      autoComplete="off"
      label={label}
      value={value}
      disabled={disabled}
      placeholder={placeholder}
      onChange={function(event) { onChange(event.target.value.trim()); }}
      inputProps={{
        autoCorrect: 'off',
        autoCapitalize: 'off',
        spellCheck: false,
        'data-1p-ignore': 'true',
        'data-lpignore': 'true',
        'data-bwignore': 'true',
        'data-form-type': 'other',
        style: (visible || !value) ? undefined : { WebkitTextSecurity: 'disc' }
      }}
      InputProps={{
        endAdornment: (
          <IconButton
            size="small"
            aria-label={visible ? 'Hide API key' : 'Show API key'}
            onMouseDown={function(e) { e.preventDefault(); }}
            onClick={function() { setVisible(!visible); }}
            edge="end"
          >
            {visible ? <VisibilityOffIcon sx={{ fontSize: 16 }} /> : <VisibilityIcon sx={{ fontSize: 16 }} />}
          </IconButton>
        )
      }}
    />
  );
}

// Whether a selection has everything needed to run.
export function isLlmSelectionReady(selection, savedKeyStatus) {
  if (!selection || !selection.model) {
    return false;
  }
  if (selection.mode === 'byollmk') {
    const saved = Boolean(get(savedKeyStatus, selection.apiProvider + '.saved', false));
    if (selection.useSavedKey && saved) {
      return true;
    }
    const key = String(selection.apiKey || '').trim();
    return key.length > 0 && /^[\x21-\x7E]+$/.test(key);
  }
  return true;
}

export default function LlmProviderPicker({
  value,
  onChange,
  disabled = false,
  autoSelectSavedProvider = true,
  onSavedKeyStatusChange
}) {
  const navigate = useNavigate();
  const selection = Object.assign({}, DEFAULT_LLM_SELECTION, value || {});

  const [savedKeys, setSavedKeys] = useState({});
  const [savedKeysLoaded, setSavedKeysLoaded] = useState(false);

  // Per-provider live/cached/fallback catalog state:
  // { [providerId]: { models, source, loading, keyRejected, note } }
  const [catalogs, setCatalogs] = useState({});
  const [cachedWebLlm, setCachedWebLlm] = useState([]);
  const [checkingWebLlmCache, setCheckingWebLlmCache] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(Boolean(selection.mode === 'byollmk' && selection.endpoint));

  const initializedRef = useRef(false);
  const userSelectedModelRef = useRef(false);
  const selectionRef = useRef(selection);
  selectionRef.current = selection;

  const patch = useCallback(function(changes) {
    if (typeof onChange === 'function') {
      onChange(Object.assign({}, selectionRef.current, changes));
    }
  }, [onChange]);

  // Load saved-key summary (masked only — never raw secrets) once on mount.
  const loadSavedKeyStatus = useCallback(async function() {
    try {
      const status = await Meteor.rpc('byollmk.savedKeyStatus', {});
      const map = status || {};
      setSavedKeys(map);
      if (typeof onSavedKeyStatusChange === 'function') {
        onSavedKeyStatusChange(map);
      }

      // First load: auto-pick the first cloud provider that already has a saved
      // key so the user can generate in one click without hunting for keys.
      if (!initializedRef.current && autoSelectSavedProvider) {
        initializedRef.current = true;
        const firstSaved = CLOUD_PROVIDERS.find(function(p) {
          return Boolean(get(map, p.id + '.saved', false));
        });
        if (firstSaved) {
          const fallbackList = getFallbackModels(firstSaved.id);
          patch({
            mode: 'byollmk',
            apiProvider: firstSaved.id,
            useSavedKey: true,
            model: get(fallbackList, '0.id', '')
          });
        } else {
          // No cloud keys saved yet: default to Browser (WebLLM) so the user
          // lands on a ready-to-use local option instead of an empty key form.
          const webModels = getFallbackModels('webllm');
          patch({
            mode: 'webllm',
            useSavedKey: false,
            model: get(webModels, '0.id', '')
          });
        }
      }
    } catch (error) {
      // Older server without byollmk.savedKeyStatus: degrade quietly.
      setSavedKeys({});
    } finally {
      setSavedKeysLoaded(true);
    }
  }, [autoSelectSavedProvider, onSavedKeyStatusChange, patch]);

  // Fetch live models for a provider (cloud or ollama).
  const fetchProviderModels = useCallback(async function(providerId, options = {}) {
    const forceRefresh = Boolean(options.forceRefresh);
    const explicitKey = typeof options.apiKey === 'string' ? options.apiKey : '';
    const endpoint = typeof options.endpoint === 'string' ? options.endpoint : '';

    setCatalogs(function(prev) {
      const existing = prev[providerId] || { models: getFallbackModels(providerId), source: 'fallback' };
      return Object.assign({}, prev, {
        [providerId]: Object.assign({}, existing, { loading: true, keyRejected: false, note: '' })
      });
    });

    try {
      const result = await Meteor.rpc('byollmk.listModels', {
        provider: providerId,
        apiKey: explicitKey || undefined,
        endpoint: endpoint || undefined,
        forceRefresh: forceRefresh
      });
      const models = Array.isArray(get(result, 'models')) ? result.models : getFallbackModels(providerId);
      const source = get(result, 'source', 'fallback');
      const keyRejected = Boolean(get(result, 'keyRejected', false));
      const note = get(result, 'note', '');

      setCatalogs(function(prev) {
        return Object.assign({}, prev, {
          [providerId]: { models: models, source: source, loading: false, keyRejected: keyRejected, note: note }
        });
      });

      // Keep the selected model valid — and if the user hasn't explicitly
      // clicked a model yet, auto-promote to the newest featured live model so
      // we don't cling to an older static fallback (e.g. Sonnet 4.6 when 5.6
      // is live).
      const current = selectionRef.current;
      const isCurrentCloud = current.mode === 'byollmk' && current.apiProvider === providerId;
      const isCurrentOllama = current.mode === 'local-ollama' && providerId === 'ollama';
      if ((isCurrentCloud || isCurrentOllama) && models.length > 0) {
        const stillExists = models.some(function(m) { return m.id === current.model; });
        const preferred = models.find(function(m) { return m.featured; }) || models[0];
        if (!current.model || !stillExists || (!userSelectedModelRef.current && source !== 'fallback')) {
          patch({ model: preferred.id });
        }
      }
    } catch (error) {
      setCatalogs(function(prev) {
        return Object.assign({}, prev, {
          [providerId]: {
            models: getFallbackModels(providerId),
            source: 'fallback',
            loading: false,
            keyRejected: false,
            note: error.reason || error.message || ''
          }
        });
      });
    }
  }, [patch]);

  const refreshWebLlmCache = useCallback(async function() {
    setCheckingWebLlmCache(true);
    try {
      const found = await detectCachedWebLlmModels();
      setCachedWebLlm(found);
    } finally {
      setCheckingWebLlmCache(false);
    }
  }, []);

  useEffect(function() {
    loadSavedKeyStatus();
    refreshWebLlmCache();
  }, [loadSavedKeyStatus, refreshWebLlmCache]);

  // Auto-load live models when switching to a cloud provider that has a saved
  // key (and hasn't been loaded yet in this picker session), or to Ollama.
  useEffect(function() {
    if (!savedKeysLoaded) { return; }
    if (selection.mode === 'byollmk') {
      const providerId = selection.apiProvider;
      const hasSaved = Boolean(get(savedKeys, providerId + '.saved', false));
      if (hasSaved && !catalogs[providerId]) {
        fetchProviderModels(providerId);
      }
    } else if (selection.mode === 'local-ollama') {
      if (!catalogs.ollama) {
        fetchProviderModels('ollama', { endpoint: selection.endpoint || 'http://localhost:11434' });
      }
    }
  }, [savedKeysLoaded, selection.mode, selection.apiProvider, savedKeys, catalogs, fetchProviderModels, selection.endpoint]);

  // ── Mode / Provider Handlers ───────────────────────────────────────────

  function handleModeChange(event, nextMode) {
    if (!nextMode || nextMode === selection.mode) { return; }
    userSelectedModelRef.current = false;
    if (nextMode === 'webllm') {
      const models = getFallbackModels('webllm');
      patch({ mode: 'webllm', model: get(models, '0.id', '') });
    } else if (nextMode === 'local-ollama') {
      const list = get(catalogs, 'ollama.models') || getFallbackModels('ollama');
      patch({
        mode: 'local-ollama',
        endpoint: selection.endpoint || 'http://localhost:11434',
        model: get(list, '0.id', 'llama3.2')
      });
    } else {
      const providerId = selection.apiProvider || 'anthropic';
      const hasSaved = Boolean(get(savedKeys, providerId + '.saved', false));
      const list = get(catalogs, providerId + '.models') || getFallbackModels(providerId);
      const preferred = list.find(function(m) { return m.featured; }) || list[0];
      patch({
        mode: 'byollmk',
        apiProvider: providerId,
        useSavedKey: hasSaved,
        endpoint: selection.endpoint === 'http://localhost:11434' ? '' : selection.endpoint,
        model: get(preferred, 'id', '')
      });
    }
  }

  function handleCloudProviderSelect(providerId) {
    if (providerId === selection.apiProvider) { return; }
    userSelectedModelRef.current = false;
    const hasSaved = Boolean(get(savedKeys, providerId + '.saved', false));
    const list = get(catalogs, providerId + '.models') || getFallbackModels(providerId);
    const preferred = list.find(function(m) { return m.featured; }) || list[0];
    patch({
      apiProvider: providerId,
      useSavedKey: hasSaved,
      apiKey: '',
      model: get(preferred, 'id', '')
    });
  }

  // ── Derived View State ─────────────────────────────────────────────────

  const activeCloudMeta = getCloudProviderMeta(selection.apiProvider) || CLOUD_PROVIDERS[0];
  const activeSavedEntry = get(savedKeys, selection.apiProvider, { saved: false, maskedValue: '' });
  const activeCatalog = selection.mode === 'byollmk'
    ? (catalogs[selection.apiProvider] || { models: getFallbackModels(selection.apiProvider), source: 'fallback', loading: false })
    : selection.mode === 'local-ollama'
      ? (catalogs.ollama || { models: getFallbackModels('ollama'), source: 'fallback', loading: false })
      : { models: getFallbackModels('webllm'), source: 'fallback', loading: false };

  const allModels = activeCatalog.models || [];
  const featuredModels = allModels.filter(function(m) { return m.featured; });
  const chipModels = featuredModels.length > 0 ? featuredModels.slice(0, 4) : allModels.slice(0, 4);
  // If the user selected a non-featured model from the full dropdown, surface
  // it right in the chip row so the active choice is always unmistakable.
  const selectedModelObj = allModels.find(function(m) { return m.id === selection.model; });
  const visibleChips = (selectedModelObj && !chipModels.some(function(m) { return m.id === selectedModelObj.id; }))
    ? chipModels.concat([selectedModelObj])
    : chipModels;
  const hasExtraModels = allModels.length > chipModels.length;

  const destinationUrl = destinationUrlForSelection({
    mode: selection.mode,
    apiProvider: selection.apiProvider,
    model: selection.model,
    endpoint: selection.endpoint
  });
  let destinationHost = '';
  if (destinationUrl) {
    try {
      destinationHost = new URL(destinationUrl).host;
    } catch (e) {
      destinationHost = destinationUrl;
    }
  }

  const catalogBadge = activeCatalog.loading
    ? 'Checking models…'
    : activeCatalog.source === 'live'
      ? 'Live · ' + allModels.length + ' model' + (allModels.length === 1 ? '' : 's')
      : activeCatalog.source === 'cache'
        ? 'Up to date · ' + allModels.length + ' models'
        : 'Default list';

  return (
    <Box id="llmProviderPicker" sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      {/* 1. Compact 3-way mode switch */}
      <ToggleButtonGroup
        fullWidth
        exclusive
        size="small"
        disabled={disabled}
        value={selection.mode}
        onChange={handleModeChange}
        aria-label="LLM execution mode"
        sx={{
          '& .MuiToggleButton-root': {
            textTransform: 'none',
            fontWeight: 500,
            py: 0.9,
            gap: 0.75,
            borderColor: 'divider'
          }
        }}
      >
        <ToggleButton value="byollmk" id="llmModeCloud">
          <CloudQueueIcon sx={{ fontSize: 17 }} />
          Cloud API (BYOK)
        </ToggleButton>
        <ToggleButton value="webllm" id="llmModeWebllm">
          <ComputerIcon sx={{ fontSize: 17 }} />
          Browser (WebLLM)
        </ToggleButton>
        <ToggleButton value="local-ollama" id="llmModeOllama">
          <DnsOutlinedIcon sx={{ fontSize: 17 }} />
          Ollama (Local)
        </ToggleButton>
      </ToggleButtonGroup>

      {/* 2A. Cloud API (BYOK) panel */}
      {selection.mode === 'byollmk' && (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          {/* Provider pills */}
          <Box>
            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 1 }}>
              <Typography variant="caption" sx={{ fontWeight: 600, color: 'text.secondary', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                Provider
              </Typography>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                  {catalogBadge}
                </Typography>
                <Tooltip title="Refresh available models from provider">
                  <span>
                    <IconButton
                      size="small"
                      disabled={disabled || activeCatalog.loading || (!activeSavedEntry.saved && !selection.apiKey)}
                      onClick={function() {
                        fetchProviderModels(selection.apiProvider, {
                          forceRefresh: true,
                          apiKey: selection.useSavedKey ? '' : selection.apiKey
                        });
                      }}
                    >
                      {activeCatalog.loading
                        ? <CircularProgress size={14} color="inherit" />
                        : <RefreshIcon sx={{ fontSize: 16 }} />}
                    </IconButton>
                  </span>
                </Tooltip>
              </Box>
            </Box>

            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
              {CLOUD_PROVIDERS.map(function(provider) {
                const isSelected = selection.apiProvider === provider.id;
                const isSaved = Boolean(get(savedKeys, provider.id + '.saved', false));
                return (
                  <Chip
                    key={provider.id}
                    id={'llmProvider-' + provider.id}
                    disabled={disabled}
                    clickable
                    onClick={function() { handleCloudProviderSelect(provider.id); }}
                    color={isSelected ? 'primary' : 'default'}
                    variant={isSelected ? 'filled' : 'outlined'}
                    label={
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                        <Box
                          component="span"
                          sx={{
                            width: 7,
                            height: 7,
                            borderRadius: '50%',
                            bgcolor: isSaved
                              ? (isSelected ? 'primary.contrastText' : 'success.main')
                              : 'transparent',
                            border: isSaved ? 'none' : '1px solid',
                            borderColor: isSelected ? 'primary.contrastText' : 'text.disabled',
                            opacity: isSaved ? 1 : 0.55
                          }}
                        />
                        <span>{provider.label}</span>
                      </Box>
                    }
                    sx={{ fontWeight: isSelected ? 600 : 400 }}
                  />
                );
              })}
            </Box>
          </Box>

          {/* Model chips + searchable full list */}
          <Box>
            <Typography variant="caption" sx={{ display: 'block', mb: 1, fontWeight: 600, color: 'text.secondary', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Model
            </Typography>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75 }}>
              {visibleChips.map(function(model) {
                const isSelected = selection.model === model.id;
                return (
                  <Chip
                    key={model.id}
                    size="small"
                    disabled={disabled}
                    clickable
                    label={model.label || model.id}
                    onClick={function() { userSelectedModelRef.current = true; patch({ model: model.id }); }}
                    color={isSelected ? 'primary' : 'default'}
                    variant={isSelected ? 'filled' : 'outlined'}
                  />
                );
              })}
            </Box>

            {hasExtraModels && (
              <Autocomplete
                size="small"
                disabled={disabled}
                options={allModels}
                value={selectedModelObj || null}
                getOptionLabel={function(option) {
                  if (!option) { return ''; }
                  return option.label && option.label !== option.id
                    ? option.label + ' (' + option.id + ')'
                    : option.id;
                }}
                isOptionEqualToValue={function(opt, val) { return opt && val && opt.id === val.id; }}
                onChange={function(event, next) {
                  if (next && next.id) { userSelectedModelRef.current = true; patch({ model: next.id }); }
                }}
                renderInput={function(params) {
                  return (
                    <TextField
                      {...params}
                      placeholder={'Search all ' + allModels.length + ' ' + activeCloudMeta.label + ' models…'}
                      size="small"
                    />
                  );
                }}
                sx={{ mt: 1.25 }}
              />
            )}
          </Box>

          {/* API key status / autofill-safe input */}
          <Box>
            <Typography variant="caption" sx={{ display: 'block', mb: 0.75, fontWeight: 600, color: 'text.secondary', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              API Key
            </Typography>

            {activeSavedEntry.saved && selection.useSavedKey ? (
              <Box
                id="llmSavedKeyBar"
                sx={function(theme) {
                  return {
                    display: 'flex',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 1,
                    px: 1.5,
                    py: 1,
                    borderRadius: 1.5,
                    border: '1px solid',
                    borderColor: activeCatalog.keyRejected ? 'error.main' : alpha(theme.palette.success.main, 0.4),
                    bgcolor: activeCatalog.keyRejected
                      ? alpha(theme.palette.error.main, 0.08)
                      : alpha(theme.palette.success.main, 0.07)
                  };
                }}
              >
                {activeCatalog.keyRejected
                  ? <WarningAmberIcon sx={{ fontSize: 17, color: 'error.main' }} />
                  : <CheckCircleIcon sx={{ fontSize: 17, color: 'success.main' }} />}
                <Typography variant="body2" sx={{ color: 'text.primary', flex: 1, minWidth: 160 }}>
                  {activeCatalog.keyRejected
                    ? 'Saved ' + activeCloudMeta.label + ' key was rejected'
                    : 'Using saved ' + activeCloudMeta.label + ' key '}
                  {!activeCatalog.keyRejected && activeSavedEntry.maskedValue && (
                    <Box component="span" sx={{ fontFamily: 'monospace', fontSize: 12, color: 'text.secondary', ml: 0.5 }}>
                      ({activeSavedEntry.maskedValue})
                    </Box>
                  )}
                </Typography>
                <Link
                  component="button"
                  type="button"
                  variant="caption"
                  underline="hover"
                  onClick={function() { navigate('/my-profile#section-api-keys'); }}
                  sx={{ color: 'text.secondary' }}
                >
                  My Profile
                </Link>
                <Button
                  size="small"
                  variant="text"
                  disabled={disabled}
                  onClick={function() { patch({ useSavedKey: false, apiKey: '' }); }}
                  sx={{ textTransform: 'none', minWidth: 0, px: 1, fontSize: 12 }}
                >
                  Use another
                </Button>
              </Box>
            ) : (
              <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
                <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
                  <MaskedKeyField
                    label={activeCloudMeta.label + ' API key'}
                    value={selection.apiKey}
                    disabled={disabled}
                    placeholder={activeCloudMeta.placeholder}
                    onChange={function(val) { patch({ apiKey: val, useSavedKey: false }); }}
                  />
                  {selection.apiKey && (
                    <Tooltip title="Fetch live models with this key">
                      <span>
                        <Button
                          size="small"
                          variant="outlined"
                          disabled={disabled || activeCatalog.loading}
                          onClick={function() {
                            fetchProviderModels(selection.apiProvider, {
                              forceRefresh: true,
                              apiKey: selection.apiKey
                            });
                          }}
                          sx={{ flexShrink: 0, height: 40, textTransform: 'none', whiteSpace: 'nowrap' }}
                        >
                          Load models
                        </Button>
                      </span>
                    </Tooltip>
                  )}
                </Box>
                <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1 }}>
                  <FormControlLabel
                    control={
                      <Checkbox
                        size="small"
                        disabled={disabled}
                        checked={Boolean(selection.saveKeyToProfile)}
                        onChange={function(e) { patch({ saveKeyToProfile: e.target.checked }); }}
                      />
                    }
                    label={
                      <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                        Save key to my profile (stays server-side)
                      </Typography>
                    }
                    sx={{ m: 0 }}
                  />
                  {activeSavedEntry.saved && (
                    <Button
                      size="small"
                      variant="text"
                      startIcon={<KeyIcon sx={{ fontSize: 14 }} />}
                      onClick={function() { patch({ useSavedKey: true, apiKey: '' }); }}
                      sx={{ textTransform: 'none', fontSize: 12, minWidth: 0 }}
                    >
                      Use saved key
                    </Button>
                  )}
                </Box>
                {activeCatalog.keyRejected && (
                  <Typography variant="caption" sx={{ color: 'error.main' }}>
                    {activeCloudMeta.label} rejected this key. Check what was pasted.
                  </Typography>
                )}
              </Box>
            )}
          </Box>

          {/* Collapsed Advanced disclosure */}
          <Box>
            <Button
              size="small"
              variant="text"
              color="inherit"
              onClick={function() { setAdvancedOpen(!advancedOpen); }}
              startIcon={advancedOpen ? <ExpandMoreIcon sx={{ fontSize: 16 }} /> : <ChevronRightIcon sx={{ fontSize: 16 }} />}
              sx={{ textTransform: 'none', color: 'text.secondary', fontSize: 12, px: 0.5, minWidth: 0 }}
            >
              Custom endpoint (optional)
            </Button>
            <Collapse in={advancedOpen}>
              <TextField
                fullWidth
                size="small"
                disabled={disabled}
                label="Custom Endpoint URL"
                value={selection.endpoint}
                onChange={function(e) { patch({ endpoint: e.target.value }); }}
                placeholder={activeCloudMeta.defaultEndpoint}
                helperText="Leave blank to use the official provider API."
                sx={{ mt: 1 }}
              />
            </Collapse>
          </Box>
        </Box>
      )}

      {/* 2B. Browser (WebLLM) panel */}
      {selection.mode === 'webllm' && (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 1,
              px: 1.5,
              py: 0.9,
              borderRadius: 1.5,
              bgcolor: 'action.hover'
            }}
          >
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>
              {cachedWebLlm.length > 0
                ? cachedWebLlm.length + ' model' + (cachedWebLlm.length === 1 ? '' : 's') + ' cached in this browser — instant load.'
                : 'No models cached yet. First run downloads weights (650 MB – 4.1 GB, requires WebGPU).'}
            </Typography>
            <Tooltip title="Refresh browser cache status">
              <span>
                <IconButton size="small" disabled={checkingWebLlmCache} onClick={refreshWebLlmCache}>
                  {checkingWebLlmCache ? <CircularProgress size={14} color="inherit" /> : <RefreshIcon sx={{ fontSize: 16 }} />}
                </IconButton>
              </span>
            </Tooltip>
          </Box>

          <Box>
            <Typography variant="caption" sx={{ display: 'block', mb: 1, fontWeight: 600, color: 'text.secondary', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Model
            </Typography>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75 }}>
              {allModels.map(function(model) {
                const isSelected = selection.model === model.id;
                const isCached = isWebLlmModelCached(model.id, cachedWebLlm);
                return (
                  <Tooltip
                    key={model.id}
                    title={
                      [
                        model.size ? 'Size: ' + model.size : '',
                        isCached ? 'Cached locally' : 'Downloads on first use',
                        model.note || ''
                      ].filter(Boolean).join(' · ')
                    }
                  >
                    <Chip
                      size="small"
                      disabled={disabled}
                      clickable
                      onClick={function() { patch({ model: model.id }); }}
                      color={isSelected ? 'primary' : 'default'}
                      variant={isSelected ? 'filled' : 'outlined'}
                      icon={
                        isCached
                          ? <CheckCircleIcon sx={{ fontSize: 15 }} />
                          : model.recommended
                            ? <StarOutlineIcon sx={{ fontSize: 15 }} />
                            : undefined
                      }
                      label={model.label + (model.size ? ' · ' + model.size : '')}
                    />
                  </Tooltip>
                );
              })}
            </Box>
          </Box>
        </Box>
      )}

      {/* 2C. Ollama (Local Server) panel */}
      {selection.mode === 'local-ollama' && (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
          <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
            <TextField
              fullWidth
              size="small"
              disabled={disabled}
              label="Ollama Server URL"
              value={selection.endpoint || 'http://localhost:11434'}
              onChange={function(e) { patch({ endpoint: e.target.value }); }}
              placeholder="http://localhost:11434"
            />
            <Button
              size="small"
              variant="outlined"
              disabled={disabled || activeCatalog.loading}
              startIcon={activeCatalog.loading ? <CircularProgress size={14} color="inherit" /> : <RefreshIcon sx={{ fontSize: 16 }} />}
              onClick={function() {
                fetchProviderModels('ollama', {
                  forceRefresh: true,
                  endpoint: selection.endpoint || 'http://localhost:11434'
                });
              }}
              sx={{ flexShrink: 0, height: 40, textTransform: 'none', whiteSpace: 'nowrap' }}
            >
              Detect models
            </Button>
          </Box>

          <Box>
            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 1 }}>
              <Typography variant="caption" sx={{ fontWeight: 600, color: 'text.secondary', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                {activeCatalog.source === 'live' ? 'Installed Models' : 'Suggested Models'}
              </Typography>
              <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                {catalogBadge}
              </Typography>
            </Box>

            {allModels.length > 0 ? (
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75 }}>
                {allModels.map(function(model) {
                  const isSelected = selection.model === model.id;
                  return (
                    <Chip
                      key={model.id}
                      size="small"
                      disabled={disabled}
                      clickable
                      onClick={function() { patch({ model: model.id }); }}
                      color={isSelected ? 'primary' : 'default'}
                      variant={isSelected ? 'filled' : 'outlined'}
                      label={model.label + (model.size ? ' · ' + model.size : '')}
                    />
                  );
                })}
              </Box>
            ) : null}

            {activeCatalog.note && (
              <Typography variant="caption" sx={{ display: 'block', mt: 0.75, color: 'text.secondary' }}>
                {activeCatalog.note}
              </Typography>
            )}
          </Box>
        </Box>
      )}

      {/* 3. Single mode-specific privacy bar */}
      <Box
        sx={function(theme) {
          const isLocal = selection.mode !== 'byollmk';
          const accent = isLocal ? theme.palette.success.main : theme.palette.warning.main;
          return {
            display: 'flex',
            alignItems: 'center',
            gap: 1,
            px: 1.5,
            py: 0.9,
            borderRadius: 1.5,
            bgcolor: alpha(accent, theme.palette.mode === 'dark' ? 0.14 : 0.08),
            border: '1px solid',
            borderColor: alpha(accent, 0.3)
          };
        }}
      >
        {selection.mode !== 'byollmk'
          ? <SecurityIcon sx={{ fontSize: 16, color: 'success.main', flexShrink: 0 }} />
          : <WarningAmberIcon sx={{ fontSize: 16, color: 'warning.main', flexShrink: 0 }} />}
        <Typography variant="caption" sx={{ color: 'text.primary', lineHeight: 1.4 }}>
          {selection.mode === 'webllm' && 'Local only — runs inside your browser with WebGPU. No patient data leaves this device.'}
          {selection.mode === 'local-ollama' && ('Local server — sends prompt to ' + (destinationHost || 'localhost:11434') + '. No data leaves your network.')}
          {selection.mode === 'byollmk' && (
            'Personal API key — sends summary data to ' + (destinationHost || activeCloudMeta.defaultOrigin) + ' under that provider\'s API terms (outside HIPAA).'
          )}
        </Typography>
      </Box>
    </Box>
  );
}
