// npmPackages/provider-directory/tests/directoryManifest.test.mjs
// Run from the repo root: node --test npmPackages/provider-directory/tests/directoryManifest.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseManifestFileName, isDownloadedFileFor } from '../lib/directoryManifest.mjs';

test('reads the numbered file names CMS publishes now (no date in the name)', function() {
  assert.deepEqual(parseManifestFileName('01-Organization.ndjson'), { resourceName: 'Organization', releaseDate: null });
  assert.deepEqual(parseManifestFileName('08-OrganizationAffiliation.ndjson'), { resourceName: 'OrganizationAffiliation', releaseDate: null });
  assert.deepEqual(parseManifestFileName('04-HealthcareService.ndjson'), { resourceName: 'HealthcareService', releaseDate: null });
});

test('still reads the dated file names CMS published before', function() {
  assert.deepEqual(parseManifestFileName('Practitioner_2026-05-07_2128.ndjson'), { resourceName: 'Practitioner', releaseDate: '2026-05-07' });
  assert.deepEqual(parseManifestFileName('PractitionerRole_2026-05-07_2128.ndjson'), { resourceName: 'PractitionerRole', releaseDate: '2026-05-07' });
});

test('accepts the compressed name of either form', function() {
  assert.deepEqual(parseManifestFileName('03-Endpoint.ndjson.zst'), { resourceName: 'Endpoint', releaseDate: null });
  assert.deepEqual(parseManifestFileName('Endpoint_2026-05-07_2128.ndjson.zst'), { resourceName: 'Endpoint', releaseDate: '2026-05-07' });
});

test('returns null for anything else', function() {
  for (const name of ['', null, undefined, 42, 'manifest.json', 'README.md', 'Organization.ndjson', '01-.ndjson',
    '01-Organization.json', '../01-Organization.ndjson', '01-Org/anization.ndjson', 'release.json']) {
    assert.equal(parseManifestFileName(name), null, String(name));
  }
});

test('isDownloadedFileFor matches only compressed files of exactly that resource', function() {
  assert.equal(isDownloadedFileFor('06-Practitioner.ndjson.zst', 'Practitioner'), true);
  assert.equal(isDownloadedFileFor('07-PractitionerRole.ndjson.zst', 'Practitioner'), false);
  assert.equal(isDownloadedFileFor('Practitioner_2026-05-07_2128.ndjson.zst', 'Practitioner'), true);
  assert.equal(isDownloadedFileFor('PractitionerRole_2026-05-07_2128.ndjson.zst', 'Practitioner'), false);
  assert.equal(isDownloadedFileFor('01-Organization.ndjson.zst', 'OrganizationAffiliation'), false);
  assert.equal(isDownloadedFileFor('06-Practitioner.ndjson', 'Practitioner'), false);
  assert.equal(isDownloadedFileFor('release.json', 'Practitioner'), false);
});
