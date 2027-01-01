// imports/ui/profile/PortraitHistoryTab.jsx
//
// Past portraits for one patient, newest first. The list arrives without
// image data; each thumbnail is fetched on demand. "Use this portrait"
// restores it as the current photo.

import React, { useState, useEffect } from 'react';
import { Meteor } from 'meteor/meteor';
import { Box, Button, Typography, CircularProgress, Avatar } from '@mui/material';
import moment from 'moment';
import { attachmentToDataUrl } from './portraitImage.js';

const SOURCE_LABELS = { upload: 'Uploaded', generated: 'Generated', restyled: 'Restyled', restored: 'Restored' };

function HistoryRow({ entry, busy, onUse, onCrop }) {
  const [src, setSrc] = useState('');

  useEffect(function() {
    let cancelled = false;
    Meteor.rpc('portraits.get', { documentReferenceId: entry.documentReferenceId }).then(function(portrait) {
      if (!cancelled && portrait && portrait.data) {
        setSrc(attachmentToDataUrl({ contentType: portrait.contentType, data: portrait.data }));
      }
    }).catch(function() {
      // A thumbnail that fails to load is non-fatal: the row still shows its
      // date and details, with the Avatar's empty fallback.
      if (!cancelled) { setSrc(''); }
    });
    return function() { cancelled = true; };
  }, [entry.documentReferenceId]);

  const detail = [SOURCE_LABELS[entry.source] || 'Portrait', entry.role, entry.houseStyleName].filter(Boolean).join(' · ');

  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, py: 1, borderBottom: '1px solid', borderColor: 'divider' }}>
      <Avatar
        src={src}
        variant="rounded"
        onClick={function() { if (src && typeof onCrop === 'function') { onCrop({ ...entry, imageSrc: src }); } }}
        sx={{ width: 56, height: 56, cursor: src && onCrop ? 'pointer' : 'default' }}
      />
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography variant="body2">{moment(entry.date).format('MMM D, YYYY')}</Typography>
        <Typography variant="caption" color="text.secondary" noWrap sx={{ display: 'block' }}>{detail}</Typography>
        {entry.prompt ? (
          <Typography variant="caption" color="text.secondary" noWrap sx={{ display: 'block' }}>“{entry.prompt}”</Typography>
        ) : null}
      </Box>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flexShrink: 0 }}>
        {typeof onCrop === 'function' ? (
          <Button
            size="small"
            disabled={busy || !src}
            onClick={function() { onCrop({ ...entry, imageSrc: src }); }}
          >
            Crop
          </Button>
        ) : null}
        <Button size="small" disabled={busy} onClick={function() { onUse(entry); }}>Use</Button>
      </Box>
    </Box>
  );
}

export default function PortraitHistoryTab({ patientId, onRestored, onSelectForCrop, onError }) {
  // null = loading
  const [entries, setEntries] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(function() {
    let cancelled = false;
    if (!patientId) {
      setEntries([]);
      return undefined;
    }
    Meteor.rpc('portraits.history', { patientId: patientId }).then(function(result) {
      if (!cancelled) { setEntries(Array.isArray(result) ? result : []); }
    }).catch(function(err) {
      if (!cancelled) {
        setEntries([]);
        onError(err.reason || err.message || 'Could not load past portraits');
      }
    });
    return function() { cancelled = true; };
  }, [patientId]);

  async function handleUse(entry) {
    setBusy(true);
    try {
      await Meteor.rpc('portraits.restore', { documentReferenceId: entry.documentReferenceId });
      onRestored();
    } catch (err) {
      onError(err.reason || err.message || 'Could not restore that portrait');
    } finally {
      setBusy(false);
    }
  }

  if (entries === null) {
    return (
      <Box sx={{ height: 260, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <CircularProgress size={24} />
      </Box>
    );
  }
  if (entries.length === 0) {
    return (
      <Box sx={{ height: 260, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <Typography variant="body2" color="text.secondary">No past portraits yet.</Typography>
      </Box>
    );
  }
  return (
    <Box id="portraitHistoryList" sx={{ height: 260, overflow: 'auto' }}>
      {entries.map(function(entry) {
        return <HistoryRow key={entry.documentReferenceId} entry={entry} busy={busy} onUse={handleUse} onCrop={onSelectForCrop} />;
      })}
    </Box>
  );
}
