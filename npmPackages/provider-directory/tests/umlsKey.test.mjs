// npmPackages/provider-directory/tests/umlsKey.test.mjs
// Run from the repo root: node --test npmPackages/provider-directory/tests/umlsKey.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  NUCC_OID,
  isValidOid,
  pickUmlsKey,
  vsacAuthHeader,
  vsacValueSetUrl,
  vsacExpandUrl,
  keySuffix
} from '../lib/umlsKey.mjs';

test('the NUCC provider taxonomy OID is a valid OID', function() {
  assert.equal(NUCC_OID, '2.16.840.1.114222.4.11.1066');
  assert.equal(isValidOid(NUCC_OID), true);
});

test('isValidOid refuses anything that is not digits and dots', function() {
  for (const bad of ['', null, undefined, 42, '2.16/../../x', '2.16.840?x=1', 'us-core-usps-state',
    '2..16', '.2.16', '2.16.', '3.16.840', '2', '2.16.840 ', '2.016.840', '2.' + '1'.repeat(80)]) {
    assert.equal(isValidOid(bad), false, String(bad));
  }
  assert.equal(isValidOid('1.3.6.1.4.1.6997.4.1.2.234.999.3.2'), true);
  assert.equal(isValidOid('2.16.840.1.113883.3.526.3.1240'), true);
});

test('pickUmlsKey prefers the account key, then settings, then the old setting, then the environment', function() {
  const all = { accountKey: 'acct', settingsVsacKey: 'vsac', settingsLegacyKey: 'legacy', envKey: 'env' };
  assert.deepEqual(pickUmlsKey(all), { apiKey: 'acct', source: 'account' });
  assert.deepEqual(pickUmlsKey(Object.assign({}, all, { accountKey: '' })), { apiKey: 'vsac', source: 'settings' });
  assert.deepEqual(pickUmlsKey({ settingsLegacyKey: 'legacy', envKey: 'env' }), { apiKey: 'legacy', source: 'settings' });
  assert.deepEqual(pickUmlsKey({ envKey: 'env' }), { apiKey: 'env', source: 'environment' });
});

test('pickUmlsKey trims, and treats blank or non-string values as absent', function() {
  assert.deepEqual(pickUmlsKey({ accountKey: '   ', settingsVsacKey: '  vsac  ' }), { apiKey: 'vsac', source: 'settings' });
  assert.deepEqual(pickUmlsKey({ accountKey: null, settingsVsacKey: 7, envKey: undefined }), { apiKey: '', source: null });
  assert.deepEqual(pickUmlsKey(), { apiKey: '', source: null });
});

test('vsacAuthHeader is HTTP Basic with the literal user name apikey', function() {
  assert.equal(vsacAuthHeader('abc123'), 'Basic ' + Buffer.from('apikey:abc123').toString('base64'));
});

test('the VSAC URLs are built from the OID', function() {
  assert.equal(vsacValueSetUrl(NUCC_OID), 'https://cts.nlm.nih.gov/fhir/ValueSet/2.16.840.1.114222.4.11.1066');
  assert.equal(vsacExpandUrl(NUCC_OID), 'https://cts.nlm.nih.gov/fhir/ValueSet/2.16.840.1.114222.4.11.1066/$expand');
});

test('keySuffix shows at most the last four characters', function() {
  assert.equal(keySuffix('abcdefgh-1234'), '1234');
  assert.equal(keySuffix('abc'), '');
  assert.equal(keySuffix(''), '');
  assert.equal(keySuffix(undefined), '');
});
