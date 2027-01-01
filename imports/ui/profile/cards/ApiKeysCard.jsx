// imports/ui/profile/cards/ApiKeysCard.jsx
//
// Saved API keys — LLM providers (Anthropic, OpenAI, Google, xAI) plus
// arbitrary third-party services as custom name/value line items. Backed by
// the userApiKeys.* methods (imports/api/userApiKeys/methods.js); values are
// stored on the user document, never published — the list here is masked and
// full values come back only through userApiKeys.reveal.
//
// Empty state renders as a dashed AddRow ("Add API keys") that expands in
// place; once keys exist it graduates to a full pf-card with per-key rows.
//
// The card has two views. The compact one lists only the keys that are saved
// (or one add row when there are none). "Show all" lists every named service
// in KNOWN_PROVIDERS, saved or not, with an empty box for each missing key and
// one Add button below that saves every box that has been filled in.
// Adding a service to KNOWN_PROVIDERS adds a row to the full view.
//
// With no keys saved, the card always opens to the full view; the view choice
// is remembered (localStorage) only once keys exist.
//
// "Check keys" (and the check button on each row) asks the key's service
// whether it still accepts the key: userApiKeys.check, one free read-only
// request per key, only when pressed. The answer replaces the row's key icon
// (a tick, a cross, and so on, named in its tooltip); it is not stored and is
// gone when the page is left.

import React, { useState, useEffect } from 'react';
import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';

import { CHECK_STATE_LABELS, isCheckableProvider } from '/imports/lib/apiKeyChecks.js';

import {
  Box, Typography, TextField, Button, IconButton, Tooltip, MenuItem, Collapse, CircularProgress
} from '@mui/material';

import VpnKeyIcon from '@mui/icons-material/VpnKey';
import AddIcon from '@mui/icons-material/Add';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import VisibilityIcon from '@mui/icons-material/Visibility';
import VisibilityOffIcon from '@mui/icons-material/VisibilityOff';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import NetworkCheckIcon from '@mui/icons-material/NetworkCheck';
import CancelIcon from '@mui/icons-material/Cancel';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import HelpOutlineIcon from '@mui/icons-material/HelpOutline';
import CloudOffIcon from '@mui/icons-material/CloudOff';
import RemoveCircleOutlineIcon from '@mui/icons-material/RemoveCircleOutline';

import { ProfileCardHeader, AddRow, Kicker, ConfirmDialog } from '../ProfilePrimitives.jsx';
import { copyWithToast } from '../ProfileBarcode.jsx';
import { notify } from '/imports/lib/notify.js';

export const KNOWN_PROVIDERS = [
  { id: 'anthropic', label: 'Anthropic (Claude)', placeholder: 'sk-ant-...' },
  { id: 'openai', label: 'OpenAI (ChatGPT)', placeholder: 'sk-...' },
  { id: 'google', label: 'Google (Gemini)', placeholder: 'AIza...' },
  { id: 'xai', label: 'xAI (Grok)', placeholder: 'xai-...' },
  { id: 'googleMaps', label: 'Google Maps Platform', placeholder: 'AIza...' },
  { id: 'umls', label: 'NLM UMLS / VSAC', placeholder: 'UMLS API key' },
  { id: 'custom', label: 'Other service…', placeholder: '' }
];

// Every named service; "Other service…" is free-form and has no fixed row.
const NAMED_PROVIDERS = KNOWN_PROVIDERS.filter(function(p) { return p.id !== 'custom'; });

const SHOW_ALL_STORAGE_KEY = 'apiKeysCard.showAll';

function readShowAll() {
  try {
    return window.localStorage.getItem(SHOW_ALL_STORAGE_KEY) === 'true';
  } catch (error) {
    return false;
  }
}

function writeShowAll(showAll) {
  try {
    window.localStorage.setItem(SHOW_ALL_STORAGE_KEY, showAll ? 'true' : 'false');
  } catch (error) {
    // Storage is unavailable (private window); the view just won't be remembered.
  }
}

function providerDisplay(providerId) {
  const known = KNOWN_PROVIDERS.find(function(p) { return p.id === providerId; });
  return known ? known.label : providerId;
}

// ── The key box ──────────────────────────────────────────────────────────
// A plain text field masked with CSS, not type="password": browsers and
// password managers fill password fields with saved logins, which put the
// wrong value in this box.
function KeyValueField({ value, onChange, onBlur, onKeyDown, disabled = false, placeholder, label = 'API key', sx }) {
  const [showValue, setShowValue] = useState(false);

  return (
    <TextField
      size="small"
      type="text"
      name="service-api-key"
      autoComplete="off"
      label={label}
      value={value}
      disabled={disabled}
      onChange={function(e) { onChange(e.target.value.trim()); }}
      onBlur={onBlur}
      onKeyDown={onKeyDown}
      placeholder={placeholder}
      sx={sx}
      inputProps={{
        autoCorrect: 'off',
        autoCapitalize: 'off',
        spellCheck: false,
        'data-1p-ignore': 'true',
        'data-lpignore': 'true',
        'data-bwignore': 'true',
        'data-form-type': 'other',
        style: (showValue || !value) ? undefined : { WebkitTextSecurity: 'disc' }
      }}
      InputProps={{
        endAdornment: (
          <IconButton
            size="small"
            onMouseDown={function(e) { e.preventDefault(); }}
            onClick={function() { setShowValue(!showValue); }}
            edge="end"
          >
            {showValue ? <VisibilityOffIcon sx={{ fontSize: 16 }} /> : <VisibilityIcon sx={{ fontSize: 16 }} />}
          </IconButton>
        )
      }}
    />
  );
}

// ── Add-key form ─────────────────────────────────────────────────────────
// Shared by the empty state, the populated card, and the WelcomeDialog
// onboarding step — uses only theme tokens (no --pf-* vars) so it renders
// correctly outside the .profile-page scope.
export function AddKeyForm({ existingKeys = [], onSaved }) {
  const [provider, setProvider] = useState('anthropic');
  const [label, setLabel] = useState('');
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);

  const isCustom = provider === 'custom';
  const placeholder = get(KNOWN_PROVIDERS.find(function(p) { return p.id === provider; }), 'placeholder', '');
  const replacesExisting = !isCustom && existingKeys.some(function(k) { return k.provider === provider; });
  const canSave = value.trim().length > 0 && (!isCustom || label.trim().length > 0);

  async function handleSave() {
    setSaving(true);
    try {
      await Meteor.rpc('userApiKeys.save', {
        provider: provider,
        label: isCustom ? label.trim() : undefined,
        value: value.trim()
      });
      notify({ title: 'API key saved', severity: 'success' });
      setValue('');
      setLabel('');
      if (onSaved) { onSaved(); }
    } catch (error) {
      notify({ title: 'Save failed', message: error.reason || error.message, severity: 'error' });
    } finally {
      setSaving(false);
    }
  }

  // One row, uniform 40px controls: Service · [Name] · API key · Add
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, p: '4px 14px 12px' }}>
      <Box sx={{ display: 'flex', gap: 1.5, alignItems: 'center', flexWrap: { xs: 'wrap', md: 'nowrap' } }}>
        <TextField
          select
          size="small"
          label="Service"
          value={provider}
          onChange={function(e) { setProvider(e.target.value); }}
          sx={{ minWidth: 200, flexShrink: 0 }}
        >
          {KNOWN_PROVIDERS.map(function(p) {
            return <MenuItem key={p.id} value={p.id}>{p.label}</MenuItem>;
          })}
        </TextField>
        {isCustom && (
          <TextField
            size="small"
            label="Name"
            value={label}
            onChange={function(e) { setLabel(e.target.value); }}
            placeholder="e.g. UMLS / VSAC"
            sx={{ minWidth: 160, flexShrink: 0 }}
          />
        )}
        <KeyValueField
          value={value}
          onChange={setValue}
          placeholder={placeholder}
          sx={{ flex: 1, minWidth: 220 }}
        />
        <Button
          variant="outlined"
          startIcon={<AddIcon />}
          disabled={!canSave || saving}
          onClick={handleSave}
          sx={{ flexShrink: 0, height: 40, px: 2.5 }}
        >
          {saving ? 'Saving…' : replacesExisting ? 'Replace' : 'Add'}
        </Button>
      </Box>
      {replacesExisting && (
        <Typography variant="caption" color="text.secondary">
          You already have a {providerDisplay(provider)} key — saving replaces it.
        </Typography>
      )}
    </Box>
  );
}

// ── One empty row for a named service (full view) ────────────────────────
// Controlled: the card holds the typed values and saves them all from the
// single SlotAddRow below the rows.
// Left edge of the key box on md+: row padding + icon + gap + label + gap.
const SLOT_LABEL_WIDTH = 190;
const SLOT_FIELD_OFFSET = 14 + 14 + 12 + SLOT_LABEL_WIDTH + 12;

function ProviderSlotRow({ provider, value, onChange, onBlur, onKeyDown, disabled = false }) {
  return (
    <Box
      data-testid={'apiKeySlot-' + provider.id}
      sx={{ display: 'flex', alignItems: 'center', gap: 1.5, p: '6px 14px', flexWrap: { xs: 'wrap', md: 'nowrap' } }}
    >
      <VpnKeyIcon sx={{ fontSize: 14, color: 'text.disabled' }} />
      <Typography noWrap variant="body2" sx={{ fontSize: 13, color: 'text.secondary', width: { xs: '100%', md: SLOT_LABEL_WIDTH }, flexShrink: 0 }}>
        {provider.label}
      </Typography>
      <KeyValueField
        value={value}
        onChange={onChange}
        onBlur={onBlur}
        onKeyDown={onKeyDown}
        disabled={disabled}
        placeholder={provider.placeholder}
        sx={{ flex: 1, minWidth: 220 }}
      />
    </Box>
  );
}

// ── The one Add button under the slot rows, aligned with the key boxes ───
function SlotAddRow({ filledCount, saving, onSave }) {
  return (
    <Box sx={{ p: '6px 14px 10px', pl: { xs: '14px', md: SLOT_FIELD_OFFSET + 'px' } }}>
      <Button
        variant="outlined"
        startIcon={<AddIcon />}
        data-testid="apiKeySlotsAdd"
        disabled={filledCount === 0 || saving}
        onClick={onSave}
        sx={{ height: 40, px: 2.5, minWidth: 140 }}
      >
        {saving ? 'Saving…' : filledCount > 1 ? 'Add ' + filledCount + ' keys' : 'Add'}
      </Button>
    </Box>
  );
}

// ── Multi-provider slot form ─────────────────────────────────────────────
// Standalone version of the full-view slot list (pure MUI theme tokens, no
// --pf-* vars) for surfaces outside .profile-page such as /onramping. Lists
// every provider in `providers` with either a saved indicator or an input box.
// When `showAddButton` is false, each filled slot saves automatically on blur
// or Enter instead of showing a bottom Add button.
export function ProviderSlotsForm({ providers = NAMED_PROVIDERS, existingKeys = [], onSaved, showAddButton = true }) {
  const [slotValues, setSlotValues] = useState({});
  const [saving, setSaving] = useState(false);
  const [savingSlotId, setSavingSlotId] = useState(null);

  const missingProviders = providers.filter(function(p) {
    return !existingKeys.some(function(k) { return k.provider === p.id; });
  });
  const filledCount = missingProviders.filter(function(p) {
    return get(slotValues, p.id, '').trim().length > 0;
  }).length;

  async function handleSaveSingleSlot(provider) {
    const val = get(slotValues, provider.id, '').trim();
    if (!val || savingSlotId === provider.id) { return; }
    setSavingSlotId(provider.id);
    try {
      await Meteor.rpc('userApiKeys.save', { provider: provider.id, value: val });
      setSlotValues(function(current) {
        const next = Object.assign({}, current);
        delete next[provider.id];
        return next;
      });
      notify({ title: provider.label + ' key saved', severity: 'success' });
      if (onSaved) { onSaved(); }
    } catch (error) {
      notify({ title: 'Save failed', message: provider.label + ': ' + (error.reason || error.message), severity: 'error' });
    } finally {
      setSavingSlotId(null);
    }
  }

  async function handleSaveSlots() {
    const filled = missingProviders.filter(function(p) {
      return get(slotValues, p.id, '').trim().length > 0;
    });
    if (filled.length === 0) { return; }
    setSaving(true);
    const remaining = Object.assign({}, slotValues);
    const failures = [];
    for (const p of filled) {
      try {
        await Meteor.rpc('userApiKeys.save', { provider: p.id, value: slotValues[p.id].trim() });
        delete remaining[p.id];
      } catch (error) {
        failures.push(p.label + ': ' + (error.reason || error.message));
      }
    }
    setSlotValues(remaining);
    setSaving(false);
    const savedCount = filled.length - failures.length;
    if (savedCount > 0) {
      notify({ title: savedCount > 1 ? savedCount + ' API keys saved' : 'API key saved', severity: 'success' });
      if (onSaved) { onSaved(); }
    }
    if (failures.length > 0) {
      notify({ title: 'Save failed', message: failures.join('; '), severity: 'error' });
    }
  }

  return (
    <Box sx={{ py: 0.5 }}>
      {providers.map(function(p) {
        const saved = existingKeys.find(function(k) { return k.provider === p.id; });
        if (saved) {
          return (
            <Box
              key={p.id}
              data-testid={'apiKeySlot-' + p.id}
              data-saved="true"
              sx={{ display: 'flex', alignItems: 'center', gap: 1.5, p: '8px 14px', flexWrap: { xs: 'wrap', md: 'nowrap' } }}
            >
              <CheckCircleIcon color="success" sx={{ fontSize: 16 }} />
              <Typography noWrap variant="body2" sx={{ fontSize: 13, color: 'text.primary', width: { xs: '100%', md: SLOT_LABEL_WIDTH }, flexShrink: 0 }}>
                {p.label}
              </Typography>
              <Typography noWrap variant="body2" sx={{ fontSize: 12, fontFamily: 'monospace', color: 'text.secondary', flex: 1, minWidth: 0 }}>
                {saved.maskedValue}
              </Typography>
              <Typography variant="caption" color="success.main" sx={{ flexShrink: 0 }}>
                Saved
              </Typography>
            </Box>
          );
        }
        return (
          <ProviderSlotRow
            key={p.id}
            provider={p}
            value={get(slotValues, p.id, '')}
            disabled={saving || savingSlotId === p.id}
            onChange={function(value) {
              setSlotValues(function(current) { return Object.assign({}, current, { [p.id]: value }); });
            }}
            onBlur={showAddButton ? undefined : function() { handleSaveSingleSlot(p); }}
            onKeyDown={showAddButton ? undefined : function(e) {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleSaveSingleSlot(p);
              }
            }}
          />
        );
      })}
      {showAddButton && missingProviders.length > 0 && (
        <SlotAddRow filledCount={filledCount} saving={saving} onSave={handleSaveSlots} />
      )}
    </Box>
  );
}

// ── The result of checking a key with its service ────────────────────────
// Theme tokens only, so the icon reads in light and dark.
const CHECK_STATE_COLORS = {
  active: 'success.main',
  rejected: 'error.main',
  limited: 'warning.main',
  inconclusive: 'text.secondary',
  unreachable: 'text.secondary',
  unsupported: 'text.secondary'
};

// Each state's icon. Before a key is checked the row shows the plain key icon.
const CHECK_STATE_ICONS = {
  active: CheckCircleIcon,
  rejected: CancelIcon,
  limited: WarningAmberIcon,
  inconclusive: HelpOutlineIcon,
  unreachable: CloudOffIcon,
  unsupported: RemoveCircleOutlineIcon
};

// The row's leading icon: a key until the key has been checked, then the
// result. The label is in the tooltip and on the element for screen readers.
function KeyStatusIcon({ keyId, state }) {
  if (!state) {
    return <VpnKeyIcon sx={{ fontSize: 14, color: 'var(--pf-ink-faint)' }} />;
  }
  const StateIcon = CHECK_STATE_ICONS[state] || HelpOutlineIcon;
  const label = CHECK_STATE_LABELS[state] || state;
  return (
    <Tooltip title={label}>
      <StateIcon
        id={'apiKeyStatus-' + keyId}
        data-testid="apiKeyStatus"
        data-state={state}
        role="img"
        aria-label={label}
        sx={{ fontSize: 15, color: CHECK_STATE_COLORS[state] || 'text.secondary' }}
      />
    </Tooltip>
  );
}

// ── One saved-key row ────────────────────────────────────────────────────
function KeyRow({ entry, onDelete, onChanged, checkState, checking, onCheck }) {
  const [revealedValue, setRevealedValue] = useState(null);

  async function fetchValue() {
    const result = await Meteor.rpc('userApiKeys.reveal', { keyId: entry.keyId });
    return get(result, 'value', '');
  }

  async function handleToggleReveal() {
    if (revealedValue !== null) { setRevealedValue(null); return; }
    try {
      setRevealedValue(await fetchValue());
    } catch (error) {
      notify({ title: 'Reveal failed', message: error.reason || error.message, severity: 'error' });
    }
  }

  async function handleCopy() {
    try {
      copyWithToast(revealedValue !== null ? revealedValue : await fetchValue());
    } catch (error) {
      notify({ title: 'Copy failed', message: error.reason || error.message, severity: 'error' });
    }
  }

  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, p: '6px 14px' }}>
      <KeyStatusIcon keyId={entry.keyId} state={checkState} />
      <Box sx={{ minWidth: 0, flex: 1 }}>
        <Typography noWrap variant="body2" sx={{ fontSize: 13, color: 'var(--pf-ink)' }}>
          {entry.label}
        </Typography>
        <Typography noWrap component="div" className="pf-mono" sx={{ fontSize: 11, color: 'var(--pf-ink-dim)' }}>
          {revealedValue !== null ? revealedValue : entry.maskedValue}
        </Typography>
      </Box>
      <Kicker>{entry.provider === 'custom' ? 'custom' : entry.provider}</Kicker>
      <Tooltip title={isCheckableProvider(entry.provider) ? 'Check this key with its service' : "This key can't be checked from here"}>
        <span>
          <IconButton
            id={'apiKeyCheck-' + entry.keyId}
            size="small"
            disabled={checking}
            onClick={function() { onCheck(entry); }}
          >
            {checking ? <CircularProgress size={13} color="inherit" /> : <NetworkCheckIcon sx={{ fontSize: 15 }} />}
          </IconButton>
        </span>
      </Tooltip>
      <Tooltip title={revealedValue !== null ? 'Hide' : 'Reveal'}>
        <IconButton size="small" onClick={handleToggleReveal}>
          {revealedValue !== null ? <VisibilityOffIcon sx={{ fontSize: 15 }} /> : <VisibilityIcon sx={{ fontSize: 15 }} />}
        </IconButton>
      </Tooltip>
      <Tooltip title="Copy">
        <IconButton size="small" onClick={handleCopy}>
          <ContentCopyIcon sx={{ fontSize: 14 }} />
        </IconButton>
      </Tooltip>
      <Tooltip title="Remove">
        <IconButton size="small" onClick={function() { onDelete(entry); }}>
          <DeleteOutlineIcon sx={{ fontSize: 15 }} />
        </IconButton>
      </Tooltip>
    </Box>
  );
}

// ── The card ─────────────────────────────────────────────────────────────
export default function ApiKeysCard({ onKeysChange }) {
  const [keys, setKeys] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [savedShowAll, setSavedShowAll] = useState(readShowAll);
  // With no keys saved the card opens straight to the full view (not remembered).
  const [emptyShowAll, setEmptyShowAll] = useState(true);
  const [slotValues, setSlotValues] = useState({});
  const [savingSlots, setSavingSlots] = useState(false);

  // Results of "check this key", by keyId: { state, updatedAt }. updatedAt is
  // the saved key's own timestamp when it was checked, so a key that has been
  // replaced since no longer shows the old key's result.
  const [checkResults, setCheckResults] = useState({});
  const [checkingIds, setCheckingIds] = useState({});
  const [checkingAll, setCheckingAll] = useState(false);

  const showAll = keys.length === 0 ? emptyShowAll : savedShowAll;

  function handleToggleShowAll() {
    if (keys.length === 0) {
      setEmptyShowAll(!emptyShowAll);
    } else {
      writeShowAll(!savedShowAll);
      setSavedShowAll(!savedShowAll);
    }
  }

  async function loadKeys() {
    try {
      const result = await Meteor.rpc('userApiKeys.list', {});
      const list = result || [];
      setKeys(list);
      if (onKeysChange) { onKeysChange(list); }
    } catch (error) {
      console.warn('[ApiKeysCard] Failed to load keys:', error.reason || error.message);
    } finally {
      setLoaded(true);
    }
  }

  useEffect(function() { loadKeys(); }, []);

  function sameMoment(a, b) {
    return String(a ? new Date(a).getTime() : '') === String(b ? new Date(b).getTime() : '');
  }

  function checkStateFor(entry) {
    const result = checkResults[entry.keyId];
    return result && sameMoment(result.updatedAt, entry.updatedAt) ? result.state : null;
  }

  // Ask the key's service whether it still accepts the key. Returns true when
  // an answer came back (whatever it was).
  async function checkKey(entry, options) {
    setCheckingIds(function(current) { return Object.assign({}, current, { [entry.keyId]: true }); });
    try {
      const result = await Meteor.rpc('userApiKeys.check', { keyId: entry.keyId });
      setCheckResults(function(current) {
        return Object.assign({}, current, { [entry.keyId]: { state: get(result, 'state', 'unreachable'), updatedAt: entry.updatedAt } });
      });
      return true;
    } catch (error) {
      // Includes "checked a moment ago": say why, and leave any earlier result showing.
      if (!get(options, 'quiet')) {
        notify({ title: 'Could not check ' + entry.label, message: error.reason || error.message, severity: 'warning' });
      } else {
        console.warn('[ApiKeysCard] check failed for', entry.provider, '-', error.reason || error.message);
      }
      return false;
    } finally {
      setCheckingIds(function(current) {
        const next = Object.assign({}, current);
        delete next[entry.keyId];
        return next;
      });
    }
  }

  // One key after another, so five keys are never five simultaneous requests.
  async function handleCheckAll() {
    setCheckingAll(true);
    let failed = 0;
    for (const entry of keys) {
      const answered = await checkKey(entry, { quiet: true });
      if (!answered) { failed += 1; }
    }
    setCheckingAll(false);
    if (failed > 0) {
      notify({
        title: failed === 1 ? 'One key could not be checked' : failed + ' keys could not be checked',
        message: 'A key checked in the last few seconds has to wait before it can be checked again.',
        severity: 'warning'
      });
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) { return; }
    try {
      await Meteor.rpc('userApiKeys.remove', { keyId: deleteTarget.keyId });
      notify({ title: 'API key removed', severity: 'success' });
      loadKeys();
    } catch (error) {
      notify({ title: 'Remove failed', message: error.reason || error.message, severity: 'error' });
    }
  }

  // Save every slot box that has a value, one call per service. Boxes that
  // saved are cleared; any that failed keep their text so it can be retried.
  async function handleSaveSlots() {
    const filled = NAMED_PROVIDERS.filter(function(p) { return get(slotValues, p.id, '').trim().length > 0; });
    if (filled.length === 0) { return; }
    setSavingSlots(true);
    const remaining = Object.assign({}, slotValues);
    const failures = [];
    for (const p of filled) {
      try {
        await Meteor.rpc('userApiKeys.save', { provider: p.id, value: slotValues[p.id].trim() });
        delete remaining[p.id];
      } catch (error) {
        failures.push(p.label + ': ' + (error.reason || error.message));
      }
    }
    setSlotValues(remaining);
    setSavingSlots(false);
    const savedCount = filled.length - failures.length;
    if (savedCount > 0) {
      notify({ title: savedCount > 1 ? savedCount + ' API keys saved' : 'API key saved', severity: 'success' });
      loadKeys();
    }
    if (failures.length > 0) {
      notify({ title: 'Save failed', message: failures.join('; '), severity: 'error' });
    }
  }

  function renderSlotRow(p) {
    return (
      <ProviderSlotRow
        key={p.id}
        provider={p}
        value={get(slotValues, p.id, '')}
        onChange={function(value) {
          setSlotValues(function(current) { return Object.assign({}, current, { [p.id]: value }); });
        }}
      />
    );
  }

  if (!loaded) { return null; }

  // Named services with no saved key yet. When there are none, the two views
  // are the same and the toggle is hidden.
  const missingProviders = NAMED_PROVIDERS.filter(function(p) {
    return !keys.some(function(k) { return k.provider === p.id; });
  });
  const viewToggle = missingProviders.length > 0 ? (
    <Button
      size="small"
      data-testid="apiKeysViewToggle"
      onClick={handleToggleShowAll}
      sx={{ fontSize: 11, whiteSpace: 'nowrap', textTransform: 'none', minWidth: 0 }}
    >
      {showAll
        ? 'Show compact view'
        : 'Show all ' + NAMED_PROVIDERS.length + ' services'}
    </Button>
  ) : null;

  const filledSlotCount = missingProviders.filter(function(p) {
    return get(slotValues, p.id, '').trim().length > 0;
  }).length;
  const slotAddRow = <SlotAddRow filledCount={filledSlotCount} saving={savingSlots} onSave={handleSaveSlots} />;

  // Empty state: dashed add-row that expands into the add form in place
  if (keys.length === 0) {
    return (
      <AddRow id="apiKeysAddRow" icon={<VpnKeyIcon />} label="API keys — none yet" rightText="+ Add API keys">
        <Box className="pf-card">
          <ProfileCardHeader icon={<VpnKeyIcon />} title="Add API keys" kicker="stored on your profile" action={viewToggle} />
          <Typography variant="caption" sx={{ display: 'block', p: '4px 14px 0', color: 'var(--pf-ink-dim)' }}>
            Keys for LLM providers (used by the PDF scanner and AI features) or any third-party
            service. Stored server-side on your account and never published to the browser.
          </Typography>
          {showAll ? (
            <Box sx={{ py: 0.5 }}>
              {NAMED_PROVIDERS.map(renderSlotRow)}
              {slotAddRow}
            </Box>
          ) : (
            <AddKeyForm existingKeys={keys} onSaved={loadKeys} />
          )}
        </Box>
      </AddRow>
    );
  }

  // Full view: every named service in its fixed order (saved or empty),
  // then any free-form keys. Short view: the saved keys as stored.
  const customKeys = keys.filter(function(k) {
    return !NAMED_PROVIDERS.some(function(p) { return p.id === k.provider; });
  });

  function renderKeyRow(entry) {
    return (
      <KeyRow
        key={entry.keyId}
        entry={entry}
        onDelete={setDeleteTarget}
        onChanged={loadKeys}
        checkState={checkStateFor(entry)}
        checking={Boolean(checkingIds[entry.keyId])}
        onCheck={checkKey}
      />
    );
  }

  return (
    <Box className="pf-card">
      <ProfileCardHeader
        icon={<VpnKeyIcon />}
        title="API keys"
        kicker={keys.length + ' saved'}
        action={
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
            {keys.length > 0 ? (
              <Button
                id="apiKeysCheckAllButton"
                size="small"
                variant="text"
                disabled={checkingAll}
                startIcon={checkingAll ? <CircularProgress size={12} color="inherit" /> : <NetworkCheckIcon sx={{ fontSize: 14 }} />}
                onClick={handleCheckAll}
                sx={{ textTransform: 'none', fontSize: 12, color: 'var(--pf-ink-dim)', minWidth: 0 }}
              >
                {checkingAll ? 'Checking…' : 'Check keys'}
              </Button>
            ) : null}
            {viewToggle}
            <Tooltip title={addOpen ? 'Close' : 'Add a key'}>
              <IconButton size="small" onClick={function() { setAddOpen(!addOpen); }}>
                <AddIcon sx={{ fontSize: 16, transform: addOpen ? 'rotate(45deg)' : 'none', transition: 'transform 120ms' }} />
              </IconButton>
            </Tooltip>
          </Box>
        }
      />
      <Box sx={{ py: 0.5 }}>
        {showAll ? (
          <React.Fragment>
            {NAMED_PROVIDERS.map(function(p) {
              const saved = keys.find(function(k) { return k.provider === p.id; });
              return saved ? renderKeyRow(saved) : renderSlotRow(p);
            })}
            {customKeys.map(renderKeyRow)}
            {missingProviders.length > 0 && slotAddRow}
          </React.Fragment>
        ) : keys.map(renderKeyRow)}
      </Box>
      <Collapse in={addOpen} timeout={160}>
        <AddKeyForm existingKeys={keys} onSaved={function() { setAddOpen(false); loadKeys(); }} />
      </Collapse>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Remove API key"
        message={deleteTarget ? 'Remove the saved key "' + deleteTarget.label + '"? Features using it will need the key re-entered.' : ''}
        confirmLabel="Remove"
        destructive
        onConfirm={handleConfirmDelete}
        onClose={function() { setDeleteTarget(null); }}
      />
    </Box>
  );
}
