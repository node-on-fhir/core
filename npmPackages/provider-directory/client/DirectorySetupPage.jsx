// npmPackages/provider-directory/client/DirectorySetupPage.jsx
//
// Shown instead of the Provider Directory until it is ready to use. Lists the
// requirements from providerDirectory.readiness (four, or seven when the Lantern
// package is installed) with what is missing and,
// for a sysadmin, the button that fixes each one. Other signed-in users see
// the same list without buttons.
//
// Greedy-height layout (.claude/rules/ui/layout-patterns.md). Theme tokens
// only. The card is an opaque paper surface, so it stays readable over the
// ambiance background on /provider-directory.

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';

import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  CardHeader,
  CircularProgress,
  Divider,
  LinearProgress,
  List,
  ListItem,
  ListItemIcon,
  ListItemText,
  Typography
} from '@mui/material';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutline';
import BlockIcon from '@mui/icons-material/Block';

import { isDiskShort, nextSequenceStep } from '../lib/directoryReadiness.mjs';
import { NUCC_OID } from '../lib/umlsKey.mjs';
import { UmlsKeyGuard } from './UmlsKeyGuard';

const POLL_INTERVAL_MS = 2000;

const ITEM_LABELS = {
  enabled: 'National Directory import is switched on',
  recordSets: 'National record sets are downloaded and installed',
  searchIndex: 'Search index is built',
  terminology: 'Value Sets and Code Systems are loaded',
  lanternEndpoints: 'Lantern endpoint list is downloaded',
  vendorEndpoints: 'Epic and Oracle Health endpoint lists are downloaded and checked',
  endpointLinkage: 'Organizations are linked to their endpoints'
};

const ACTION_LABELS = {
  fetchAndInstall: 'Download and install',
  install: 'Install downloaded files',
  backfillSearchIndex: 'Build search index',
  loadTerminology: 'Load value sets',
  syncLanternEndpoints: 'Download endpoints',
  syncVendorEndpoints: 'Download and check',
  sweepVendorEndpoints: 'Check endpoints',
  linkEndpoints: 'Link endpoints'
};

// Shown on a button while its call is in flight. The Lantern download is one
// long call (tens of seconds), not a background job.
const BUSY_LABELS = {
  syncLanternEndpoints: 'Downloading…',
  syncVendorEndpoints: 'Downloading…'
};

function errorText(error) {
  return get(error, 'reason') || get(error, 'message') || 'Something went wrong.';
}

function formatBytes(bytes) {
  if (typeof bytes !== 'number' || !isFinite(bytes) || bytes < 0) {
    return 'unknown';
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value = value / 1024;
    unit += 1;
  }
  return (unit === 0 ? Math.round(value) : value.toFixed(1)) + ' ' + units[unit];
}

function ItemIcon(props) {
  const { item } = props;
  if (item.blocked) {
    return <BlockIcon sx={{ color: 'text.disabled' }} />;
  }
  if (item.state === 'ready') {
    return <CheckCircleIcon sx={{ color: 'success.main' }} />;
  }
  if (item.state === 'inProgress') {
    return <CircularProgress size={22} color="inherit" sx={{ color: 'text.secondary' }} />;
  }
  return <ErrorOutlineIcon sx={{ color: 'warning.main' }} />;
}

// One progress line per record set while a download or install is running.
function JobProgress(props) {
  const resources = get(props, 'progress.resources', {});
  const names = Object.keys(resources);
  if (names.length === 0) {
    return null;
  }
  return (
    <Box sx={{ mt: 1, display: 'flex', flexDirection: 'column', gap: 1 }} id="directorySetupJobProgress">
      {names.map(function(name) {
        const entry = resources[name] || {};
        const total = entry.bytesTotal || entry.compressedBytesTotal || 0;
        const done = entry.bytesDownloaded || entry.compressedBytesRead || 0;
        const percent = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : null;
        const finished = entry.phase === 'downloaded' || entry.phase === 'installed';
        return (
          <Box key={name}>
            <Typography variant="caption" color={entry.phase === 'error' ? 'error.main' : 'text.secondary'}>
              {name}: {entry.phase === 'error' ? (entry.error || 'failed') : entry.phase}
              {percent !== null && !finished ? ' (' + percent + '%)' : ''}
              {entry.lines ? ', ' + Number(entry.lines).toLocaleString() + ' rows' : ''}
            </Typography>
            <LinearProgress
              variant={finished || percent !== null ? 'determinate' : 'indeterminate'}
              value={finished ? 100 : (percent !== null ? percent : 0)}
              color={entry.phase === 'error' ? 'error' : 'primary'}
            />
          </Box>
        );
      })}
    </Box>
  );
}

export function DirectorySetupPage(props) {
  const { readiness, error, onRefresh, ready, onOpen } = props;

  const canFix = get(readiness, 'canFix') === true;
  const items = get(readiness, 'items', []);
  const progress = get(readiness, 'progress', null);
  const info = get(readiness, 'info', {});

  // 'fetching' | 'installing' | null — which half of download-then-install we are waiting on.
  const [sequence, setSequence] = useState(null);
  // The record sets the running download-then-install was started for.
  const [sequenceNames, setSequenceNames] = useState([]);
  const [busyAction, setBusyAction] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [manifest, setManifest] = useState(null);
  const [manifestError, setManifestError] = useState(null);
  const [nlmBusy, setNlmBusy] = useState(false);
  const [nlmMessage, setNlmMessage] = useState(null);
  const advancing = useRef(false);

  const anyInProgress = items.some(function(item) { return item.state === 'inProgress'; });
  const polling = Boolean(sequence) || anyInProgress;

  // Poll while a job runs.
  useEffect(function() {
    if (!polling) {
      return undefined;
    }
    const timer = setInterval(function() { onRefresh(); }, POLL_INTERVAL_MS);
    return function() { clearInterval(timer); };
  }, [polling, onRefresh]);

  const recordSetsItem = items.find(function(item) { return item.key === 'recordSets'; });
  const needsDownload = canFix && get(recordSetsItem, 'action') === 'fetchAndInstall';

  // The download size comes from the release manifest; only a sysadmin who
  // still needs the download asks for it.
  useEffect(function() {
    if (!needsDownload || manifest || manifestError) {
      return undefined;
    }
    let cancelled = false;
    Meteor.rpc('providerDirectory.directoryManifest', {}).then(function(result) {
      if (!cancelled) { setManifest(result); }
    }).catch(function(rpcError) {
      if (!cancelled) { setManifestError(errorText(rpcError)); }
    });
    return function() { cancelled = true; };
  }, [needsDownload, manifest, manifestError]);

  const manifestNames = get(manifest, 'files', []).map(function(file) { return get(file, 'resource_name'); });
  const manifestNamesKey = manifestNames.join(',');
  const neededBytes = get(manifest, 'totals.compressed_bytes', null);
  const freeBytes = get(info, 'disk.freeBytes', null);
  const totalBytes = get(info, 'disk.totalBytes', null);
  const diskShort = isDiskShort(freeBytes, neededBytes);
  const sequenceNamesKey = sequenceNames.join(',');

  // Move from "download finished" to "install", and from "install finished" to
  // done. nextSequenceStep only answers from progress that shows the requested
  // record sets at the end of the current half, so the readiness this page was
  // holding before a job started can never advance the sequence.
  useEffect(function() {
    if (!sequence || advancing.current) {
      return;
    }
    const names = sequenceNamesKey ? sequenceNamesKey.split(',') : [];
    const next = nextSequenceStep(sequence, progress, names);
    if (next.step === 'wait') {
      return;
    }
    if (next.step === 'failed') {
      setSequence(null);
      setActionError('The ' + (sequence === 'fetching' ? 'download' : 'install') + ' did not finish. ' + next.errors.join('; '));
      return;
    }
    if (next.step === 'done') {
      setSequence(null);
      onRefresh();
      return;
    }
    advancing.current = true;
    Meteor.rpc('providerDirectory.directoryInstall', { options: { resourceNames: names } }).then(function() {
      // Read the server's state after the install job has started, and only
      // then start waiting on it.
      return Promise.resolve(onRefresh()).then(function() {
        setSequence('installing');
      });
    }).catch(function(rpcError) {
      setSequence(null);
      setActionError(errorText(rpcError));
    }).finally(function() {
      advancing.current = false;
    });
  }, [sequence, progress, sequenceNamesKey, onRefresh]);

  const runAction = useCallback(async function(item) {
    const action = item.action;
    setBusyAction(action);
    setActionError(null);
    try {
      if (action === 'fetchAndInstall') {
        const names = manifestNamesKey.split(',');
        await Meteor.rpc('providerDirectory.directoryFetch', { options: { resourceNames: names } });
        // Read the server's state after the download job has started, and
        // only then start waiting on it.
        await onRefresh();
        setSequenceNames(names);
        setSequence('fetching');
      } else if (action === 'install') {
        const names = get(item, 'resourceNames', []);
        await Meteor.rpc('providerDirectory.directoryInstall', { options: { resourceNames: names } });
        await onRefresh();
        setSequenceNames(names);
        setSequence('installing');
      } else if (action === 'backfillSearchIndex') {
        await Meteor.rpc('providerDirectory.backfillSearchIndex', {});
      } else if (action === 'loadTerminology') {
        await Meteor.rpc('providerDirectory.loadTerminology', {});
      } else if (action === 'syncLanternEndpoints') {
        // Provided by the Lantern package; this step only appears when it is installed.
        await Meteor.rpc('lantern.syncAllEndpoints', {});
      } else if (action === 'syncVendorEndpoints') {
        // Both lists are small (a few seconds each). The check that follows
        // is a background job; the item shows its progress.
        await Meteor.rpc('lantern.syncEpicEndpoints', {});
        await Meteor.rpc('lantern.syncCernerEndpoints', {});
        await Meteor.rpc('lantern.sweepConformance', { vendor: 'vendors' });
      } else if (action === 'sweepVendorEndpoints') {
        await Meteor.rpc('lantern.sweepConformance', { vendor: 'vendors' });
      } else if (action === 'linkEndpoints') {
        await Meteor.rpc('providerDirectory.linkEndpoints', { dryRun: false, prune: false });
      }
    } catch (rpcError) {
      setActionError(errorText(rpcError));
    } finally {
      setBusyAction(null);
      onRefresh();
    }
  }, [manifestNamesKey, onRefresh]);

  async function handleFetchNucc() {
    setNlmBusy(true);
    setNlmMessage(null);
    try {
      const result = await Meteor.rpc('valueSets.fetchFromNlm', { oid: NUCC_OID });
      setNlmMessage({ severity: 'success', text: 'Stored "' + get(result, 'name') + '" with ' + Number(get(result, 'concepts', 0)).toLocaleString() + ' codes.' });
    } catch (rpcError) {
      setNlmMessage({ severity: 'error', text: errorText(rpcError) });
    } finally {
      setNlmBusy(false);
    }
  }

  const usedPercent = (typeof freeBytes === 'number' && typeof totalBytes === 'number' && totalBytes > 0)
    ? Math.min(100, Math.max(0, Math.round(((totalBytes - freeBytes) / totalBytes) * 100)))
    : null;

  function actionDisabled(item) {
    if (busyAction || sequence) {
      return true;
    }
    if (item.action === 'fetchAndInstall') {
      return manifestNames.length === 0 || diskShort === true;
    }
    if (item.action === 'install') {
      return get(item, 'resourceNames', []).length === 0;
    }
    return false;
  }

  return (
    <Box
      id="directorySetupPage"
      sx={{ height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
    >
      <Box sx={{ flex: 1, minHeight: 0, overflow: 'auto', p: { xs: 1, sm: 2, md: 3 } }}>
        <Card sx={{ maxWidth: 880, mx: 'auto', bgcolor: 'background.paper', color: 'text.primary' }}>
          <CardHeader
            title="Provider Directory setup"
            subheader={ready
              ? 'Everything is in place.'
              : 'The directory can be opened once every item below is in place. Download and setup typically takes an hour or two.'}
          />
          <CardContent sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>

            {error ? (
              <Alert severity="error" id="directorySetupError">
                The directory's status could not be read, so it is not being shown. {error}
              </Alert>
            ) : null}

            {readiness && !canFix ? (
              <Alert severity="info" id="directorySetupReadOnly">
                Setting up the directory needs an administrator. Ask one to open this page and finish the items below.
              </Alert>
            ) : null}

            {get(readiness, 'roleSource') === 'single-user-workstation' ? (
              <Alert severity="info" id="directorySetupRoleSource">
                You have administrator access because this is a single-user workstation.
              </Alert>
            ) : null}

            {actionError ? (
              <Alert severity="error" id="directorySetupActionError" onClose={function() { setActionError(null); }}>
                {actionError}
              </Alert>
            ) : null}

            <List disablePadding id="directorySetupChecklist">
              {items.map(function(item) {
                const showButton = canFix && item.action && !item.blocked;
                return (
                  <ListItem
                    key={item.key}
                    id={'directorySetupItem-' + item.key}
                    data-state={item.blocked ? 'blocked' : item.state}
                    divider
                    alignItems="flex-start"
                    sx={{ flexDirection: { xs: 'column', sm: 'row' }, gap: 1, py: 1.5 }}
                  >
                    <Box sx={{ display: 'flex', flex: 1, minWidth: 0 }}>
                      <ListItemIcon sx={{ minWidth: 40, mt: 0.5 }}>
                        <ItemIcon item={item} />
                      </ListItemIcon>
                      <ListItemText
                        primary={ITEM_LABELS[item.key] || item.key}
                        secondary={item.blocked ? (item.key === 'endpointLinkage' ? item.detail : 'Waiting on the item above.') : item.detail}
                        primaryTypographyProps={{ color: item.blocked ? 'text.disabled' : 'text.primary' }}
                        secondaryTypographyProps={{ color: 'text.secondary', component: 'div' }}
                      />
                    </Box>
                    {showButton ? (
                      <Button
                        id={'directorySetupAction-' + item.key}
                        variant="contained"
                        size="small"
                        disabled={actionDisabled(item)}
                        onClick={function() { runAction(item); }}
                        sx={{ flexShrink: 0, alignSelf: { xs: 'stretch', sm: 'center' } }}
                      >
                        {busyAction === item.action ? (BUSY_LABELS[item.action] || 'Starting…') : ACTION_LABELS[item.action]}
                      </Button>
                    ) : null}
                  </ListItem>
                );
              })}
            </List>

            {(sequence || get(progress, 'active')) ? <JobProgress progress={progress} /> : null}

            <Divider />

            <Box id="directorySetupInfo" sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
              <Typography variant="subtitle2" color="text.primary">Storage and Disk Space</Typography>
              {usedPercent !== null ? (
                <LinearProgress
                  id="directorySetupDiskBar"
                  variant="determinate"
                  value={usedPercent}
                  color={diskShort === true ? 'warning' : 'inherit'}
                  aria-label="Disk space used"
                  sx={{ height: 8, borderRadius: 1, color: 'text.secondary' }}
                />
              ) : null}
              <Typography variant="body2" color="text.secondary" id="directorySetupDisk">
                {formatBytes(freeBytes)} free{totalBytes ? ' of ' + formatBytes(totalBytes) : ''}
                {neededBytes ? ' · download ' + formatBytes(neededBytes) + ', needs ' + formatBytes(neededBytes * 1.5) + ' free' : ''}
                {get(info, 'releaseDate') ? ' · release ' + get(info, 'releaseDate') : ''}
              </Typography>
              <Typography variant="caption" color="text.secondary" id="directorySetupTempDir" sx={{ wordBreak: 'break-all' }}>
                {get(readiness, 'tempDir', '')}
              </Typography>
              {diskShort === true ? (
                <Alert severity="warning" id="directorySetupDiskShort">
                  Not enough free disk space for the download. Free some space, then check again.
                </Alert>
              ) : null}
              {manifestError ? (
                <Alert severity="warning" id="directorySetupManifestError">
                  The release list could not be read from the national directory, so the download cannot start. {manifestError}
                </Alert>
              ) : null}
            </Box>

            {readiness && canFix ? (
              <>
                <Divider />
                <Box id="directorySetupNlm" sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                  <Typography variant="subtitle2" color="text.primary">NLM terminology (optional)</Typography>
                  <UmlsKeyGuard lead="The Healthcare Service picker uses the provider taxonomy published by the National Library of Medicine; everything else works without it.">
                    {function(status) {
                      if (!get(status, 'canFetch')) {
                        return (
                          <Typography variant="body2" color="text.secondary">
                            An administrator can fetch the provider taxonomy from here.
                          </Typography>
                        );
                      }
                      return (
                        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, alignItems: 'flex-start' }}>
                          <Button
                            id="directorySetupFetchNucc"
                            variant="outlined"
                            size="small"
                            disabled={nlmBusy}
                            onClick={handleFetchNucc}
                          >
                            {nlmBusy ? 'Fetching…' : 'Fetch provider taxonomy from NLM'}
                          </Button>
                          {nlmMessage ? <Alert severity={nlmMessage.severity} id="directorySetupNlmMessage">{nlmMessage.text}</Alert> : null}
                        </Box>
                      );
                    }}
                  </UmlsKeyGuard>
                </Box>
              </>
            ) : null}

            <Divider />

            <Box sx={{ display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, gap: 1, justifyContent: 'flex-end', alignItems: { sm: 'center' } }}>
              <Button id="directorySetupRefresh" color="inherit" sx={{ color: 'text.primary' }} onClick={function() { onRefresh(); }}>Check again</Button>
              <Button
                id="directorySetupOpen"
                variant="contained"
                color={ready ? 'success' : 'primary'}
                disabled={!ready}
                onClick={function() { if (typeof onOpen === 'function') { onOpen(); } }}
              >
                Open Provider Directory
              </Button>
            </Box>
          </CardContent>
        </Card>
      </Box>
    </Box>
  );
}

export default DirectorySetupPage;
