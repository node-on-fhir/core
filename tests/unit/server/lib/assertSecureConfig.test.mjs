// tests/unit/server/lib/assertSecureConfig.test.mjs
//
// CR-2 reproduction + regression test (security audit 2026-07-01).
//
// The hole: disableOauth:true (and disableAccessControl:true) ship in settings
// files. A production profile inheriting one opens the FHIR API to
// unauthenticated access. The reads already default secure (absent = enabled),
// so the teeth is a startup assertion that refuses to boot a PRODUCTION
// deployment with either flag set — while leaving local dev (which legitimately
// runs disableOauth:true) untouched.
//
// Drives server/lib/assertSecureConfig.js — the pure checker the startup
// assertion calls. Run: node --test tests/unit/server/lib/assertSecureConfig.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import assertSecureConfigModule from '../../../../server/lib/assertSecureConfig.js';
const { checkProductionAuthConfig } = assertSecureConfigModule;

// --- dev is never blocked (localhost runs disableOauth:true by design) --------

test('development is always secure — the flags are allowed in dev', () => {
  const settings = { private: { fhir: { disableOauth: true, disableAccessControl: true } } };
  const r = checkProductionAuthConfig({ settings, isProduction: false });
  assert.equal(r.secure, true);
  assert.equal(r.violations.length, 0);
});

// --- production with the flags off is fine ------------------------------------

test('production with auth enabled (flags absent) is secure', () => {
  const r = checkProductionAuthConfig({ settings: { private: { fhir: {} } }, isProduction: true });
  assert.equal(r.secure, true);
});

// --- the vulnerability: production must refuse the disable flags ---------------

test('production with disableOauth:true is INSECURE (would refuse boot)', () => {
  const settings = { private: { fhir: { disableOauth: true } } };
  const r = checkProductionAuthConfig({ settings, isProduction: true });
  assert.equal(r.secure, false);
  assert.ok(r.violations.some(v => v.includes('disableOauth')));
});

test('production with disableAccessControl:true is INSECURE', () => {
  const settings = { private: { fhir: { disableAccessControl: true } } };
  const r = checkProductionAuthConfig({ settings, isProduction: true });
  assert.equal(r.secure, false);
  assert.ok(r.violations.some(v => v.includes('disableAccessControl')));
});

test('both flags produce two violations', () => {
  const settings = { private: { fhir: { disableOauth: true, disableAccessControl: true } } };
  const r = checkProductionAuthConfig({ settings, isProduction: true });
  assert.equal(r.secure, false);
  assert.equal(r.violations.length, 2);
});

// --- HI-3: enableJwtBackendServices is an auth bypass (any Authorization header
// --- becomes role "system"), so production refuses it like the disable flags ---

test('production with enableJwtBackendServices:true is INSECURE (would refuse boot)', () => {
  const settings = { private: { accessControl: { enableJwtBackendServices: true } } };
  const r = checkProductionAuthConfig({ settings, isProduction: true });
  assert.equal(r.secure, false);
  assert.ok(r.violations.some(v => v.includes('enableJwtBackendServices')));
});

test('enableJwtBackendServices:false and development are unaffected', () => {
  const off = { private: { accessControl: { enableJwtBackendServices: false } } };
  assert.equal(checkProductionAuthConfig({ settings: off, isProduction: true }).secure, true);
  const on = { private: { accessControl: { enableJwtBackendServices: true } } };
  assert.equal(checkProductionAuthConfig({ settings: on, isProduction: false }).secure, true);
});

// --- intentional open sandbox is a supported first-class mode -----------------

test('a declared open sandbox lets production boot with auth off (supported mode)', () => {
  const settings = { private: { fhir: { disableOauth: true } } };
  const r = checkProductionAuthConfig({ settings, isProduction: true, sandboxAcknowledged: true });
  assert.equal(r.secure, true, 'a declared open sandbox is allowed to boot');
  assert.equal(r.sandboxMode, true, 'flagged as sandbox mode for the informational notice');
  assert.ok(r.violations.length > 0, 'the disabled flags are still reported');
});

test('the sandbox declaration is a no-op when config is already secure', () => {
  const r = checkProductionAuthConfig({ settings: { private: { fhir: {} } }, isProduction: true, sandboxAcknowledged: true });
  assert.equal(r.secure, true);
  assert.equal(r.sandboxMode, false);
});

// --- security sweep 2026-12-22 (C-4): Basic auth and DEV_AUTO_LOGIN -----------

test('production with enableBasicAuth:true is INSECURE unless an open sandbox is declared', () => {
  const settings = { private: { accessControl: { enableBasicAuth: true } } };
  const refused = checkProductionAuthConfig({ settings, isProduction: true });
  assert.equal(refused.secure, false);
  assert.ok(refused.violations.some((v) => v.includes('enableBasicAuth')));

  const sandbox = checkProductionAuthConfig({ settings, isProduction: true, sandboxAcknowledged: true });
  assert.equal(sandbox.secure, true);
  assert.equal(sandbox.sandboxMode, true);
});

test('enableBasicAuth false or absent in production is secure', () => {
  for (const accessControl of [{ enableBasicAuth: false }, {}, undefined]) {
    const r = checkProductionAuthConfig({ settings: { private: { accessControl } }, isProduction: true });
    assert.equal(r.secure, true);
    assert.equal(r.violations.length, 0);
  }
});

test('production with DEV_AUTO_LOGIN is INSECURE, and an open sandbox does not excuse it', () => {
  const plain = checkProductionAuthConfig({ settings: { private: {} }, isProduction: true, devAutoLogin: true });
  assert.equal(plain.secure, false);
  assert.ok(plain.violations.some((v) => v.includes('DEV_AUTO_LOGIN')));

  const sandbox = checkProductionAuthConfig({
    settings: { private: { fhir: { disableOauth: true, openSandbox: true } } },
    isProduction: true, sandboxAcknowledged: true, devAutoLogin: true
  });
  assert.equal(sandbox.secure, false);
  assert.equal(sandbox.sandboxMode, false);
});

test('development may use enableBasicAuth and DEV_AUTO_LOGIN', () => {
  const settings = { private: { accessControl: { enableBasicAuth: true } } };
  const r = checkProductionAuthConfig({ settings, isProduction: false, devAutoLogin: true });
  assert.equal(r.secure, true);
  assert.equal(r.violations.length, 0);
});
