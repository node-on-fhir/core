// npmPackages/provider-directory/lib/directoryPreferences.mjs
//
// How a person likes the directory's search results laid out. Saved on their
// own user document at profile.preferences.providerDirectory by
// server/methods.preferences.js and read by client/DirectoryConsole.jsx.
// Pure: no Meteor or npm imports, so it runs under node --test
// (tests/directoryPreferences.test.mjs).

export const PREFERENCES_PATH = 'profile.preferences.providerDirectory';

export const ROW_LIMITS = Object.freeze([5, 10, 25, 0]);   // 0 = every fetched row
export const OVERFLOW_MODES = Object.freeze(['showMore', 'scroll']);

export const DEFAULT_PREFERENCES = Object.freeze({
  // Sections open with their rows showing; false starts them as headers only.
  sectionsExpanded: true,
  // Rows a section shows before the reader asks for more.
  rowLimit: 5,
  // 'showMore': a button reveals the rest. 'scroll': the section becomes a
  // fixed-height list holding every fetched row.
  overflow: 'showMore',
  // Endpoints are what a search is usually for, so they lead.
  endpointsFirst: true,
  // City / state / postal code inputs showing without a click.
  showPrecisionScan: true
});

// Accepts anything (a saved value, a partial patch, garbage) and returns a
// complete, valid preferences object. Unknown keys are dropped.
export function normalizePreferences(input) {
  const source = (input && typeof input === 'object') ? input : {};
  const result = Object.assign({}, DEFAULT_PREFERENCES);
  ['sectionsExpanded', 'endpointsFirst', 'showPrecisionScan'].forEach(function (key) {
    if (typeof source[key] === 'boolean') {
      result[key] = source[key];
    }
  });
  if (ROW_LIMITS.indexOf(source.rowLimit) !== -1) {
    result.rowLimit = source.rowLimit;
  }
  if (OVERFLOW_MODES.indexOf(source.overflow) !== -1) {
    result.overflow = source.overflow;
  }
  return result;
}

const DEFAULT_ORDER = ['Organization', 'Practitioner', 'Location', 'Endpoint'];
const ENDPOINTS_FIRST_ORDER = ['Endpoint', 'Organization', 'Location', 'Practitioner'];

// Sections in display order. Names missing from the order keep their place at
// the end, so a new resource type is never dropped.
export function orderBands(bands, preferences) {
  const order = normalizePreferences(preferences).endpointsFirst ? ENDPOINTS_FIRST_ORDER : DEFAULT_ORDER;
  const list = Array.isArray(bands) ? bands.slice() : [];
  function rank(band) {
    const index = order.indexOf(band && band.resourceName);
    return index === -1 ? order.length : index;
  }
  return list
    .map(function (band, index) { return { band: band, index: index }; })
    .sort(function (a, b) { return (rank(a.band) - rank(b.band)) || (a.index - b.index); })
    .map(function (entry) { return entry.band; });
}

// How many of `fetched` rows a section shows. `revealed` is true once the
// reader pressed "show all" on that section.
export function visibleRowCount(fetched, preferences, revealed) {
  const prefs = normalizePreferences(preferences);
  const total = Math.max(0, Number(fetched) || 0);
  if (revealed || prefs.overflow === 'scroll' || prefs.rowLimit === 0) {
    return total;
  }
  return Math.min(total, prefs.rowLimit);
}

// Rows tall the scrolling list is, in scroll mode. Null means no height cap.
export function scrollRowCount(preferences) {
  const prefs = normalizePreferences(preferences);
  if (prefs.overflow !== 'scroll' || prefs.rowLimit === 0) {
    return null;
  }
  return prefs.rowLimit;
}
