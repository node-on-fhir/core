// imports/ui-fhir/patients/PatientPhotoSection.jsx
//
// The Photo section of the patient form: the current photo (Patient.photo[0]),
// a photo URL input, a button that opens the photo dialog (upload, generate when
// an image provider is installed, portrait history), and the past photos:
// earlier photo URLs (Patient.photo[1..]) and stored portraits (DocumentReferences).
//
// Photo changes are written at once through patients.updatePhoto / portraits.restore
// (owner or admin only); they are not part of the form's Save, whose update method
// does not carry the photo field. onPhotoChanged() tells the page to re-read it.

import React, { useState, useEffect } from 'react';
import { Meteor } from 'meteor/meteor';
import { Avatar, Alert, Box, Button, Stack, TextField, Typography } from '@mui/material';
import PhotoCameraIcon from '@mui/icons-material/PhotoCamera';
import { get } from 'lodash';
import moment from 'moment';

import PhotoUploadDialog from '/imports/ui/profile/PhotoUploadDialog.jsx';
import { attachmentToDataUrl } from '/imports/ui/profile/portraitImage.js';
import { notify } from '/imports/lib/notify.js';

const log = (Meteor.Logger ? Meteor.Logger.for('PatientPhotoSection') : console);

const SOURCE_LABELS = { upload: 'Uploaded', generated: 'Generated', restyled: 'Restyled', restored: 'Restored' };
const CONTENT_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' };

// The <img> source of a FHIR Attachment: its url, else its inline bytes.
export function photoAttachmentSrc(attachment) {
  if (get(attachment, 'url')) { return attachment.url; }
  if (get(attachment, 'data')) { return attachmentToDataUrl(attachment); }
  return '';
}

// http(s) or site-relative, the same rule the server keeps past urls by.
function isUsableUrl(url) {
  if (url.indexOf('https://') === 0 || url.indexOf('http://') === 0) { return true; }
  return url.charAt(0) === '/' && url.charAt(1) !== '/';
}

function contentTypeForUrl(url) {
  const path = url.split('?')[0].split('#')[0];
  const dot = path.lastIndexOf('.');
  return dot === -1 ? '' : (CONTENT_TYPES[path.slice(dot + 1).toLowerCase()] || '');
}

function errorText(error, fallback) {
  return get(error, 'reason') || get(error, 'message') || fallback;
}

// One past photo: mini-thumbnail, where it came from (its url, or the portrait's date and source), Use.
function PastPhotoRow({ src, primary, secondary, disabled, onUse, useId }) {
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, py: 0.75, borderBottom: '1px solid', borderColor: 'divider' }}>
      <Avatar src={src || undefined} variant="rounded" sx={{ width: 36, height: 36 }} />
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography variant="body2" noWrap title={primary} sx={{ display: 'block' }}>{primary}</Typography>
        {secondary ? <Typography variant="caption" color="text.secondary" noWrap sx={{ display: 'block' }}>{secondary}</Typography> : null}
      </Box>
      <Button id={useId} size="small" disabled={disabled} onClick={onUse}>Use</Button>
    </Box>
  );
}

// A stored portrait arrives without its image; the thumbnail is fetched on demand.
function PortraitRow({ entry, disabled, onUse }) {
  const [src, setSrc] = useState('');
  useEffect(function() {
    let cancelled = false;
    Meteor.rpc('portraits.get', { documentReferenceId: entry.documentReferenceId }).then(function(portrait) {
      if (!cancelled && portrait && portrait.data) {
        setSrc(attachmentToDataUrl({ contentType: portrait.contentType, data: portrait.data }));
      } else {
        log.debug('Portrait has no image data, or the row was unmounted', { documentReferenceId: entry.documentReferenceId });
      }
    }).catch(function(error) {
      // Non-fatal: the row still shows its date and source with the Avatar's empty fallback.
      log.warn('Past portrait thumbnail not loaded', { documentReferenceId: entry.documentReferenceId, message: errorText(error, '') });
    });
    return function() { cancelled = true; };
  }, [entry.documentReferenceId]);

  const detail = [SOURCE_LABELS[entry.source] || 'Portrait', entry.role, entry.houseStyleName].filter(Boolean).join(' · ');
  return (
    <PastPhotoRow src={src} primary={detail + ' · ' + moment(entry.date).format('MMM D, YYYY')}
      secondary={entry.prompt ? '“' + entry.prompt + '”' : 'Stored image (no URL)'}
      disabled={disabled} onUse={function() { onUse(entry); }} />
  );
}

export default function PatientPhotoSection({ patient, isEditing, onPhotoChanged }) {
  const patientId = get(patient, '_id', '');
  const photos = Array.isArray(get(patient, 'photo')) ? patient.photo : [];
  const current = photos[0] || null;
  const currentUrl = get(current, 'url', '');
  const currentSrc = photoAttachmentSrc(current);
  const pastUrls = photos.slice(1).filter(function(entry) { return !!get(entry, 'url'); });

  const [urlText, setUrlText] = useState(currentUrl);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // stored portraits: null = loading; reloaded after every photo change
  const [portraits, setPortraits] = useState(null);
  const [portraitsNote, setPortraitsNote] = useState('');
  const [reloadCount, setReloadCount] = useState(0);

  // the input follows the stored photo (another patient, or a change made through the dialog)
  useEffect(function() { setUrlText(currentUrl); }, [patientId, currentUrl]);

  useEffect(function() {
    let cancelled = false;
    if (!patientId) {
      log.debug('No stored patient yet: no portrait history to load');
      setPortraits([]);
      return undefined;
    }
    Meteor.rpc('portraits.history', { patientId: patientId }).then(function(result) {
      if (cancelled) { return; }
      setPortraits(Array.isArray(result) ? result : []);
      setPortraitsNote('');
    }).catch(function(err) {
      if (cancelled) { return; }
      log.warn('Portrait history not loaded', { message: errorText(err, '') });
      setPortraits([]);
      setPortraitsNote(errorText(err, 'Could not load the stored portraits.'));
    });
    return function() { cancelled = true; };
  }, [patientId, reloadCount]);

  function afterChange() {
    setReloadCount(function(n) { return n + 1; });
    if (onPhotoChanged) { onPhotoChanged(); }
  }

  // every write: busy state, the server's refusal shown in place, the page told to re-read
  async function write(label, call) {
    setBusy(true);
    setError('');
    try {
      await call();
      notify({ title: label, severity: 'success' });
      afterChange();
    } catch (err) {
      log.error('Photo change refused', { action: label, message: errorText(err, '') });
      setError(errorText(err, 'The photo was not changed.'));
    } finally {
      setBusy(false);
    }
  }

  function useUrl(url) {
    const trimmed = String(url || '').trim();
    if (!isUsableUrl(trimmed)) {
      setError('Enter an image address that starts with https:// or http://.');
      return;
    }
    const attachment = { url: trimmed };
    const contentType = contentTypeForUrl(trimmed);
    if (contentType) { attachment.contentType = contentType; }
    write('Photo updated', function() {
      return Meteor.rpc('patients.updatePhoto', { patientId: patientId, photo: [attachment] });
    });
  }

  function removePhoto() {
    write('Photo removed', function() {
      return Meteor.rpc('patients.updatePhoto', { patientId: patientId, photo: null });
    });
  }

  function restorePortrait(entry) {
    write('Photo restored', function() {
      return Meteor.rpc('portraits.restore', { documentReferenceId: entry.documentReferenceId });
    });
  }

  // PhotoUploadDialog's onSave: it shows a thrown error itself and closes on success
  async function saveFromDialog(photoAttachments, portrait) {
    const result = await Meteor.rpc('patients.updatePhoto', { patientId: patientId, photo: photoAttachments, portrait: portrait || null });
    if (get(result, 'historyRecorded') === false) {
      notify({ title: 'Photo saved', message: 'The portrait history entry was not recorded.', severity: 'warning' });
    } else {
      notify({ title: 'Photo saved', severity: 'success' });
    }
    afterChange();
  }

  if (!patientId) {
    return (
      <Box>
        <Typography variant="h6" gutterBottom>Photo</Typography>
        <Typography variant="body2" color="text.secondary">Save the patient first; a photo can be added afterwards.</Typography>
      </Box>
    );
  }

  const locked = !isEditing || busy;
  const urlChanged = urlText.trim() !== '' && urlText.trim() !== currentUrl;
  const hasPast = pastUrls.length > 0 || (portraits && portraits.length > 0);

  return (
    <Box id="patientPhotoSection">
      <Typography variant="h6" gutterBottom>Photo</Typography>
      {error ? <Alert severity="warning" sx={{ mb: 2 }} onClose={function() { setError(''); }}>{error}</Alert> : null}

      <Box sx={{ display: 'flex', gap: 2, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <Avatar id="patientPhotoThumbnail" src={currentSrc || undefined} variant="rounded" alt="Current photo"
          sx={{ width: 96, height: 96, border: '1px solid', borderColor: 'divider' }} />
        <Stack spacing={1.5} sx={{ flex: 1, minWidth: 260 }}>
          <Box sx={{ display: 'flex', gap: 1, alignItems: 'flex-start' }}>
            <TextField
              id="photoUrlInput"
              data-testid="patient-photo-url-field"
              fullWidth
              label="Photo URL"
              placeholder="https://…"
              value={urlText}
              onChange={function(e) { setUrlText(e.target.value); }}
              onKeyDown={function(e) { if (e.key === 'Enter' && urlChanged && !locked) { e.preventDefault(); useUrl(urlText); } }}
              helperText={currentSrc && !currentUrl ? 'The current photo is a stored image with no URL. Photo changes apply at once, apart from Save.'
                : 'Photo changes apply at once, apart from Save.'}
              disabled={locked}
            />
            <Button id="usePhotoUrlButton" variant="outlined" disabled={locked || !urlChanged}
              onClick={function() { useUrl(urlText); }} sx={{ mt: 1, whiteSpace: 'nowrap' }}>
              Use URL
            </Button>
          </Box>
          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
            <Button id="choosePhotoButton" variant="outlined" startIcon={<PhotoCameraIcon />} disabled={locked}
              onClick={function() { setDialogOpen(true); }}>
              Choose photo…
            </Button>
            <Button id="removePhotoButton" color="inherit" disabled={locked || !current} onClick={removePhoto}>
              Remove
            </Button>
          </Box>
        </Stack>
      </Box>

      <Box sx={{ mt: 2 }}>
        <Typography variant="overline" color="text.secondary" sx={{ display: 'block' }}>Past photos</Typography>
        {portraits === null ? <Typography variant="body2" color="text.secondary">Loading…</Typography> : null}
        {portraits !== null && !hasPast ? <Typography variant="body2" color="text.secondary">No past photos.</Typography> : null}
        {hasPast ? (
          <Box id="patientPastPhotos" sx={{ maxHeight: 220, overflowY: 'auto' }}>
            {pastUrls.map(function(entry, index) {
              return (
                <PastPhotoRow key={'url-' + entry.url} useId={'usePastPhotoUrl-' + index} src={entry.url} primary={entry.url}
                  secondary="Earlier photo URL" disabled={locked} onUse={function() { useUrl(entry.url); }} />
              );
            })}
            {(portraits || []).map(function(entry) {
              return <PortraitRow key={entry.documentReferenceId} entry={entry} disabled={locked} onUse={restorePortrait} />;
            })}
          </Box>
        ) : null}
        {portraitsNote ? <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>Stored portraits: {portraitsNote}</Typography> : null}
      </Box>

      <PhotoUploadDialog open={dialogOpen} onClose={function() { setDialogOpen(false); afterChange(); }}
        onSave={saveFromDialog} patientId={patientId} />
    </Box>
  );
}
