// imports/api/dicom/server/smartImagingMethods.js
// Core server-side SMART Imaging Access client methods:
//   - dicom.smartImaging.discoverStudies: queries an external FHIR server for
//     ImagingStudy?_include=ImagingStudy:endpoint using a SMART Bearer token
//   - dicom.smartImaging.fetchStudy: retrieves a study via WADO-RS
//     (multipart/related; type="application/dicom"), stores instances in GridFS,
//     and creates/updates the local FHIR ImagingStudy for viewing across
//     Radiology, Dental, and core DICOM viewers.

import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';
import dcmjs from '@dcmjs-org/dcmjs';
import GridFSManager from '/server/lib/GridFSManager.js';
import outboundUrlGuard from '/server/lib/outboundUrlGuard.js';
import SmartImagingClient from '/imports/lib/SmartImagingClient.js';

const { DicomMessage, DicomMetaDictionary } = dcmjs.data;
const log = (Meteor.Logger ? Meteor.Logger.for('SmartImagingClient') : console);

const MAX_STUDY_BYTES = 250 * 1024 * 1024; // 250 MB safety cap per WADO-RS study pull

async function guardedFetch(url, options) {
  const allowPrivate = get(Meteor, 'settings.private.smartImaging.allowPrivateUrls', false) === true;
  if (allowPrivate) {
    return await fetch(url, options);
  }
  return await outboundUrlGuard.safeFetch(url, options);
}

function parsePart10Metadata(buf) {
  try {
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    const dicomDict = DicomMessage.readFile(ab, { ignoreErrors: true });
    const dataset = DicomMetaDictionary.naturalizeDataset(dicomDict.dict || {});
    const meta = DicomMetaDictionary.naturalizeDataset(dicomDict.meta || {});
    return {
      studyInstanceUid: dataset.StudyInstanceUID || null,
      seriesInstanceUid: dataset.SeriesInstanceUID || null,
      sopInstanceUid: dataset.SOPInstanceUID || null,
      sopClassUid: dataset.SOPClassUID || null,
      modality: dataset.Modality || 'OT',
      studyDate: dataset.StudyDate || null,
      studyDescription: dataset.StudyDescription || null,
      seriesDescription: dataset.SeriesDescription || null,
      seriesNumber: dataset.SeriesNumber != null ? Number(dataset.SeriesNumber) : 1,
      instanceNumber: dataset.InstanceNumber != null ? Number(dataset.InstanceNumber) : 1,
      rows: dataset.Rows != null ? Number(dataset.Rows) : undefined,
      columns: dataset.Columns != null ? Number(dataset.Columns) : undefined,
      bitsAllocated: dataset.BitsAllocated != null ? Number(dataset.BitsAllocated) : undefined,
      transferSyntaxUid: meta.TransferSyntaxUID || null,
      parser: 'dcmjs'
    };
  } catch (err) {
    log.warn('Failed to parse fetched DICOM Part 10 metadata', { error: err.message });
    return { parser: 'dcmjs-error' };
  }
}

function writeBufferToGridFs(filename, buffer, metadata) {
  return new Promise(function(resolve, reject) {
    const uploadStream = GridFSManager.openUploadStream(filename, metadata);
    const fileId = uploadStream.id.toString();
    uploadStream.on('error', reject);
    uploadStream.on('finish', function() { resolve(fileId); });
    uploadStream.end(buffer);
  });
}

// ---------------------------------------------------------------------------
// dicom.smartImaging.discoverStudies
// ---------------------------------------------------------------------------

Meteor.ServerMethods.define('dicom.smartImaging.discoverStudies', {
  allow: 'clinician',
  description: 'Discover ImagingStudies and SmartWadoEndpoints from an external SMART Imaging FHIR server.',
  phi: true,
  requireAuth: true,
  // remotePatientId identifies a patient on the EXTERNAL FHIR server, not a local
  // Patient record, so it cannot be bound to the caller's local set; clinician
  // gate only (outbound query is URL-guarded by guardedFetch). FLAG.
  positionalParams: ['request'],
  schemaObject: {
    type: 'object',
    properties: {
      request: {
        type: 'object',
        properties: {
          fhirBaseUrl: { type: 'string' },
          remotePatientId: { type: 'string' },
          accessToken: { type: 'string' }
        },
        required: ['fhirBaseUrl']
      }
    },
    required: ['request']
  }
}, async function(params, context) {
  const { fhirBaseUrl, remotePatientId, accessToken } = params.request;
  const base = String(fhirBaseUrl).replace(/\/+$/, '');
  const queryParams = new URLSearchParams({ _include: 'ImagingStudy:endpoint' });
  if (remotePatientId) {
    queryParams.set('patient', remotePatientId);
  }
  const url = base + '/ImagingStudy?' + queryParams.toString();

  context.log.info('dicom.smartImaging.discoverStudies', { fhirBaseUrl: base, hasPatient: Boolean(remotePatientId) });

  const headers = { Accept: 'application/fhir+json, application/json' };
  if (accessToken) {
    headers.Authorization = 'Bearer ' + accessToken;
  }

  let response;
  try {
    response = await guardedFetch(url, { method: 'GET', headers: headers });
  } catch (err) {
    throw new Meteor.Error('smart-imaging-fetch-failed', 'Could not reach FHIR server: ' + err.message);
  }

  if (!response.ok) {
    throw new Meteor.Error('smart-imaging-http-error', 'FHIR server returned HTTP ' + response.status);
  }

  const bundle = await response.json();
  const studies = SmartImagingClient.normalizeDiscoveredStudies(bundle);

  return {
    total: studies.length,
    studies: studies
  };
});

// ---------------------------------------------------------------------------
// dicom.smartImaging.fetchStudy
// ---------------------------------------------------------------------------

Meteor.ServerMethods.define('dicom.smartImaging.fetchStudy', {
  allow: 'clinician',
  description: 'Retrieve a DICOM study via SMART Imaging WADO-RS, store instances in GridFS, and index a local ImagingStudy.',
  phi: true,
  requireAuth: true,
  positionalParams: ['request'],
  schemaObject: {
    type: 'object',
    properties: {
      request: {
        type: 'object',
        properties: {
          wadoBaseUrl: { type: 'string' },
          studyInstanceUid: { type: 'string' },
          accessToken: { type: 'string' },
          localPatientId: { type: 'string' }
        },
        required: ['wadoBaseUrl', 'studyInstanceUid', 'localPatientId']
      }
    },
    required: ['request']
  }
}, async function(params, context) {
  const { wadoBaseUrl, studyInstanceUid, accessToken, localPatientId } = params.request;

  // The fetched study is written to GridFS and indexed against this local
  // Patient; bind to it before reaching out to the remote WADO-RS endpoint.
  await Meteor.MethodAccess.requirePatientAccess(context, localPatientId);

  if (!GridFSManager.isInitialized()) {
    throw new Meteor.Error('gridfs-unavailable', 'DICOM GridFS storage is not initialized');
  }

  const urls = SmartImagingClient.buildWadoRsUrls(wadoBaseUrl, studyInstanceUid);
  context.log.info('dicom.smartImaging.fetchStudy', { studyInstanceUid: studyInstanceUid, localPatientId: localPatientId });

  const headers = {
    Accept: 'multipart/related; type="application/dicom"'
  };
  if (accessToken) {
    headers.Authorization = 'Bearer ' + accessToken;
  }

  let response;
  try {
    response = await guardedFetch(urls.study, { method: 'GET', headers: headers });
  } catch (err) {
    throw new Meteor.Error('wado-rs-fetch-failed', 'Could not reach WADO-RS endpoint: ' + err.message);
  }

  if (!response.ok) {
    throw new Meteor.Error('wado-rs-http-error', 'WADO-RS server returned HTTP ' + response.status);
  }

  const arrayBuffer = await response.arrayBuffer();
  if (arrayBuffer.byteLength > MAX_STUDY_BYTES) {
    throw new Meteor.Error('study-too-large', 'Fetched WADO-RS payload exceeds 250 MB limit');
  }

  const contentType = response.headers.get('content-type') || '';
  const parts = SmartImagingClient.parseMultipartDicom(Buffer.from(arrayBuffer), contentType);
  if (parts.length === 0) {
    throw new Meteor.Error('empty-wado-response', 'No DICOM instances found in WADO-RS response');
  }

  const gridfsFileIds = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const parsedMeta = parsePart10Metadata(part.body);
    const filename = (parsedMeta.sopInstanceUid || ('instance-' + (i + 1))) + '.dcm';
    const fileId = await writeBufferToGridFs(filename, part.body, {
      ...parsedMeta,
      userId: context.userId,
      patientId: localPatientId,
      contentType: 'application/dicom',
      originalName: filename,
      sourceWadoUrl: urls.study
    });
    gridfsFileIds.push(fileId);
  }

  // Aggregate into local FHIR ImagingStudy via existing core method
  const result = await Meteor.ServerMethods.invoke(
    'dicom.createOrUpdateImagingStudy',
    {
      gridfsFileIds: gridfsFileIds,
      options: { patientId: localPatientId }
    },
    { userId: context.userId }
  );

  const imagingStudyId = get(result, 'studies.0.imagingStudyId', null);
  log.info('SMART Imaging WADO-RS fetch complete', {
    studyInstanceUid: studyInstanceUid,
    instancesImported: gridfsFileIds.length,
    imagingStudyId: imagingStudyId
  });

  return {
    success: true,
    instancesImported: gridfsFileIds.length,
    imagingStudyId: imagingStudyId,
    studyInstanceUid: studyInstanceUid
  };
});
