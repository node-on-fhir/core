// tests/unit/server/lib/portraitHistory.test.mjs
//
// Run: node --test tests/unit/server/lib/portraitHistory.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import portraitHistoryModule from '../../../../server/lib/portraitHistory.js';
const {
  buildPortraitDocumentReference, stripPortraitData, readPortraitProvenance,
  portraitHistoryQuery, portraitPatientMongoId, PORTRAIT_TYPE_CODE
} = portraitHistoryModule;

const patient = { _id: 'mongo1', id: 'fhir1', name: [{ given: ['Ada'], family: 'Reyes' }] };
const now = new Date('2026-11-29T08:00:00Z');

test('builds a DocumentReference with the original image and provenance', function() {
  const doc = buildPortraitDocumentReference({
    id: 'doc1', patient, userId: 'user1', userDisplay: 'ada',
    attachment: { contentType: 'image/jpeg', data: 'THUMB' },
    portrait: {
      source: 'generated', original: { contentType: 'image/jpeg', data: 'ORIGINAL' },
      prompt: 'red bandana', provider: 'fake', model: 'm1', contributors: ['moonbase'], role: 'Hydroponics lead'
    },
    houseStyleName: 'Lunar Americana', now
  });
  assert.equal(doc.resourceType, 'DocumentReference');
  assert.equal(doc._id, 'doc1');
  assert.equal(doc.id, 'doc1');
  assert.equal(doc.status, 'current');
  assert.equal(doc.type.coding[0].code, PORTRAIT_TYPE_CODE);
  assert.equal(doc.subject.reference, 'Patient/fhir1');
  assert.equal(doc.subject.display, 'Ada Reyes');
  assert.equal(portraitPatientMongoId(doc), 'mongo1');
  assert.equal(doc.date, '2026-11-29T08:00:00.000Z');
  assert.equal(doc.description, 'red bandana');
  assert.equal(doc.content[0].attachment.data, 'ORIGINAL');
  assert.deepEqual(readPortraitProvenance(doc), {
    source: 'generated', provider: 'fake', model: 'm1',
    houseStyleName: 'Lunar Americana', contributors: 'moonbase', role: 'Hydroponics lead'
  });
});

test('falls back to the thumbnail when no original is supplied, and to upload as the source', function() {
  const doc = buildPortraitDocumentReference({
    id: 'doc2', patient, userId: 'user1',
    attachment: { contentType: 'image/jpeg', data: 'THUMB' }, portrait: null, now
  });
  assert.equal(doc.content[0].attachment.data, 'THUMB');
  assert.equal(readPortraitProvenance(doc).source, 'upload');
  assert.equal(doc.description, undefined);
});

test('unknown source becomes upload; long strings are capped', function() {
  const doc = buildPortraitDocumentReference({
    id: 'doc3', patient, userId: 'u',
    attachment: { contentType: 'image/jpeg', data: 'T' },
    portrait: { source: 'hacked', prompt: 'p'.repeat(2000), role: 'r'.repeat(500) }, now
  });
  assert.equal(readPortraitProvenance(doc).source, 'upload');
  assert.equal(doc.description.length, 600);
  assert.equal(readPortraitProvenance(doc).role.length, 120);
});

test('patient without a FHIR id is referenced by its _id', function() {
  const doc = buildPortraitDocumentReference({
    id: 'doc4', patient: { _id: 'onlyMongo' }, userId: 'u',
    attachment: { contentType: 'image/jpeg', data: 'T' }, now
  });
  assert.equal(doc.subject.reference, 'Patient/onlyMongo');
  assert.deepEqual(portraitHistoryQuery({ _id: 'onlyMongo' }), {
    'subject.identifier.value': 'onlyMongo', 'type.coding.code': PORTRAIT_TYPE_CODE
  });
});

test('history is keyed on the MongoDB _id, never the FHIR id', function() {
  assert.deepEqual(portraitHistoryQuery(patient), {
    'subject.identifier.value': 'mongo1', 'type.coding.code': PORTRAIT_TYPE_CODE
  });
  assert.equal(portraitPatientMongoId({ subject: { reference: 'Patient/fhir1' } }), '');
  assert.equal(portraitPatientMongoId({ subject: { identifier: { system: 'other', value: 'x' } } }), '');
});

test('stripPortraitData removes image bytes without mutating the input', function() {
  const doc = buildPortraitDocumentReference({
    id: 'doc5', patient, userId: 'u', attachment: { contentType: 'image/jpeg', data: 'T' }, now
  });
  const stripped = stripPortraitData(doc);
  assert.equal(stripped.content[0].attachment.data, undefined);
  assert.equal(stripped.content[0].attachment.contentType, 'image/jpeg');
  assert.equal(doc.content[0].attachment.data, 'T');
});
