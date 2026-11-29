// imports/ui/profile/PortraitGenerateTab.jsx
//
// Prompt → one candidate illustration. Nothing is saved here: accepting a
// candidate hands it to the dialog's crop step. The server composes the house
// style and package fragments; this tab only sends the person's own words
// (and, when the deployment allows it, an optional reference photo).

import React, { useState, useRef } from 'react';
import { Meteor } from 'meteor/meteor';
import { Box, Button, TextField, Typography, CircularProgress, Alert } from '@mui/material';
import {
  MAX_FILE_BYTES, readFileAsDataUrl, downscaleToAttachment, attachmentToDataUrl
} from './portraitImage.js';

const REFERENCE_MAX_EDGE = 1024;

export default function PortraitGenerateTab({ patientId, status, onAccept, onError }) {
  const [prompt, setPrompt] = useState('');
  const [candidate, setCandidate] = useState(null);
  const [generating, setGenerating] = useState(false);
  // Optional photo of the person, only offered when status.allowReferencePhoto.
  const [reference, setReference] = useState(null);
  const referenceInputRef = useRef(null);

  async function handleReferenceSelected(event) {
    const file = event.target.files && event.target.files[0];
    if (!file) { return; }
    if (!file.type.startsWith('image/')) {
      onError('Please choose an image file.');
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      onError('Photo must be 5 MB or smaller.');
      return;
    }
    try {
      onError('');
      setReference(await downscaleToAttachment(await readFileAsDataUrl(file), REFERENCE_MAX_EDGE));
    } catch (err) {
      onError('That photo could not be read.');
    }
  }

  async function handleGenerate() {
    setGenerating(true);
    onError('');
    try {
      const params = { patientId: patientId, prompt: prompt };
      if (reference) { params.referenceImage = reference; }
      const result = await Meteor.rpc('imageGeneration.generatePortrait', params);
      // Remember whether this candidate was made from a photo.
      setCandidate({ ...result, restyled: Boolean(reference) });
    } catch (err) {
      onError(err.reason || err.message || 'Generation failed. Try again.');
    } finally {
      setGenerating(false);
    }
  }

  function handleUse() {
    onAccept({
      imageSrc: attachmentToDataUrl({ contentType: candidate.contentType, data: candidate.data }),
      source: candidate.restyled ? 'restyled' : 'generated',
      prompt: prompt,
      provider: candidate.provider || '',
      model: candidate.model || '',
      contributors: candidate.contributors || [],
      role: candidate.role || ''
    });
  }

  if (!status.hasKey) {
    return (
      <Alert severity="info">
        Add a Google API key to your saved API keys to generate portraits. Generation runs on your own Google account.
      </Alert>
    );
  }

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <TextField
        id="portraitPromptInput"
        label="Describe the portrait"
        placeholder="Weathered face, red bandana, grinning"
        value={prompt}
        onChange={function(event) { setPrompt(event.target.value); }}
        multiline
        minRows={2}
        inputProps={{ maxLength: 600 }}
        disabled={generating}
        fullWidth
        sx={{ mt: 1 }}
      />
      {status.houseStyleName ? (
        <Typography variant="caption" color="text.secondary">Style: {status.houseStyleName}</Typography>
      ) : null}

      {status.allowReferencePhoto ? (
        <Box>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <Button
              id="portraitReferenceButton"
              size="small"
              variant="outlined"
              disabled={generating}
              onClick={function() { if (referenceInputRef.current) { referenceInputRef.current.click(); } }}
            >
              {reference ? 'Change photo' : 'Add a photo of yourself'}
            </Button>
            {reference ? (
              <Button size="small" disabled={generating} onClick={function() { setReference(null); }}>Remove</Button>
            ) : null}
          </Box>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
            Your photo is sent to Google under your own API key.
          </Typography>
          <input
            ref={referenceInputRef}
            type="file"
            accept="image/*"
            hidden
            onChange={handleReferenceSelected}
          />
        </Box>
      ) : null}

      <Box sx={{
        height: 180, display: 'flex', alignItems: 'center', justifyContent: 'center',
        border: '1px dashed', borderColor: 'divider', borderRadius: 2, overflow: 'hidden'
      }}>
        {generating ? <CircularProgress size={24} /> : null}
        {!generating && candidate ? (
          <Box
            component="img"
            alt="Generated portrait candidate"
            src={attachmentToDataUrl({ contentType: candidate.contentType, data: candidate.data })}
            sx={{ height: '100%', objectFit: 'contain' }}
          />
        ) : null}
        {!generating && !candidate ? (
          <Typography variant="body2" color="text.secondary">Your illustration appears here.</Typography>
        ) : null}
      </Box>

      <Box sx={{ display: 'flex', gap: 1, justifyContent: 'flex-end' }}>
        <Button id="portraitGenerateButton" variant="outlined" disabled={generating || !patientId} onClick={handleGenerate}>
          {generating ? 'Generating…' : (candidate ? 'Try again' : 'Generate')}
        </Button>
        <Button id="portraitUseButton" variant="contained" disabled={generating || !candidate} onClick={handleUse}>
          Use this
        </Button>
      </Box>
    </Box>
  );
}
