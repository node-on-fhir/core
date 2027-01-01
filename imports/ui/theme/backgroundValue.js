// imports/ui/theme/backgroundValue.js
//
// Pure helpers for the extended background axis: an ambiance background is
// either an image path ('/backgrounds/ambiance/Zen.jpg') or a solid color
// stored as a 'color:'-prefixed string ('color:#a67b5b') on the SAME
// persistence axis (themePersistence backgroundImagePath). Spec:
// docs/superpowers/specs/2026-08-03-ambiance-experience-zone-design.md
// Zero imports — bare-checkout node --test safe.

export const COLOR_BACKGROUND_PREFIX = 'color:';

export function isColorBackground(value) {
  return typeof value === 'string' && value.indexOf(COLOR_BACKGROUND_PREFIX) === 0;
}

export function colorFromBackground(value) {
  if (!isColorBackground(value)) { return null; }
  return value.slice(COLOR_BACKGROUND_PREFIX.length);
}

export function makeColorBackground(hex) {
  return COLOR_BACKGROUND_PREFIX + hex;
}

// The inline style that paints a background value over an element: a color
// for a 'color:' value, a covering image for a path, nothing for anything
// else. The path is quoted, so it cannot close the url() and add CSS.
export function backgroundStyleFor(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    return {};
  }
  if (isColorBackground(value)) {
    const color = colorFromBackground(value).trim();
    return color ? { backgroundColor: color } : {};
  }
  return {
    backgroundImage: 'url(' + JSON.stringify(value.trim()) + ')',
    backgroundSize: 'cover',
    backgroundPosition: 'center',
    backgroundRepeat: 'no-repeat'
  };
}

// Which of a light/dark pair applies in a mode. Dark mode uses the dark value
// when there is one and otherwise the light value; light mode never borrows
// the dark one. Returns '' when nothing applies.
export function backgroundForMode(lightValue, darkValue, mode) {
  function usable(value) {
    return typeof value === 'string' && value.trim() !== '';
  }
  if (mode === 'dark' && usable(darkValue)) {
    return darkValue;
  }
  return usable(lightValue) ? lightValue : '';
}
