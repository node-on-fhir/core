// npmPackages/provider-directory/client/DirectoryConfigurationGuard.jsx
//
// Wraps the Provider Directory routes. Asks the server whether the directory
// is ready (providerDirectory.readiness). Ready: render the directory. Not
// ready, or the question could not be answered: render the setup page. The
// directory is never shown half set up.
//
// Someone who watched the setup finish is not thrown into the directory the
// moment the last step completes. The checklist stays, all green, and its
// "Open Provider Directory" button becomes available. Arriving when
// everything is already in place goes straight to the directory.
//
// Package-local on purpose: each package owns its own readiness rules.

import React, { useState, useEffect, useCallback } from 'react';
import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';
import { Box, CircularProgress, Typography } from '@mui/material';

import { DirectorySetupPage } from './DirectorySetupPage';

export function DirectoryConfigurationGuard(props) {
  const { children } = props;
  const [state, setState] = useState({ status: 'loading', readiness: null, error: null });
  // True once the setup page has been shown in this visit.
  const [setupShown, setSetupShown] = useState(false);
  // True once the person has pressed "Open Provider Directory".
  const [opened, setOpened] = useState(false);

  const load = useCallback(async function() {
    try {
      const readiness = await Meteor.rpc('providerDirectory.readiness', {});
      setState({ status: get(readiness, 'ready') === true ? 'ready' : 'blocked', readiness: readiness, error: null });
    } catch (error) {
      console.warn('[provider-directory] readiness check failed', get(error, 'message'));
      setState(function(previous) {
        return {
          status: 'blocked',
          readiness: previous.readiness,
          error: get(error, 'reason') || get(error, 'message') || 'The server did not answer.'
        };
      });
    }
  }, []);

  useEffect(function() {
    load();
  }, [load]);

  const blocked = state.status === 'blocked';
  useEffect(function() {
    if (blocked) {
      setSetupShown(true);
    }
  }, [blocked]);

  if (state.status === 'loading') {
    return (
      <Box id="directoryReadinessLoading" sx={{
        height: '100%', display: 'flex', flexDirection: 'column',
        alignItems: 'center', justifyContent: 'center', gap: 3, px: 2, textAlign: 'center'
      }}>
        <CircularProgress size={44} />
        <Typography variant="h5" sx={{ color: 'text.secondary' }}>Checking the Provider Directory…</Typography>
      </Box>
    );
  }
  if (state.status === 'ready' && (opened || !setupShown)) {
    return children;
  }
  return (
    <DirectorySetupPage
      readiness={state.readiness}
      error={state.error}
      onRefresh={load}
      ready={state.status === 'ready'}
      onOpen={function() { setOpened(true); }}
    />
  );
}

export default DirectoryConfigurationGuard;
