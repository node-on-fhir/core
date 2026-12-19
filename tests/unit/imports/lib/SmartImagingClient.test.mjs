// tests/unit/imports/lib/SmartImagingClient.test.mjs
// Unit tests for core SMART Imaging Access client helpers:
//   - StudyInstanceUID extraction
//   - SmartWadoEndpoint resolution (contained, included, series-level, WADO-RS preference)
//   - WADO-RS URL building
//   - Binary multipart/related; type="application/dicom" parsing
//   - Searchset Bundle normalization (_include=ImagingStudy:endpoint)

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const SmartImagingClient = require('../../../../imports/lib/SmartImagingClient.js');

test('extractStudyUid strips urn:oid: prefix from urn:dicom:uid identifier', () => {
  const study = {
    resourceType: 'ImagingStudy',
    identifier: [{ system: 'urn:dicom:uid', value: 'urn:oid:1.2.840.113619.2.55.3' }]
  };
  assert.equal(SmartImagingClient.extractStudyUid(study), '1.2.840.113619.2.55.3');
});

test('resolveSmartWadoEndpoint resolves external included Endpoint and prefers dicom-wado-rs', () => {
  const study = {
    resourceType: 'ImagingStudy',
    id: 'study-1',
    endpoint: [
      { reference: 'Endpoint/ep-uri' },
      { reference: 'Endpoint/ep-rs' }
    ]
  };
  const endpoints = [
    {
      resourceType: 'Endpoint',
      id: 'ep-uri',
      status: 'active',
      connectionType: { code: 'dicom-wado-uri' },
      address: 'https://pacs.example.org/wado'
    },
    {
      resourceType: 'Endpoint',
      id: 'ep-rs',
      status: 'active',
      name: 'Primary WADO-RS',
      connectionType: { code: 'dicom-wado-rs' },
      address: 'https://pacs.example.org/dicomweb/'
    }
  ];

  const resolved = SmartImagingClient.resolveSmartWadoEndpoint(study, endpoints);
  assert.deepEqual(resolved, {
    id: 'ep-rs',
    name: 'Primary WADO-RS',
    connectionType: 'dicom-wado-rs',
    address: 'https://pacs.example.org/dicomweb'
  });
});

test('resolveSmartWadoEndpoint supports contained #Endpoint and series-level fallback', () => {
  const study = {
    resourceType: 'ImagingStudy',
    id: 'study-contained',
    contained: [{
      resourceType: 'Endpoint',
      id: 'wado-local',
      status: 'active',
      connectionType: { code: 'dicom-wado-rs' },
      address: 'https://dental.example.org/pacs/dicomweb'
    }],
    series: [{
      uid: '1.2.3.4',
      endpoint: [{ reference: '#wado-local' }]
    }]
  };

  const resolved = SmartImagingClient.resolveSmartWadoEndpoint(study, []);
  assert.equal(resolved.connectionType, 'dicom-wado-rs');
  assert.equal(resolved.address, 'https://dental.example.org/pacs/dicomweb');
});

test('buildWadoRsUrls builds study, series, instance, metadata, and frame URLs', () => {
  const urls = SmartImagingClient.buildWadoRsUrls(
    'https://pacs.example.org/dicomweb/',
    'urn:oid:1.2.3',
    '1.2.3.4',
    '1.2.3.4.5'
  );
  assert.equal(urls.study, 'https://pacs.example.org/dicomweb/studies/1.2.3');
  assert.equal(urls.studyMetadata, 'https://pacs.example.org/dicomweb/studies/1.2.3/metadata');
  assert.equal(urls.series, 'https://pacs.example.org/dicomweb/studies/1.2.3/series/1.2.3.4');
  assert.equal(urls.instanceMetadata, 'https://pacs.example.org/dicomweb/studies/1.2.3/series/1.2.3.4/instances/1.2.3.4.5/metadata');
  assert.equal(urls.frames('1,2'), 'https://pacs.example.org/dicomweb/studies/1.2.3/series/1.2.3.4/instances/1.2.3.4.5/frames/1%2C2');
});

test('parseMultipartDicom splits binary multipart/related WADO-RS responses accurately', () => {
  const boundary = 'dicom-boundary-xyz';
  const payload1 = Buffer.from([0x00, 0x01, 0x44, 0x49, 0x43, 0x4d, 0xff]);
  const payload2 = Buffer.from([0x10, 0x20, 0x30, 0x40]);

  const raw = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/dicom\r\n\r\n`),
    payload1,
    Buffer.from(`\r\n--${boundary}\r\nContent-Type: application/dicom; transfer-syntax=1.2.840.10008.1.2.1\r\n\r\n`),
    payload2,
    Buffer.from(`\r\n--${boundary}--\r\n`)
  ]);

  const parts = SmartImagingClient.parseMultipartDicom(
    raw,
    `multipart/related; type="application/dicom"; boundary="${boundary}"`
  );

  assert.equal(parts.length, 2);
  assert.equal(parts[0].headers['content-type'], 'application/dicom');
  assert.ok(parts[0].body.equals(payload1));
  assert.ok(parts[1].body.equals(payload2));
});

test('normalizeDiscoveredStudies pairs ImagingStudy entries with included Endpoints', () => {
  const bundle = {
    resourceType: 'Bundle',
    type: 'searchset',
    entry: [
      {
        resource: {
          resourceType: 'ImagingStudy',
          id: 'is-1',
          description: 'Dental Panoramic',
          started: '2026-12-18T12:00:00Z',
          identifier: [{ system: 'urn:dicom:uid', value: 'urn:oid:2.25.12345' }],
          endpoint: [{ reference: 'Endpoint/pacs-smart-wado-rs' }],
          series: [{ modality: { code: 'PX' } }],
          numberOfSeries: 1,
          numberOfInstances: 1
        }
      },
      {
        resource: {
          resourceType: 'Endpoint',
          id: 'pacs-smart-wado-rs',
          status: 'active',
          connectionType: { code: 'dicom-wado-rs' },
          address: 'https://remote.example.org/pacs/dicomweb'
        }
      }
    ]
  };

  const studies = SmartImagingClient.normalizeDiscoveredStudies(bundle);
  assert.equal(studies.length, 1);
  assert.equal(studies[0].studyInstanceUid, '2.25.12345');
  assert.deepEqual(studies[0].modalities, ['PX']);
  assert.equal(studies[0].wadoEndpoint.address, 'https://remote.example.org/pacs/dicomweb');
});
