// imports/ui/profile/QrIntakeDialog.jsx
//
// Patient QR Code dialog supporting 3 modes:
//   1. SMART Health Link (shlink:/) — quantum-durable AES-256-GCM encrypted link
//      carrying a PQC-signed (ML-DSA) or RS256 SMART Health Card in a compact ~160B QR
//   2. SMART Health Card (shc:/) — offline numeric-mode QR(s) with PQC QR capacity
//      warning when signature/payload exceeds single-QR comfort ceiling
//   3. Intake URL — direct /baseR4/Patient/:id QR for front-desk scanning

import React, { useState, useEffect } from 'react';
import { Meteor } from 'meteor/meteor';
import {
  Dialog, DialogTitle, DialogContent, DialogActions, Button, Box, Typography,
  Tabs, Tab, Stack, Chip, Alert, CircularProgress
} from '@mui/material';
import QRCode from 'qrcode';
import { MonoCopyValue } from './ProfilePrimitives.jsx';

export default function QrIntakeDialog({ open, onClose, patientId }) {
  const [mode, setMode] = useState('shlink'); // 'shlink' | 'shc' | 'intake'
  const [dataUrl, setDataUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // SMART Health Link state
  const [shlResult, setShlResult] = useState(null);

  // SMART Health Card state
  const [shcResult, setShcResult] = useState(null);
  const [shcChunkIndex, setShcChunkIndex] = useState(0);

  // Reset cached artifacts when switching patients or reopening
  useEffect(function() {
    if (!open) return;
    setError('');
    setShlResult(null);
    setShcResult(null);
    setShcChunkIndex(0);
  }, [open, patientId]);

  // Render QR code whenever active payload changes
  useEffect(function() {
    if (!open || !patientId) return;

    let payload = '';
    if (mode === 'intake') {
      payload = `${window.location.origin}/baseR4/Patient/${patientId}`;
    } else if (mode === 'shlink' && shlResult && shlResult.shlinkUri) {
      payload = shlResult.shlinkUri;
    } else if (mode === 'shc' && shcResult && Array.isArray(shcResult.shcUris)) {
      payload = shcResult.shcUris[shcChunkIndex] || '';
    }

    if (!payload) {
      setDataUrl('');
      return;
    }

    QRCode.toDataURL(payload, { width: 260, margin: 1, errorCorrectionLevel: 'L' })
      .then(setDataUrl)
      .catch(function(err) {
        console.warn('[QrIntakeDialog] QR generation failed:', err.message);
        setError('QR code could not be rendered: ' + err.message);
      });
  }, [open, patientId, mode, shlResult, shcResult, shcChunkIndex]);

  async function handleGenerateShl() {
    if (!patientId) return;
    setBusy(true);
    setError('');
    try {
      const res = await Meteor.rpc('smartHealth.createLink', {
        options: {
          patientId: patientId,
          expiresInHours: 24,
          includeSignedCard: true
        }
      });
      setShlResult(res);
    } catch (err) {
      setError(err.reason || err.message || 'Failed to generate SMART Health Link');
    } finally {
      setBusy(false);
    }
  }

  async function handleRevokeShl() {
    if (!shlResult || !shlResult.shlId) return;
    setBusy(true);
    setError('');
    try {
      await Meteor.rpc('smartHealth.revokeLink', { shlId: shlResult.shlId });
      setShlResult(null);
    } catch (err) {
      setError(err.reason || err.message || 'Failed to revoke link');
    } finally {
      setBusy(false);
    }
  }

  async function handleGenerateShc() {
    if (!patientId) return;
    setBusy(true);
    setError('');
    try {
      const res = await Meteor.rpc('smartHealth.createCard', {
        options: { patientId: patientId }
      });
      setShcResult(res);
      setShcChunkIndex(0);
    } catch (err) {
      setError(err.reason || err.message || 'Failed to generate SMART Health Card');
    } finally {
      setBusy(false);
    }
  }

  // Auto-generate SHL on first open of the SHL tab
  useEffect(function() {
    if (open && patientId && mode === 'shlink' && !shlResult && !busy && !error) {
      handleGenerateShl();
    }
    if (open && patientId && mode === 'shc' && !shcResult && !busy && !error) {
      handleGenerateShc();
    }
  }, [open, patientId, mode]);

  const shcChunks = (shcResult && shcResult.shcUris) || [];

  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth id="qrIntakeDialog">
      <DialogTitle sx={{ pb: 0, fontSize: 16 }}>Patient QR &amp; SMART Health Share</DialogTitle>
      <Box sx={{ borderBottom: 1, borderColor: 'divider', px: 2 }}>
        <Tabs
          value={mode}
          onChange={function(e, val) { setError(''); setMode(val); }}
          variant="fullWidth"
        >
          <Tab value="shlink" label="SMART Health Link" />
          <Tab value="shc" label="SMART Health Card" />
          <Tab value="intake" label="Intake URL" />
        </Tabs>
      </Box>

      <DialogContent sx={{ textAlign: 'center', pt: 2 }}>
        {error && <Alert severity="error" sx={{ mb: 2, textAlign: 'left' }}>{error}</Alert>}

        {busy ? (
          <Box sx={{ py: 5 }}>
            <CircularProgress size={32} />
            <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
              {mode === 'shlink' ? 'Encrypting SMART Health Link (AES-256-GCM)…' : 'Signing SMART Health Card…'}
            </Typography>
          </Box>
        ) : (
          <>
            {dataUrl && (
              // QR quiet zone must stay white in every theme or scanners fail
              <Box
                component="img"
                src={dataUrl}
                alt="Patient SMART QR code"
                sx={{ width: 260, height: 260, borderRadius: 1, bgcolor: '#ffffff', p: 1 }}
              />
            )}

            {mode === 'shlink' && shlResult && (
              <Stack spacing={1} alignItems="center" sx={{ mt: 1.5 }}>
                <Stack direction="row" spacing={0.75} flexWrap="wrap" justifyContent="center" useFlexGap>
                  <Chip size="small" color="success" variant="outlined" label="AES-256-GCM (Quantum-Durable)" />
                  <Chip size="small" variant="outlined" label={'Sig: ' + shlResult.signingAlgorithm} />
                  <Chip size="small" variant="outlined" label={'QR: ' + shlResult.shlinkUri.length + ' B'} />
                </Stack>
                <Typography variant="caption" color="text.secondary">
                  Scan with any SMART Health Link viewer. Decryption key lives only in this QR — never stored on the server.
                </Typography>
                <Box sx={{ width: '100%', maxWidth: 420 }}>
                  <MonoCopyValue value={shlResult.shlinkUri} prefix="SHL" />
                </Box>
                <Button size="small" color="error" variant="text" onClick={handleRevokeShl}>
                  Revoke Link
                </Button>
              </Stack>
            )}

            {mode === 'shc' && shcResult && (
              <Stack spacing={1} alignItems="center" sx={{ mt: 1.5 }}>
                <Stack direction="row" spacing={0.75} flexWrap="wrap" justifyContent="center" useFlexGap>
                  <Chip size="small" variant="outlined" label={'Sig: ' + shcResult.signingAlgorithm} />
                  <Chip size="small" variant="outlined" label={'JWS: ' + shcResult.qrAssessment.byteLength + ' B'} />
                  <Chip size="small" variant="outlined" label={shcChunks.length + ' QR chunk(s)'} />
                </Stack>

                {shcResult.qrAssessment && shcResult.qrAssessment.recommendedTransport === 'shlink' && (
                  <Alert
                    severity="warning"
                    sx={{ textAlign: 'left', width: '100%' }}
                    action={
                      <Button size="small" color="inherit" onClick={function() { setMode('shlink'); }}>
                        Use SHL
                      </Button>
                    }
                  >
                    {shcResult.qrAssessment.reason}
                  </Alert>
                )}

                {shcChunks.length > 1 && (
                  <Stack direction="row" spacing={1} alignItems="center">
                    <Button
                      size="small"
                      disabled={shcChunkIndex === 0}
                      onClick={function() { setShcChunkIndex(function(i) { return Math.max(0, i - 1); }); }}
                    >
                      Prev
                    </Button>
                    <Typography variant="caption">
                      Chunk {shcChunkIndex + 1} of {shcChunks.length}
                    </Typography>
                    <Button
                      size="small"
                      disabled={shcChunkIndex >= shcChunks.length - 1}
                      onClick={function() { setShcChunkIndex(function(i) { return Math.min(shcChunks.length - 1, i + 1); }); }}
                    >
                      Next
                    </Button>
                  </Stack>
                )}
              </Stack>
            )}

            {mode === 'intake' && (
              <Box sx={{ mt: 1 }}>
                <Typography variant="body2" color="text.secondary">
                  Scan to open this patient record.
                </Typography>
                <Box sx={{ mt: 0.5 }}>
                  <MonoCopyValue value={patientId} prefix="Patient" />
                </Box>
              </Box>
            )}
          </>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
    </Dialog>
  );
}
