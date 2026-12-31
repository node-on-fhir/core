// imports/ui/hooks/useUpdateStatus.js
//
// The cached result of the release-feed check (server/UpdateChecker.js) and
// the host's runtime details, for anything that shows "is there a newer
// release": the Header icon, the About dialog, an About page, a sidebar.
//
//   const update = useUpdateStatus();
//   update.updateAvailable   true when the feed lists a newer version
//   update.status            { current, latest, released, notes, downloadUrl, ... } or null
//   update.info              the whole updates.getStatus answer, or null while loading
//   update.reload()          ask the server for its cached answer again
//   update.checkNow()        have the server fetch the feed again (admin only)
//
// The server checks the feed once, about 15 seconds after it starts, so the
// hook asks immediately and once more after that window. Only a signed-in
// user can ask; signed out, nothing is requested and nothing is reported.
// Pass { enabled: false } to hold the request (a dialog that is closed).

import { useState, useEffect, useCallback } from 'react';
import { Meteor } from 'meteor/meteor';
import { useTracker } from 'meteor/react-meteor-data';
import { get } from 'lodash';

const RETRY_AFTER_MS = 30 * 1000;

export function useUpdateStatus(options) {
  const enabled = get(options, 'enabled', true) !== false;
  const userId = useTracker(function() { return Meteor.userId(); }, []);

  const [info, setInfo] = useState(null);       // null = not loaded yet
  const [error, setError] = useState(null);
  const [checking, setChecking] = useState(false);

  const reload = useCallback(async function() {
    try {
      const result = await Meteor.rpc('updates.getStatus', {});
      setInfo(result || {});
      setError(null);
      return result || {};
    } catch (err) {
      // Signed out, or the check is switched off: there is no update to report.
      setError(get(err, 'reason', err.message));
      setInfo({});
      return {};
    }
  }, []);

  const checkNow = useCallback(async function() {
    setChecking(true);
    try {
      await Meteor.rpc('updates.checkNow', {});
      await reload();
    } catch (err) {
      setError(get(err, 'reason', err.message));
    } finally {
      setChecking(false);
    }
  }, [reload]);

  useEffect(function() {
    if (!enabled || !userId) {
      return undefined;
    }
    let cancelled = false;
    function ask() {
      if (!cancelled) {
        reload();
      }
    }
    ask();
    const retryTimer = setTimeout(ask, RETRY_AFTER_MS);
    return function() {
      cancelled = true;
      clearTimeout(retryTimer);
    };
  }, [enabled, userId, reload]);

  const status = get(info, 'status', null);
  return {
    info: info,
    status: status,
    updateAvailable: !!get(status, 'updateAvailable', false),
    loading: info === null,
    error: error,
    checking: checking,
    reload: reload,
    checkNow: checkNow
  };
}

export default useUpdateStatus;
