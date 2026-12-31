// imports/ui/components/SystemInformation.jsx
//
// What version is running, whether a newer release is published, and the
// host's runtime details. Shared by the About dialog and by About pages.
//
//   <SystemInformation update={useUpdateStatus()} />
//
// `update` is the object from imports/ui/hooks/useUpdateStatus.js. The
// component only displays; the caller owns the hook and any "Check for
// updates" button, so a dialog and a page can place that button differently.

import React from 'react';
import {
  Alert, AlertTitle, Box, Button, CircularProgress, Divider,
  Table, TableBody, TableRow, TableCell
} from '@mui/material';
import DownloadIcon from '@mui/icons-material/Download';
import { get } from 'lodash';

// Electron exposes itself in the renderer userAgent: "... Electron/31.2.0 ..."
function electronVersionFromUserAgent() {
  const userAgent = (typeof navigator !== 'undefined' && navigator.userAgent) || '';
  const match = userAgent.match(/Electron\/([\d.]+)/);
  return match ? match[1] : '';
}

function Row(props) {
  return (
    <TableRow id={props.id}>
      <TableCell sx={{ color: 'text.secondary', width: '40%' }}>{props.label}</TableCell>
      <TableCell>{props.children}</TableCell>
    </TableRow>
  );
}

function UpdateNotice(props) {
  const { info, status } = props;

  if (!get(info, 'configured', false)) {
    return (
      <Alert id="systemInformationUpdateNotice" severity="info" sx={{ mb: 2 }}>
        Update checking is not configured on this deployment
        (Meteor.settings.public.updates.releasesUrl).
      </Alert>
    );
  }
  if (get(status, 'updateAvailable', false)) {
    const downloadUrl = get(status, 'downloadUrl', '');
    const released = get(status, 'released', '');
    return (
      <Alert
        id="systemInformationUpdateNotice"
        severity="info"
        sx={{ mb: 2 }}
        action={downloadUrl ? (
          <Button
            id="systemInformationDownloadButton"
            color="inherit"
            size="small"
            startIcon={<DownloadIcon />}
            onClick={function() { window.open(downloadUrl, '_blank', 'noopener'); }}
          >
            Download
          </Button>
        ) : null}
      >
        <AlertTitle>
          Update available — version {get(status, 'latest', '')}
          {released ? ' (released ' + released + ')' : ''}
        </AlertTitle>
        {get(status, 'notes', '')}
      </Alert>
    );
  }
  if (get(info, 'error', null)) {
    return (
      <Alert id="systemInformationUpdateNotice" severity="warning" sx={{ mb: 2 }}>
        Last update check failed: {get(info, 'error')}
      </Alert>
    );
  }
  if (status) {
    return (
      <Alert id="systemInformationUpdateNotice" severity="success" sx={{ mb: 2 }}>
        You are on the latest published version.
      </Alert>
    );
  }
  return (
    <Alert id="systemInformationUpdateNotice" severity="info" sx={{ mb: 2 }}>
      No update check has run yet this session.
    </Alert>
  );
}

export function SystemInformation(props) {
  const update = props.update || {};
  const info = update.info;
  const status = update.status;

  if (info === null || info === undefined) {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'center', p: 3 }}>
        <CircularProgress />
      </Box>
    );
  }

  const currentVersion = get(info, 'currentVersion', '') || get(status, 'current', '');
  const latest = get(status, 'latest', '');
  const released = get(status, 'released', '');
  const electronVersion = get(info, 'system.electronVersion', '') || electronVersionFromUserAgent();
  const checkedAt = get(info, 'checkedAt', null);

  return (
    <Box id="systemInformation">
      {update.error ? (
        <Alert severity="warning" sx={{ mb: 2 }}>{update.error}</Alert>
      ) : null}

      <UpdateNotice info={info} status={status} />

      <Divider sx={{ my: 2 }} />

      <Table size="small" id="systemInformationTable">
        <TableBody>
          <Row id="systemInformationVersion" label="App version">
            {currentVersion || 'Development build'}
          </Row>
          {latest ? (
            <Row id="systemInformationLatest" label="Latest release">
              {latest}{released ? ' · ' + released : ''}
            </Row>
          ) : null}
          <Row label="Operating system">
            {get(info, 'system.platform', 'unknown')} ({get(info, 'system.arch', '')})
          </Row>
          <Row label="Node">{get(info, 'system.nodeVersion', 'unknown')}</Row>
          <Row label="Electron">{electronVersion || 'not running in Electron'}</Row>
          <Row label="Meteor">{get(info, 'system.meteorRelease', 'unknown')}</Row>
          {checkedAt ? (
            <Row label="Last update check">{new Date(checkedAt).toLocaleString()}</Row>
          ) : null}
        </TableBody>
      </Table>
    </Box>
  );
}

export default SystemInformation;
