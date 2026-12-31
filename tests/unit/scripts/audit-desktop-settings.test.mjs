// tests/unit/scripts/audit-desktop-settings.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { auditDesktopExtensions, scanText, scanSettingsEnv, isSecretEnvName } = require('../../../scripts/audit-desktop-settings.js');

function makeFixtureRoot() {
  const root = mkdtempSync(join(tmpdir(), 'audit-fixture-'));
  mkdirSync(join(root, 'extensions', 'desktop-testgame', 'settings'), { recursive: true });
  return root;
}

test('clean settings and scripts produce zero findings', function() {
  const root = makeFixtureRoot();
  writeFileSync(join(root, 'extensions', 'desktop-testgame', 'package.json'),
    JSON.stringify({ scripts: { dev: 'EXTRA_WORKFLOWS=@orbital/core node scripts/dev.js' } }));
  writeFileSync(join(root, 'extensions', 'desktop-testgame', 'settings', 'settings.test.json'),
    JSON.stringify({ private: { stripe: { secretKey: '' }, accounts: { password: 'random_password' } } }));
  const findings = auditDesktopExtensions(root);
  assert.equal(findings.length, 0);
  rmSync(root, { recursive: true, force: true });
});

test('detects a Google API key in package.json scripts', function() {
  const root = makeFixtureRoot();
  // synthetic key matching the AIza[35] shape — NOT a real credential
  const fakeKey = 'AIza' + 'A'.repeat(35);
  writeFileSync(join(root, 'extensions', 'desktop-testgame', 'package.json'),
    JSON.stringify({ scripts: { dev: 'GOOGLE_MAPS_API_KEY=' + fakeKey + ' node scripts/dev.js' } }));
  const findings = auditDesktopExtensions(root);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].pattern, 'Google API key');
  assert.match(findings[0].source, /desktop-testgame\/package\.json/);
  // preview must never contain the full secret
  assert.ok(!findings[0].preview.includes(fakeKey));
  rmSync(root, { recursive: true, force: true });
});

test('detects Stripe live keys and private key blocks in settings', function() {
  const root = makeFixtureRoot();
  writeFileSync(join(root, 'extensions', 'desktop-testgame', 'settings', 'settings.prod.json'),
    JSON.stringify({ private: {
      stripe: { secretKey: 'sk_live_' + 'B'.repeat(24) },
      x509: { key: '-----BEGIN RSA PRIVATE KEY-----\nMIIE...' }
    } }));
  const findings = auditDesktopExtensions(root);
  const patterns = findings.map(function(f) { return f.pattern; }).sort();
  assert.deepEqual(patterns, ['Private key block', 'Stripe live secret']);
  rmSync(root, { recursive: true, force: true });
});

test('detects an SMTP MAIL_URL with embedded credentials', function() {
  const root = makeFixtureRoot();
  writeFileSync(join(root, 'extensions', 'desktop-testgame', 'settings', 'settings.mail.json'),
    JSON.stringify({ private: { MAIL_URL: 'smtps://apikey:SG.fakepass@smtp.sendgrid.net:465' } }));
  const findings = auditDesktopExtensions(root);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].pattern, 'SMTP URL with credentials');
  rmSync(root, { recursive: true, force: true });
});

test('missing extensions directory returns empty findings (CI-safe)', function() {
  const root = mkdtempSync(join(tmpdir(), 'audit-empty-'));
  assert.deepEqual(auditDesktopExtensions(root), []);
  rmSync(root, { recursive: true, force: true });
});

test('scanText reports source label verbatim', function() {
  const findings = [];
  scanText('token xoxb-' + '1'.repeat(12) + '-abc', 'myfile.json', findings);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].source, 'myfile.json');
  assert.equal(findings[0].pattern, 'Slack token');
});

test('private.env may hold plain configuration', function() {
  const root = makeFixtureRoot();
  writeFileSync(join(root, 'extensions', 'desktop-testgame', 'settings', 'settings.test.json'),
    JSON.stringify({ private: { workflows: ['@orbital/core'], env: { TOOL_NODE_FLAGS: '--max-old-space-size=8192', DEV_AUTO_LOGIN: 'false' } } }));
  assert.equal(auditDesktopExtensions(root).length, 0);
  rmSync(root, { recursive: true, force: true });
});

test('a credential-named variable in private.env is a finding, and its value is never shown', function() {
  const root = makeFixtureRoot();
  writeFileSync(join(root, 'extensions', 'desktop-testgame', 'settings', 'settings.test.json'),
    JSON.stringify({ private: { env: { AZURE_CLIENT_SECRET: 'not-a-real-value-1234', TOOL_NODE_FLAGS: 'x' } } }));
  const findings = auditDesktopExtensions(root);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].pattern, 'Credential-named variable in private.env');
  assert.match(findings[0].preview, /AZURE_CLIENT_SECRET/);
  assert.ok(!findings[0].preview.includes('not-a-real-value-1234'));
  rmSync(root, { recursive: true, force: true });
});

test('isSecretEnvName recognises credential names and leaves configuration alone', function() {
  for (const name of ['APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'AZURE_TENANT_ID', 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET',
    'MAIL_URL', 'MONGO_URL', 'HONEYCOMB_DATA_KEY', 'GITHUB_TOKEN', 'GOOGLE_MAPS_API_KEY', 'CSC_LINK', 'db_password', 'SOME_PRIVATE_KEY']) {
    assert.equal(isSecretEnvName(name), true, name);
  }
  for (const name of ['TOOL_NODE_FLAGS', 'NODE_OPTIONS', 'PORT', 'DEV_AUTO_LOGIN', 'INITIALIZE_SEARCH_PARAMETERS', 'ENABLE_SYNCED_CRON']) {
    assert.equal(isSecretEnvName(name), false, name);
  }
});

test('scanSettingsEnv ignores text that is not JSON and env blocks of the wrong shape', function() {
  for (const text of ['not json', '{}', '{"private":{}}', '{"private":{"env":["AZURE_CLIENT_SECRET"]}}', '{"private":{"env":"AZURE_CLIENT_SECRET=x"}}']) {
    const findings = [];
    scanSettingsEnv(text, 'x', findings);
    assert.deepEqual(findings, [], text);
  }
});
