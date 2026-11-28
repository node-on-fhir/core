// npmPackages/provider-directory/client/DirectorySetupPage.jsx
//
// Shown instead of the Provider Directory until it is ready to use. Lists the
// four requirements from providerDirectory.readiness with what is missing and,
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
  terminology: 'Picker value sets are loaded'
};

const ACTION_LABELS = {
  fetchAndInstall: 'Download and install',
  backfillSearchIndex: 'Build search index',
  loadTerminology: 'Load value sets'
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
  const { readiness, error, onRefresh } = props;

  const canFix = get(readiness, 'canFix') === true;
  const items = get(readiness, 'items', []);
  const progress = get(readiness, 'progress', null);
  const info = get(readiness, 'info', {});

  // 'fetching' | 'installing' | null — which half of download-then-install we are waiting on.
  const [sequence, setSequence] = useState(null);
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

  const resourceNames = get(manifest, 'files', []).map(function(file) { return get(file, 'resource_name'); });
  const resourceNamesKey = resourceNames.join(',');
  const neededBytes = get(manifest, 'totals.compressed_bytes', null);
  const freeBytes = get(info, 'disk.freeBytes', null);
  const diskShort = isDiskShort(freeBytes, neededBytes);

  // Move from "download finished" to "install", and from "install finished" to done.
  useEffect(function() {
    if (!sequence || advancing.current) {
      return;
    }
    const next = nextSequenceStep(sequence, progress);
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
    Meteor.rpc('providerDirectory.directoryInstall', { options: { resourceNames: resourceNamesKey.split(',') } }).then(function() {
      setSequence('installing');
      onRefresh();
    }).catch(function(rpcError) {
      setSequence(null);
      setActionError(errorText(rpcError));
    }).finally(function() {
      advancing.current = false;
    });
  }, [sequence, progress, resourceNamesKey, onRefresh]);

  const runAction = useCallback(async function(action) {
    setBusyAction(action);
    setActionError(null);
    try {
      if (action === 'fetchAndInstall') {
        await Meteor.rpc('providerDirectory.directoryFetch', { options: { resourceNames: resourceNamesKey.split(',') } });
        setSequence('fetching');
      } else if (action === 'backfillSearchIndex') {
        await Meteor.rpc('providerDirectory.backfillSearchIndex', {});
      } else if (action === 'loadTerminology') {
        await Meteor.rpc('providerDirectory.loadTerminology', {});
      }
    } catch (rpcError) {
      setActionError(errorText(rpcError));
    } finally {
      setBusyAction(null);
      onRefresh();
    }
  }, [resourceNamesKey, onRefresh]);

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

  function actionDisabled(item) {
    if (busyAction || sequence) {
      return true;
    }
    if (item.action === 'fetchAndInstall') {
      return resourceNames.length === 0 || diskShort === true;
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
            subheader="The directory opens once every item below is in place."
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
                        secondary={item.blocked ? 'Waiting on the item above.' : item.detail}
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
                        onClick={function() { runAction(item.action); }}
                        sx={{ flexShrink: 0, alignSelf: { xs: 'stretch', sm: 'center' } }}
                      >
                        {busyAction === item.action ? 'Starting…' : ACTION_LABELS[item.action]}
                      </Button>
                    ) : null}
                  </ListItem>
                );
              })}
            </List>

            {(sequence || get(progress, 'active')) ? <JobProgress progress={progress} /> : null}

            <Divider />

            <Box id="directorySetupInfo" sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
              <Typography variant="subtitle2" color="text.primary">Also worth knowing</Typography>
              <Typography variant="body2" color="text.secondary" id="directorySetupDisk">
                Disk space: {formatBytes(freeBytes)} free in {get(readiness, 'tempDir', 'the download folder')}
                {neededBytes ? '. The download is ' + formatBytes(neededBytes) + ' and needs ' + formatBytes(neededBytes * 1.5) + ' free.' : '.'}
              </Typography>
              {diskShort === true ? (
                <Alert severity="warning" id="directorySetupDiskShort">
                  There is not enough free disk space for the download. Free some space, then reload this page.
                </Alert>
              ) : null}
              {manifestError ? (
                <Alert severity="warning" id="directorySetupManifestError">
                  The release list could not be read from the national directory, so the download cannot start. {manifestError}
                </Alert>
              ) : null}
              <Typography variant="body2" color="text.secondary" id="directorySetupReleaseDate">
                Data release: {get(info, 'releaseDate') || 'not known (no downloaded files found)'}
              </Typography>
              {get(info, 'linkage.available') ? (
                <Typography variant="body2" color="text.secondary" id="directorySetupLinkage">
                  Endpoint linking is available. It is run from the Provider Directory tab of Server Configuration.
                </Typography>
              ) : null}
            </Box>

            {readiness && canFix ? (
              <>
                <Divider />
                <Box id="directorySetupNlm" sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                  <Typography variant="subtitle2" color="text.primary">NLM terminology (optional)</Typography>
                  <Typography variant="body2" color="text.secondary">
                    The Healthcare Service picker uses the provider taxonomy as published by the
                    National Library of Medicine. Everything else works without it.
                  </Typography>
                  <UmlsKeyGuard>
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

            <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
              <Button id="directorySetupRefresh" color="inherit" sx={{ color: 'text.primary' }} onClick={function() { onRefresh(); }}>Check again</Button>
            </Box>
          </CardContent>
        </Card>
      </Box>
    </Box>
  );
}

export default DirectorySetupPage;
