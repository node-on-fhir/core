// tests/unit/npmPackages/smart-web-messaging/lib/utilities/navigationTarget.test.mjs
//
// Where a SMART Web Messaging ui.done navigation hint may send the browser.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rules = require('../../../../../../npmPackages/smart-web-messaging/lib/utilities/navigationTarget.js');

const PAGE = 'https://ehr.example.org';

test('a path on the page origin resolves to an absolute url there', function() {
  assert.equal(rules.resolveNavigationTarget('/patients/123?tab=labs#top', PAGE, []), 'https://ehr.example.org/patients/123?tab=labs#top');
  assert.equal(rules.resolveNavigationTarget('patients', PAGE, []), 'https://ehr.example.org/patients');
});

test('an absolute url on the page origin is allowed', function() {
  assert.equal(rules.resolveNavigationTarget('https://ehr.example.org/a', PAGE, []), 'https://ehr.example.org/a');
});

test('the result is where the browser would go, not the text that arrived', function() {
  // A scheme with no slashes is a relative path on the page's own origin.
  assert.equal(rules.resolveNavigationTarget('https:evil.example', PAGE, []), 'https://ehr.example.org/evil.example');
  assert.equal(rules.resolveNavigationTarget('/a/../b', PAGE, []), 'https://ehr.example.org/b');
});

test('urls the browser would send to another site are refused, however they are spelled', function() {
  const hostile = [
    'https://evil.example/',
    '//evil.example/',
    '/\\evil.example/',
    '\\\\evil.example/',
    '/\\/evil.example/',
    'https:/\\evil.example',
    '\t//evil.example',
    '/\n/evil.example',
    'https://ehr.example.org@evil.example/',
    'https://ehr.example.org.evil.example/',
    'http://ehr.example.org/',
    'https://ehr.example.org:8443/'
  ];
  for (const url of hostile) {
    assert.equal(rules.resolveNavigationTarget(url, PAGE, []), null, JSON.stringify(url));
  }
});

test('only http and https are allowed', function() {
  for (const url of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,x', 'vbscript:x', 'blob:https://ehr.example.org/1', 'file:///etc/passwd', 'mailto:a@example.org']) {
    assert.equal(rules.resolveNavigationTarget(url, PAGE, ['example.org']), null, url);
  }
});

test('another site is allowed only when its host is in the trusted list', function() {
  assert.equal(rules.resolveNavigationTarget('https://app.partner.example/x', PAGE, ['app.partner.example']), 'https://app.partner.example/x');
  assert.equal(rules.resolveNavigationTarget('https://APP.partner.example/x', PAGE, ['App.Partner.Example']), 'https://app.partner.example/x');
  assert.equal(rules.resolveNavigationTarget('https://other.partner.example/x', PAGE, ['app.partner.example']), null);
  assert.equal(rules.resolveNavigationTarget('https://app.partner.example.evil.example/x', PAGE, ['app.partner.example']), null);
});

test('a wildcard entry covers the domain and its subdomains, and nothing that merely ends the same', function() {
  const trusted = ['*.partner.example'];
  assert.equal(rules.resolveNavigationTarget('https://partner.example/', PAGE, trusted), 'https://partner.example/');
  assert.equal(rules.resolveNavigationTarget('https://a.b.partner.example/', PAGE, trusted), 'https://a.b.partner.example/');
  assert.equal(rules.resolveNavigationTarget('https://evilpartner.example/', PAGE, trusted), null);
});

test('malformed trusted lists trust nothing', function() {
  for (const trusted of [undefined, null, 'partner.example', {}, [''], ['*.'], [null, 7]]) {
    assert.equal(rules.resolveNavigationTarget('https://partner.example/', PAGE, trusted), null, JSON.stringify(trusted));
  }
});

test('missing or non-string input is refused', function() {
  for (const url of [undefined, null, '', 42, {}, ['/a']]) {
    assert.equal(rules.resolveNavigationTarget(url, PAGE, []), null, String(url));
  }
  assert.equal(rules.resolveNavigationTarget('/a', '', []), null);
  assert.equal(rules.resolveNavigationTarget('/a', undefined, []), null);
});
