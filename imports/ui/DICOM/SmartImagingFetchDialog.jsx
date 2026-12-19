// imports/ui/DICOM/SmartImagingFetchDialog.jsx
// Reusable core dialog for client-side SMART Imaging Access:
//   1. Discovers remote ImagingStudies + SmartWadoEndpoints (dicom-wado-rs)
//      via dicom.smartImaging.discoverStudies
//   2. Fetches a selected study over WADO-RS (multipart/related; type="application/dicom")
//      into Honeycomb's GridFS + ImagingStudies collection via dicom.smartImaging.fetchStudy
// Usable from Radiology, Dental, PACIO, or core DICOM pages.

import React, { useState } from 'react';
import { Meteor } from 'meteor/meteor';
import { Session } from 'meteor/session';
import {
  Dialog, DialogTitle, DialogContent, DialogActions, Button, TextField,
  Stack, Alert, Typography, Chip, Table, TableHead, TableBody, TableRow,
  TableCell, TableContainer, CircularProgress, Box
} from '@mui/material';

export function SmartImagingFetchDialog(props) {
  const open = Boolean(props.open);
  const onClose = props.onClose || function() {};
  const onImported = props.onImported;
  const localPatientId = props.localPatientId || Session.get('selectedPatientId') || '';

  const [fhirBaseUrl, setFhirBaseUrl] = useState('');
  const [remotePatientId, setRemotePatientId] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [studies, setStudies] = useState([]);
  const [discovering, setDiscovering] = useState(false);
  const [fetchingUid, setFetchingUid] = useState(null);
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  async function handleDiscover() {
    if (!fhirBaseUrl.trim()) return;
    setDiscovering(true);
    setError('');
    setSuccessMsg('');
    setStudies([]);
    try {
      const result = await Meteor.rpc('dicom.smartImaging.discoverStudies', {
        request: {
          fhirBaseUrl: fhirBaseUrl.trim(),
          remotePatientId: remotePatientId.trim() || undefined,
          accessToken: accessToken.trim() || undefined
        }
      });
      setStudies(result.studies || []);
      if (!result.studies || result.studies.length === 0) {
        setSuccessMsg('No ImagingStudies returned by the remote server.');
      }
    } catch (err) {
      setError(err.reason || err.message || 'Discovery failed');
    } finally {
      setDiscovering(false);
    }
  }

  async function handleFetchStudy(study) {
    if (!study || !study.wadoEndpoint || !study.studyInstanceUid) return;
    if (!localPatientId) {
      setError('Select a local patient first before importing an external study.');
      return;
    }
    setFetchingUid(study.studyInstanceUid);
    setError('');
    setSuccessMsg('');
    try {
      const result = await Meteor.rpc('dicom.smartImaging.fetchStudy', {
        request: {
          wadoBaseUrl: study.wadoEndpoint.address,
          studyInstanceUid: study.studyInstanceUid,
          accessToken: accessToken.trim() || undefined,
          localPatientId: localPatientId
        }
      });
      setSuccessMsg('Imported ' + result.instancesImported + ' DICOM instance(s) into local archive.');
      if (onImported) onImported(result);
    } catch (err) {
      setError(err.reason || err.message || 'WADO-RS fetch failed');
    } finally {
      setFetchingUid(null);
    }
  }

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="md" id="smartImagingFetchDialog">
      <DialogTitle>Fetch External SMART Imaging (WADO-RS)</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ mt: 1 }}>
          <Typography variant="body2" color="text.secondary">
            Query an external SMART Imaging Access FHIR server (<code>ImagingStudy?_include=ImagingStudy:endpoint</code>),
            resolve its <code>dicom-wado-rs</code> Endpoint, and pull diagnostic DICOM instances into Honeycomb.
          </Typography>

          {error && <Alert severity="error">{error}</Alert>}
          {successMsg && <Alert severity="success">{successMsg}</Alert>}

          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
            <TextField
              id="smartImagingFhirBaseInput"
              size="small"
              fullWidth
              label="Remote FHIR Base URL"
              placeholder="https://imaging.example.org/fhir"
              value={fhirBaseUrl}
              onChange={function(e) { setFhirBaseUrl(e.target.value); }}
            />
            <TextField
              id="smartImagingRemotePatientInput"
              size="small"
              label="Remote Patient ID (optional)"
              placeholder="e.g. patient-123"
              value={remotePatientId}
              onChange={function(e) { setRemotePatientId(e.target.value); }}
              sx={{ minWidth: 210 }}
            />
          </Stack>

          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} alignItems="center">
            <TextField
              id="smartImagingBearerTokenInput"
              size="small"
              fullWidth
              type="password"
              label="SMART Access Token (Bearer, optional for open sandboxes)"
              value={accessToken}
              onChange={function(e) { setAccessToken(e.target.value); }}
            />
            <Button
              id="discoverSmartImagingButton"
              variant="contained"
              disabled={discovering || !fhirBaseUrl.trim()}
              onClick={handleDiscover}
              sx={{ flexShrink: 0 }}
            >
              {discovering ? <CircularProgress size={18} color="inherit" /> : 'Discover Studies'}
            </Button>
          </Stack>

          {studies.length > 0 && (
            <TableContainer sx={{ maxHeight: 320 }}>
              <Table size="small" stickyHeader>
                <TableHead>
                  <TableRow>
                    <TableCell>Study</TableCell>
                    <TableCell>Modalities</TableCell>
                    <TableCell>Date</TableCell>
                    <TableCell>WADO-RS Endpoint</TableCell>
                    <TableCell align="right">Action</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {studies.map(function(study) {
                    const hasWado = Boolean(study.wadoEndpoint && study.studyInstanceUid);
                    const isFetching = fetchingUid === study.studyInstanceUid;
                    return (
                      <TableRow key={study.id || study.studyInstanceUid} hover>
                        <TableCell>
                          <Typography variant="body2" fontWeight={500}>{study.description}</Typography>
                          <Typography variant="caption" color="text.secondary">{study.studyInstanceUid || 'No Study UID'}</Typography>
                        </TableCell>
                        <TableCell>
                          <Stack direction="row" spacing={0.5}>
                            {(study.modalities || []).map(function(m) {
                              return <Chip key={m} size="small" label={m} variant="outlined" />;
                            })}
                          </Stack>
                        </TableCell>
                        <TableCell>{String(study.started || '—').slice(0, 10)}</TableCell>
                        <TableCell>
                          {study.wadoEndpoint ? (
                            <Box>
                              <Chip size="small" color="success" variant="outlined" label={study.wadoEndpoint.connectionType} />
                              <Typography variant="caption" color="text.secondary" display="block" noWrap sx={{ maxWidth: 220 }}>
                                {study.wadoEndpoint.address}
                              </Typography>
                            </Box>
                          ) : (
                            <Chip size="small" label="No WADO Endpoint" variant="outlined" />
                          )}
                        </TableCell>
                        <TableCell align="right">
                          <Button
                            size="small"
                            variant="contained"
                            disabled={!hasWado || Boolean(fetchingUid)}
                            onClick={function() { handleFetchStudy(study); }}
                          >
                            {isFetching ? 'Fetching…' : 'Import'}
                          </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </TableContainer>
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
    </Dialog>
  );
}

export default SmartImagingFetchDialog;
