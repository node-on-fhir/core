// imports/ui/guards/AdminGuard.jsx
//
// Render-tree guard for routes declaring `requireAdmin: true`. Renders
// children only when the signed-in user holds the admin or sysadmin role.
//
// The answer comes from the server (serverConfiguration.checkAccess), which
// consults both role stores; the client's copy of the user document is not
// trusted for the decision. This guard only decides what to DISPLAY: every
// server method behind an admin page enforces the role itself.
//
// Signed out: the NoAuthorizationPage fallback, with the blocked route passed
// as `requestedPath` so sign-in returns here (same contract as AuthGuard).
// Signed in without the role: a plain refusal. There is deliberately no
// settings bypass (AuthGuard's NotAuthorizedUiBypass does not apply here).

import React, { useState, useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { useTracker } from 'meteor/react-meteor-data';
import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';
import { Alert, AlertTitle, Container } from '@mui/material';

import { useOverridableComponent } from '../hooks/useOverridableComponent';
import NoAuthorizationPage from '../extensible/NoAuthorizationPage';
import LoadingPage from '../extensible/LoadingPage';
import { Logger } from '/imports/lib/Logger.js';

const log = Logger.for('AdminGuard');

export function AdminGuard({ children }) {
  const NoAuthComponent = useOverridableComponent('NoAuthorizationPage', NoAuthorizationPage);
  const LoadingComponent = useOverridableComponent('LoadingPage', LoadingPage);
  const location = useLocation();

  const { userId, loggingIn } = useTracker(function() {
    return {
      userId: Meteor.userId(),
      loggingIn: Meteor.loggingIn()
    };
  }, []);

  // Tri-state: null = checking, true = administrator, false = refused.
  const [administrator, setAdministrator] = useState(null);

  useEffect(function() {
    let cancelled = false;
    setAdministrator(null);

    if (!userId) {
      log.debug('No signed-in user; admin route refused');
      setAdministrator(false);
      return undefined;
    }

    Meteor.rpc('serverConfiguration.checkAccess', {}).then(function(result) {
      if (cancelled) {
        return;
      }
      const allowed = get(result, 'administrator', false) === true;
      if (!allowed) {
        log.warn('Signed-in user lacks the admin or sysadmin role', { path: location.pathname });
      }
      setAdministrator(allowed);
    }).catch(function(error) {
      if (cancelled) {
        return;
      }
      log.error('Admin access check failed; refusing', { message: get(error, 'message') });
      setAdministrator(false);
    });

    return function() {
      cancelled = true;
    };
  }, [userId]);

  if (loggingIn) {
    return <LoadingComponent message="Checking authentication..." />;
  }

  if (!userId) {
    const requestedPath = location.pathname + location.search;
    return <NoAuthComponent requestedPath={requestedPath} />;
  }

  if (administrator === null) {
    return <LoadingComponent message="Checking permissions..." />;
  }

  if (administrator === false) {
    return (
      <Container id="adminRequiredPage" maxWidth="sm" sx={{ pt: 8 }}>
        <Alert severity="error">
          <AlertTitle>Administrator access required</AlertTitle>
          This page is limited to accounts with the admin or sysadmin role.
          Contact your system administrator if you need access.
        </Alert>
      </Container>
    );
  }

  return children;
}

export default AdminGuard;
