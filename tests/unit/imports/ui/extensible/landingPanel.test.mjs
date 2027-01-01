// tests/unit/imports/ui/extensible/landingPanel.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PANEL_MODES, PANEL_BUTTON_LABELS, SECURITY_NOTICE,
  availablePanelModes, initialPanelMode, nextPanelMode
} from '../../../../../imports/ui/extensible/landingPanel.js';

test('quotes are always available; the others only when their condition holds', function() {
  assert.deepEqual(availablePanelModes(), ['quotes']);
  assert.deepEqual(availablePanelModes({}), ['quotes']);
  assert.deepEqual(availablePanelModes({ securityAvailable: true }), ['quotes', 'security']);
  assert.deepEqual(availablePanelModes({ imageAvailable: true }), ['quotes', 'image']);
  assert.deepEqual(availablePanelModes({ securityAvailable: true, imageAvailable: true }), PANEL_MODES);
});

test('the starting view comes from settings when it is available', function() {
  assert.equal(initialPanelMode('image', PANEL_MODES), 'image');
  assert.equal(initialPanelMode(' Security ', PANEL_MODES), 'security');
});

test('an unavailable or unknown starting view falls back to quotes', function() {
  assert.equal(initialPanelMode('image', ['quotes', 'security']), 'quotes');
  for (const setting of [undefined, null, '', 'video', 7, {}]) {
    assert.equal(initialPanelMode(setting, PANEL_MODES), 'quotes', JSON.stringify(setting));
  }
  assert.equal(initialPanelMode('image', undefined), 'quotes');
});

test('the button steps through the available views and wraps round', function() {
  assert.equal(nextPanelMode('quotes', PANEL_MODES), 'security');
  assert.equal(nextPanelMode('security', PANEL_MODES), 'image');
  assert.equal(nextPanelMode('image', PANEL_MODES), 'quotes');
  assert.equal(nextPanelMode('quotes', ['quotes', 'image']), 'image');
  assert.equal(nextPanelMode('image', ['quotes', 'image']), 'quotes');
});

test('with one view, or a view that is no longer available, the next is quotes', function() {
  assert.equal(nextPanelMode('quotes', ['quotes']), 'quotes');
  assert.equal(nextPanelMode('image', ['quotes', 'security']), 'quotes');
  assert.equal(nextPanelMode('quotes', []), 'quotes');
});

test('every view has a button label', function() {
  for (const mode of PANEL_MODES) {
    assert.equal(typeof PANEL_BUTTON_LABELS[mode], 'string');
    assert.ok(PANEL_BUTTON_LABELS[mode].length > 0);
  }
});

test('the security notice is dated, newest first, and stays short', function() {
  assert.ok(SECURITY_NOTICE.title && SECURITY_NOTICE.summary);
  assert.ok(SECURITY_NOTICE.updates.length > 0 && SECURITY_NOTICE.updates.length <= 8);
  const dates = SECURITY_NOTICE.updates.map(function(update) { return update.date; });
  dates.forEach(function(date) { assert.match(date, /^\d{4}-\d{2}-\d{2}$/); });
  assert.deepEqual(dates, dates.slice().sort().reverse());
  SECURITY_NOTICE.updates.forEach(function(update) { assert.ok(update.text.length > 0); });
});
