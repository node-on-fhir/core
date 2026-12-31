// cookbook/scripts/publicSurface.mjs
//
// Generated documentation is public. This finds private package scopes and
// private project names so a test can refuse them. Standalone words only:
// "nfcOrbital" (a public setting) and "suborbital" are not matches.

const PATTERNS = [
  /@orbital\//gi,
  /@awatson1978\//gi,
  /@merkalis\//gi,
  /(?<![A-Za-z0-9])orbital(?![A-Za-z0-9])/gi,
  /(?<![A-Za-z0-9])merkalis(?![A-Za-z0-9])/gi,
  /(?<![A-Za-z0-9])kastoria(?![A-Za-z0-9])/gi
];

export function findPrivateIdentifiers(text) {
  const found = new Set();
  PATTERNS.forEach(function(pattern) {
    (String(text).match(pattern) || []).forEach(function(hit) { found.add(hit.toLowerCase()); });
  });
  return Array.from(found).sort();
}
