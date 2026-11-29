// imports/ui/profile/PhotoUploadDialog.jsx
//
// Portrait dialog for the PatientCard photo. Tabs decide where the image
// comes from: Upload (file picker), Generate (prompt → illustration, shown
// only when image generation is enabled and a provider is installed), or
// History (past portraits, restore).
// A chosen image goes through the shared square-crop step, then Save writes
// Patient.photo[0] and a portrait history entry through onSave.
// Accepts image/*, max 5 MB. Output: the 600×600 thumbnail as a FHIR
// Attachment { contentType, data }, plus a `portrait` object carrying the
// larger original and where the image came from.

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Meteor } from 'meteor/meteor';
import {
  Dialog, DialogTitle, DialogContent, DialogActions,
  Button, Box, Slider, Typography, Alert, Tabs, Tab
} from '@mui/material';
import PhotoCameraIcon from '@mui/icons-material/PhotoCamera';
import Cropper from 'react-easy-crop';
import PortraitGenerateTab from './PortraitGenerateTab.jsx';
import PortraitHistoryTab from './PortraitHistoryTab.jsx';
import {
  MAX_FILE_BYTES, readFileAsDataUrl, cropToAttachment, downscaleToAttachment
} from './portraitImage.js';

const ORIGINAL_MAX_EDGE = 1024;

function emptyPending() {
  return { source: 'upload', prompt: '', provider: '', model: '', contributors: [], role: '' };
}

export default function PhotoUploadDialog({ open, onClose, onSave, patientId }) {
  const [tab, setTab] = useState('upload');
  const [imageSrc, setImageSrc] = useState(null);
  // Where the image being cropped came from; forwarded to the history entry.
  const [pending, setPending] = useState(emptyPending());
  const [crop, setCrop] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [cropPixels, setCropPixels] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const fileInputRef = useRef(null);
  // Image-generation availability for this user: null = still checking.
  const [status, setStatus] = useState(null);

  useEffect(function() {
    let cancelled = false;
    if (!open) { return undefined; }
    setStatus(null);
    Meteor.rpc('imageGeneration.status', {}).then(function(result) {
      if (!cancelled) { setStatus(result || { enabled: false }); }
    }).catch(function() {
      // Unavailable status just means the Generate tab stays hidden.
      if (!cancelled) { setStatus({ enabled: false }); }
    });
    return function() { cancelled = true; };
  }, [open]);

  const canGenerate = Boolean(status && status.enabled && status.hasProvider);

  const handleCropComplete = useCallback(function(area, areaPixels) {
    setCropPixels(areaPixels);
  }, []);

  function openFilePicker() {
    if (fileInputRef.current) { fileInputRef.current.click(); }
  }

  async function handleFileSelected(event) {
    const file = event.target.files && event.target.files[0];
    if (!file) { return; }
    if (!file.type.startsWith('image/')) {
      setError('Please choose an image file.');
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setError('Photo must be 5 MB or smaller.');
      return;
    }
    setError('');
    setPending(emptyPending());
    setImageSrc(await readFileAsDataUrl(file));
    setCrop({ x: 0, y: 0 });
    setZoom(1);
  }

  async function handleSave() {
    if (!imageSrc || !cropPixels) { return; }
    setSaving(true);
    try {
      const attachment = await cropToAttachment(imageSrc, cropPixels);
      const original = await downscaleToAttachment(imageSrc, ORIGINAL_MAX_EDGE);
      await onSave([attachment], {
        source: pending.source,
        original: original,
        prompt: pending.prompt,
        provider: pending.provider,
        model: pending.model,
        contributors: pending.contributors,
        role: pending.role
      });
      handleClose();
    } catch (err) {
      setError(err.reason || err.message || 'Failed to save photo');
    } finally {
      setSaving(false);
    }
  }

  function handleBack() {
    setImageSrc(null);
    setCropPixels(null);
    setError('');
  }

  function handleClose() {
    setImageSrc(null);
    setCropPixels(null);
    setPending(emptyPending());
    setTab('upload');
    setError('');
    onClose();
  }

  function handleGenerated(accepted) {
    setPending({
      source: accepted.source,
      prompt: accepted.prompt,
      provider: accepted.provider,
      model: accepted.model,
      contributors: accepted.contributors,
      role: accepted.role
    });
    setImageSrc(accepted.imageSrc);
    setCrop({ x: 0, y: 0 });
    setZoom(1);
  }

  function renderSource() {
    if (tab === 'generate' && canGenerate) {
      return (
        <PortraitGenerateTab
          patientId={patientId}
          status={status}
          onError={setError}
          onAccept={handleGenerated}
        />
      );
    }
    if (tab === 'history') {
      return (
        <PortraitHistoryTab
          patientId={patientId}
          onError={setError}
          onRestored={handleClose}
        />
      );
    }
    return (
      <Box
        id="portraitUploadDropZone"
        onClick={openFilePicker}
        sx={{
          height: 260,
          display: 'flex', flexDirection: 'column',
          alignItems: 'center', justifyContent: 'center', gap: 1,
          border: '1px dashed', borderColor: 'divider',
          borderRadius: 2, cursor: 'pointer',
          color: 'text.secondary',
          '&:hover': { borderColor: 'primary.main', color: 'primary.main' }
        }}
      >
        <PhotoCameraIcon />
        <Typography variant="body2">Choose an image (max 5 MB)</Typography>
      </Box>
    );
  }

  return (
    <Dialog open={open} onClose={handleClose} maxWidth="sm" fullWidth>
      <DialogTitle sx={{ fontSize: 16 }}>Profile photo</DialogTitle>
      <DialogContent>
        {error ? <Alert severity="warning" sx={{ mb: 2 }}>{error}</Alert> : null}

        {!imageSrc ? (
          <>
            <Tabs
              value={tab}
              onChange={function(event, value) { setError(''); setTab(value); }}
              sx={{ mb: 2 }}
            >
              <Tab id="portraitUploadTab" value="upload" label="Upload" />
              {canGenerate ? <Tab id="portraitGenerateTab" value="generate" label="Generate" /> : null}
              <Tab id="portraitHistoryTab" value="history" label="History" disabled={!patientId} />
            </Tabs>
            {renderSource()}
          </>
        ) : (
          <>
            <Box sx={{ position: 'relative', height: 260, borderRadius: 2, overflow: 'hidden' }}>
              <Cropper
                image={imageSrc}
                crop={crop}
                zoom={zoom}
                aspect={1}
                onCropChange={setCrop}
                onZoomChange={setZoom}
                onCropComplete={handleCropComplete}
              />
            </Box>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mt: 2 }}>
              <Typography variant="caption" color="text.secondary">Zoom</Typography>
              <Slider
                size="small"
                min={1} max={4} step={0.05}
                value={zoom}
                onChange={function(e, value) { setZoom(value); }}
              />
            </Box>
          </>
        )}

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          hidden
          onChange={handleFileSelected}
        />
      </DialogContent>
      <DialogActions>
        {imageSrc ? (
          <>
            <Button onClick={handleBack} disabled={saving}>Back</Button>
            <Button onClick={openFilePicker} disabled={saving}>Choose different</Button>
          </>
        ) : null}
        <Box sx={{ flex: 1 }} />
        <Button onClick={handleClose}>Cancel</Button>
        <Button variant="outlined" disabled={!imageSrc || saving} onClick={handleSave}>
          {saving ? 'Saving…' : 'Save photo'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
