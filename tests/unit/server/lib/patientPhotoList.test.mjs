// tests/unit/server/lib/patientPhotoList.test.mjs
//
// Run: node --test tests/unit/server/lib/patientPhotoList.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import patientPhotoListModule from '../../../../server/lib/patientPhotoList.js';
const { buildPhotoList, isKeepablePhotoUrl, MAX_PAST_PHOTO_URLS } = patientPhotoListModule;

test('the new photo is first; the previous url photo becomes a past entry', function() {
  const out = buildPhotoList(
    { contentType: 'image/png', url: 'https://example.org/new.png' },
    [{ contentType: 'image/jpeg', url: 'https://example.org/old.jpg' }]
  );
  assert.deepEqual(out, [
    { contentType: 'image/png', url: 'https://example.org/new.png' },
    { contentType: 'image/jpeg', url: 'https://example.org/old.jpg' }
  ]);
});

test('past entries keep their order (most recent first) and carry no image bytes', function() {
  const out = buildPhotoList(
    { contentType: 'image/jpeg', data: 'THUMB' },
    [
      { contentType: 'image/jpeg', url: 'https://example.org/b.jpg', data: 'BYTES' },
      { url: 'https://example.org/a.jpg' }
    ]
  );
  assert.deepEqual(out, [
    { contentType: 'image/jpeg', data: 'THUMB' },
    { contentType: 'image/jpeg', url: 'https://example.org/b.jpg' },
    { url: 'https://example.org/a.jpg' }
  ]);
});

test('a data-only previous photo is not kept in the list (its history is the portrait DocumentReference)', function() {
  const out = buildPhotoList({ url: 'https://example.org/new.png' }, [{ contentType: 'image/jpeg', data: 'BYTES' }]);
  assert.deepEqual(out, [{ url: 'https://example.org/new.png' }]);
});

test('choosing a past url again moves it to the front without duplicating it', function() {
  const out = buildPhotoList(
    { url: 'https://example.org/a.jpg' },
    [{ url: 'https://example.org/b.jpg' }, { url: 'https://example.org/a.jpg' }, { url: 'https://example.org/b.jpg' }]
  );
  assert.deepEqual(out, [{ url: 'https://example.org/a.jpg' }, { url: 'https://example.org/b.jpg' }]);
});

test('past entries are capped', function() {
  const existing = [];
  for (let i = 0; i < MAX_PAST_PHOTO_URLS + 5; i++) { existing.push({ url: 'https://example.org/' + i + '.jpg' }); }
  const out = buildPhotoList({ url: 'https://example.org/new.png' }, existing);
  assert.equal(out.length, 1 + MAX_PAST_PHOTO_URLS);
  assert.equal(out[1].url, 'https://example.org/0.jpg');
});

test('only http(s) and site-relative urls are kept', function() {
  assert.equal(isKeepablePhotoUrl('https://example.org/a.jpg'), true);
  assert.equal(isKeepablePhotoUrl('http://example.org/a.jpg'), true);
  assert.equal(isKeepablePhotoUrl('/images/a.jpg'), true);
  assert.equal(isKeepablePhotoUrl('//example.org/a.jpg'), false);
  assert.equal(isKeepablePhotoUrl('javascript:alert(1)'), false);
  assert.equal(isKeepablePhotoUrl('data:image/png;base64,AAAA'), false);
  assert.equal(isKeepablePhotoUrl(''), false);
  assert.equal(isKeepablePhotoUrl(null), false);
  assert.equal(isKeepablePhotoUrl('https://example.org/' + 'a'.repeat(3000)), false);
  const out = buildPhotoList({ url: 'https://example.org/new.png' }, [{ url: 'javascript:alert(1)' }, null, 'nope', { url: 7 }]);
  assert.deepEqual(out, [{ url: 'https://example.org/new.png' }]);
});

test('a missing existing list gives just the new photo', function() {
  assert.deepEqual(buildPhotoList({ contentType: 'image/jpeg', data: 'T' }, undefined), [{ contentType: 'image/jpeg', data: 'T' }]);
});
