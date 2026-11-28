// npmPackages/provider-directory/client/DirectoryConfigurationGuard.jsx
//
// Wraps the Provider Directory routes. Asks the server whether the directory
// is ready (providerDirectory.readiness). Ready: render the directory. Not
// ready, or the question could not be answered: render the setup page. The
// directory is never shown half set up.
//
// Package-local on purpose: each package owns its own readiness rules.

import React, { useState, useEffect, useCallback } from 'react';
import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';

import { DirectorySetupPage } from './DirectorySetupPage';

export function DirectoryConfigurationGuard(props) {
  const { children } = props;
  const [state, setState] = useState({ status: 'loading', readiness: null, error: null });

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

  if (state.status === 'loading') {
    return null;
  }
  if (state.status === 'ready') {
    return children;
  }
  return <DirectorySetupPage readiness={state.readiness} error={state.error} onRefresh={load} />;
}

export default DirectoryConfigurationGuard;
