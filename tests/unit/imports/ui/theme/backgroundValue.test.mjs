// tests/unit/imports/ui/theme/backgroundValue.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COLOR_BACKGROUND_PREFIX, isColorBackground, colorFromBackground, makeColorBackground, backgroundStyleFor, backgroundForMode
} from '../../../../../imports/ui/theme/backgroundValue.js';

test('prefix constant is stable (persisted strings depend on it)', function() {
  assert.equal(COLOR_BACKGROUND_PREFIX, 'color:');
});

test('isColorBackground distinguishes color entries from image paths', function() {
  assert.equal(isColorBackground('color:#a67b5b'), true);
  assert.equal(isColorBackground('/backgrounds/ambiance/Zen.jpg'), false);
  assert.equal(isColorBackground(''), false);
  assert.equal(isColorBackground(null), false);
  assert.equal(isColorBackground(undefined), false);
});

test('colorFromBackground extracts the hex, null otherwise', function() {
  assert.equal(colorFromBackground('color:#a67b5b'), '#a67b5b');
  assert.equal(colorFromBackground('/backgrounds/ambiance/Zen.jpg'), null);
  assert.equal(colorFromBackground(null), null);
});

test('makeColorBackground round-trips with colorFromBackground', function() {
  const stored = makeColorBackground('#4a3728');
  assert.equal(stored, 'color:#4a3728');
  assert.equal(colorFromBackground(stored), '#4a3728');
});

test('an image path becomes a covering background image', function() {
  assert.deepEqual(backgroundStyleFor('/backgrounds/ambiance/Zen.jpg'), {
    backgroundImage: 'url("/backgrounds/ambiance/Zen.jpg")',
    backgroundSize: 'cover',
    backgroundPosition: 'center',
    backgroundRepeat: 'no-repeat'
  });
});

test('a color value becomes a background color, with no image', function() {
  assert.deepEqual(backgroundStyleFor('color:#a67b5b'), { backgroundColor: '#a67b5b' });
  assert.deepEqual(backgroundStyleFor('color:'), {});
});

test('nothing usable paints nothing', function() {
  for (const value of [undefined, null, '', '   ', 42, {}, []]) {
    assert.deepEqual(backgroundStyleFor(value), {}, JSON.stringify(value));
  }
});

test('a path cannot break out of the url()', function() {
  const style = backgroundStyleFor('/a.jpg"); color: red; x: url("');
  assert.equal(style.backgroundImage, 'url("/a.jpg\\"); color: red; x: url(\\"")');
});

test('dark mode prefers the dark value and falls back to the light one', function() {
  assert.equal(backgroundForMode('/light.jpg', '/dark.jpg', 'dark'), '/dark.jpg');
  assert.equal(backgroundForMode('/light.jpg', '', 'dark'), '/light.jpg');
  assert.equal(backgroundForMode('/light.jpg', undefined, 'dark'), '/light.jpg');
});

test('light mode never borrows the dark value', function() {
  assert.equal(backgroundForMode('/light.jpg', '/dark.jpg', 'light'), '/light.jpg');
  assert.equal(backgroundForMode('', '/dark.jpg', 'light'), '');
  assert.equal(backgroundForMode(undefined, undefined, 'light'), '');
  assert.equal(backgroundForMode(7, {}, 'dark'), '');
});
