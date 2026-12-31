// tests/unit/imports/lib/updateCheck.test.mjs
//
// node --test tests/unit/imports/lib/updateCheck.test.mjs
//
// Pure release-feed evaluation for the self-distribution updater: semver-ish
// comparison + feed → status derivation. The network/startup side lives in
// server/UpdateChecker.js; this layer must stay dependency-free.

import test from 'node:test';
import assert from 'node:assert/strict';
import { compareVersions, evaluateReleaseFeed, downloadUrlForPlatform } from '../../../../imports/lib/updateCheck.js';

test('compareVersions orders semver-ish strings', () => {
  assert.equal(compareVersions('1.0.0', '0.9.9'), 1);
  assert.equal(compareVersions('0.9.0', '0.10.0'), -1);
  assert.equal(compareVersions('1.2.3', '1.2.3'), 0);
  assert.equal(compareVersions('1.2', '1.2.0'), 0);
  assert.equal(compareVersions('v1.3.0', '1.2.9'), 1);   // tolerant of v-prefix
  assert.equal(compareVersions('garbage', '1.0.0'), -1); // unparseable sorts lowest
});

test('evaluateReleaseFeed reports an available update', () => {
  const feed = {
    updatedAt: '2026-07-31',
    products: {
      'chronicle-desktop': {
        latest: '0.9.1',
        released: '2026-07-31',
        notes: 'SMART connect to Epic.',
        downloadUrl: 'https://orbital.healthcare/downloads/chronicle-0.9.1.dmg'
      }
    }
  };
  const status = evaluateReleaseFeed(feed, 'chronicle-desktop', '0.9.0');
  assert.equal(status.updateAvailable, true);
  assert.equal(status.latest, '0.9.1');
  assert.equal(status.current, '0.9.0');
  assert.equal(status.notes, 'SMART connect to Epic.');
  assert.equal(status.downloadUrl, 'https://orbital.healthcare/downloads/chronicle-0.9.1.dmg');
});

test('evaluateReleaseFeed reports up-to-date when current >= latest', () => {
  const feed = { products: { app: { latest: '1.0.0' } } };
  assert.equal(evaluateReleaseFeed(feed, 'app', '1.0.0').updateAvailable, false);
  assert.equal(evaluateReleaseFeed(feed, 'app', '1.1.0').updateAvailable, false);
});

test('evaluateReleaseFeed degrades gracefully on bad input', () => {
  assert.equal(evaluateReleaseFeed(null, 'app', '1.0.0').updateAvailable, false);
  assert.equal(evaluateReleaseFeed({}, 'app', '1.0.0').updateAvailable, false);
  assert.equal(evaluateReleaseFeed({ products: {} }, 'app', '1.0.0').updateAvailable, false);
  // unknown current version → never nag
  const feed = { products: { app: { latest: '2.0.0' } } };
  assert.equal(evaluateReleaseFeed(feed, 'app', '').updateAvailable, false);
  assert.equal(evaluateReleaseFeed(feed, 'app', null).updateAvailable, false);
});

const TWO_PLATFORM_FEED = {
  products: {
    'chronicle-desktop': {
      latest: '1.2.0',
      downloadUrl: 'https://downloads.example.org/Chronicle-1.2.0-arm64.dmg',
      downloads: {
        'darwin-arm64': 'https://downloads.example.org/Chronicle-1.2.0-arm64.dmg',
        'win32-x64': 'https://downloads.example.org/Chronicle-1.2.0-x64.exe'
      }
    }
  }
};

test('evaluateReleaseFeed offers the installer for the running platform', () => {
  const windows = evaluateReleaseFeed(TWO_PLATFORM_FEED, 'chronicle-desktop', '1.0.0', 'win32-x64');
  assert.equal(windows.updateAvailable, true);
  assert.equal(windows.downloadUrl, 'https://downloads.example.org/Chronicle-1.2.0-x64.exe');

  const mac = evaluateReleaseFeed(TWO_PLATFORM_FEED, 'chronicle-desktop', '1.0.0', 'darwin-arm64');
  assert.equal(mac.downloadUrl, 'https://downloads.example.org/Chronicle-1.2.0-arm64.dmg');
  assert.deepEqual(mac.downloads, TWO_PLATFORM_FEED.products['chronicle-desktop'].downloads);
});

test('a platform the feed does not list falls back to the general download', () => {
  const general = 'https://downloads.example.org/Chronicle-1.2.0-arm64.dmg';
  for (const platformKey of ['linux-x64', 'win32-arm64', '', undefined, null, 7, 'constructor', 'toString']) {
    assert.equal(evaluateReleaseFeed(TWO_PLATFORM_FEED, 'chronicle-desktop', '1.0.0', platformKey).downloadUrl, general, String(platformKey));
  }
});

test('downloadUrlForPlatform tolerates a feed with odd shapes', () => {
  assert.equal(downloadUrlForPlatform(null, 'win32-x64'), '');
  assert.equal(downloadUrlForPlatform({}, 'win32-x64'), '');
  assert.equal(downloadUrlForPlatform({ downloads: 'nope', downloadUrl: 'https://x.example/a' }, 'win32-x64'), 'https://x.example/a');
  assert.equal(downloadUrlForPlatform({ downloads: { 'win32-x64': 42 }, downloadUrl: 'https://x.example/a' }, 'win32-x64'), 'https://x.example/a');
  assert.equal(downloadUrlForPlatform({ downloads: { 'win32-x64': '' }, downloadUrl: 7 }, 'win32-x64'), '');
});
