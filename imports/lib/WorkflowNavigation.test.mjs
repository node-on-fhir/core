// imports/lib/WorkflowNavigation.test.mjs
// node --test imports/lib/WorkflowNavigation.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import WorkflowNavigation from './WorkflowNavigation.js';

const { sanitizeRouteSlug, paramPathFromSearch, resolveWorkflowExit, forwardHome, sanitizeReturnPath, appendReturnTo, resolveFirstRunRoute, DEFAULT_FIRST_RUN_ROUTE } = WorkflowNavigation;

// ---------------------------------------------------------------- sanitize

test('sanitizeRouteSlug accepts a bare slug', function() {
  assert.equal(sanitizeRouteSlug('pacio-dashboard'), 'pacio-dashboard');
});

test('sanitizeRouteSlug strips leading slashes and whitespace', function() {
  assert.equal(sanitizeRouteSlug('/pacio-dashboard'), 'pacio-dashboard');
  assert.equal(sanitizeRouteSlug('  radiology/reading  '), 'radiology/reading');
});

test('sanitizeRouteSlug rejects unsafe and malformed values', function() {
  assert.equal(sanitizeRouteSlug(''), null);
  assert.equal(sanitizeRouteSlug('   '), null);
  assert.equal(sanitizeRouteSlug(null), null);
  assert.equal(sanitizeRouteSlug(undefined), null);
  assert.equal(sanitizeRouteSlug('https://evil.com'), null);
  assert.equal(sanitizeRouteSlug('//evil.com'), null);
  assert.equal(sanitizeRouteSlug('a\\b'), null);
  assert.equal(sanitizeRouteSlug('dicom-studies?tab=studies'), null);
  assert.equal(sanitizeRouteSlug('x#frag'), null);
  assert.equal(sanitizeRouteSlug('///'), null);
});

// ------------------------------------------------------ paramPathFromSearch

test('paramPathFromSearch reads from query string with or without ?', function() {
  assert.equal(paramPathFromSearch('?home=pacio-dashboard', 'home'), '/pacio-dashboard');
  assert.equal(paramPathFromSearch('home=pacio-dashboard', 'home'), '/pacio-dashboard');
});

test('paramPathFromSearch reads from URLSearchParams', function() {
  const params = new URLSearchParams('home=pacio-dashboard&next=radiology/reading');
  assert.equal(paramPathFromSearch(params, 'home'), '/pacio-dashboard');
  assert.equal(paramPathFromSearch(params, 'next'), '/radiology/reading');
});

test('paramPathFromSearch returns null for missing, empty, or unsafe values', function() {
  assert.equal(paramPathFromSearch('?other=x', 'home'), null);
  assert.equal(paramPathFromSearch(null, 'home'), null);
  assert.equal(paramPathFromSearch(undefined, 'home'), null);
  assert.equal(paramPathFromSearch('?home=//evil.com', 'home'), null);
});

test('paramPathFromSearch decodes percent-encoded slugs', function() {
  assert.equal(paramPathFromSearch('?home=radiology%2Freading', 'home'), '/radiology/reading');
});

// -------------------------------------------------------- resolveWorkflowExit

test('resolveWorkflowExit: next wins over home, settings, and fallback', function() {
  const search = '?next=radiology/reading&home=pacio-dashboard';
  assert.equal(resolveWorkflowExit(search, '/chronicle', '/dicom/studies'), '/radiology/reading');
});

test('resolveWorkflowExit: home wins over settings and fallback', function() {
  const search = '?home=pacio-dashboard&previous=/radiology/reading';
  assert.equal(resolveWorkflowExit(search, '/chronicle', '/dicom/studies'), '/pacio-dashboard');
});

test('resolveWorkflowExit: settings route used when no params', function() {
  assert.equal(resolveWorkflowExit('', '/pacio-dashboard', '/dicom/studies'), '/pacio-dashboard');
});

test('resolveWorkflowExit: settings "/" and empty treated as unset', function() {
  assert.equal(resolveWorkflowExit('', '/', '/dicom/studies'), '/dicom/studies');
  assert.equal(resolveWorkflowExit('', '', '/dicom/studies'), '/dicom/studies');
  assert.equal(resolveWorkflowExit('', undefined, '/dicom/studies'), '/dicom/studies');
});

test('resolveWorkflowExit: invalid values fall through per-tier', function() {
  const search = '?next=https://evil.com&home=//evil.com';
  assert.equal(resolveWorkflowExit(search, '/pacio-dashboard', '/dicom/studies'), '/pacio-dashboard');
  assert.equal(resolveWorkflowExit(search, '/', '/dicom/studies'), '/dicom/studies');
});

test('resolveWorkflowExit: invalid next falls to valid home', function() {
  const search = '?next=x?tab=y&home=pacio-dashboard';
  assert.equal(resolveWorkflowExit(search, '/', '/dicom/studies'), '/pacio-dashboard');
});

// ---------------------------------------------------------------- forwardHome

test('forwardHome appends ?home= to a bare path', function() {
  assert.equal(
    forwardHome('/service-requests', '?home=pacio-dashboard'),
    '/service-requests?home=pacio-dashboard'
  );
});

test('forwardHome appends &home= after an existing query', function() {
  assert.equal(
    forwardHome('/dicom/viewer/abc?previous=/radiology/reading', '?home=pacio-dashboard'),
    '/dicom/viewer/abc?previous=/radiology/reading&home=pacio-dashboard'
  );
});

test('forwardHome is a no-op without an inbound home', function() {
  assert.equal(forwardHome('/service-requests', ''), '/service-requests');
  assert.equal(forwardHome('/service-requests', '?next=x'), '/service-requests');
  assert.equal(forwardHome('/service-requests', null), '/service-requests');
});

test('forwardHome is a no-op when the target already carries home=', function() {
  assert.equal(
    forwardHome('/order-catalog?home=pacio-dashboard', '?home=other-place'),
    '/order-catalog?home=pacio-dashboard'
  );
});

test('forwardHome does not forward unsafe inbound values', function() {
  assert.equal(forwardHome('/service-requests', '?home=https://evil.com'), '/service-requests');
});

test('forwardHome percent-encodes the forwarded slug', function() {
  assert.equal(
    forwardHome('/x', '?home=radiology/reading'),
    '/x?home=' + encodeURIComponent('radiology/reading')
  );
});

test('forwardHome round-trips through its own output', function() {
  const hop1 = forwardHome('/service-requests', '?home=pacio-dashboard');
  const hop1Search = hop1.split('?')[1];
  const hop2 = forwardHome('/radiology/tech', '?' + hop1Search);
  assert.equal(hop2, '/radiology/tech?home=pacio-dashboard');
});

// ------------------------------------------------------ sanitizeReturnPath

test('sanitizeReturnPath accepts internal paths with and without query strings', function() {
  assert.equal(sanitizeReturnPath('/dicom-studies'), '/dicom-studies');
  assert.equal(sanitizeReturnPath('/dicom-studies?tab=recent'), '/dicom-studies?tab=recent');
  assert.equal(sanitizeReturnPath('/radiology/reading?a=1&b=2'), '/radiology/reading?a=1&b=2');
  assert.equal(sanitizeReturnPath('  /x?a=1  '), '/x?a=1');
});

test('sanitizeReturnPath rejects empty and non-string values', function() {
  assert.equal(sanitizeReturnPath(''), null);
  assert.equal(sanitizeReturnPath('   '), null);
  assert.equal(sanitizeReturnPath(null), null);
  assert.equal(sanitizeReturnPath(undefined), null);
  assert.equal(sanitizeReturnPath(42), null);
});

test('sanitizeReturnPath rejects the bare root (default already lands there)', function() {
  assert.equal(sanitizeReturnPath('/'), null);
});

test('sanitizeReturnPath rejects open-redirect shapes', function() {
  assert.equal(sanitizeReturnPath('https://evil.com'), null);
  assert.equal(sanitizeReturnPath('//evil.com'), null);
  assert.equal(sanitizeReturnPath('//evil.com/x'), null);
  assert.equal(sanitizeReturnPath('/\\evil'), null);
  assert.equal(sanitizeReturnPath('a\\b'), null);
  assert.equal(sanitizeReturnPath('relative/path'), null);
  assert.equal(sanitizeReturnPath('https%3A%2F%2Fevil.com'), null);
  assert.equal(sanitizeReturnPath('/x?next=https://evil.com'), null);
});

test('sanitizeReturnPath rejects hash fragments (no hash routing)', function() {
  assert.equal(sanitizeReturnPath('/x#frag'), null);
});

test('sanitizeReturnPath rejects auth pages themselves (loop guard)', function() {
  assert.equal(sanitizeReturnPath('/signin'), null);
  assert.equal(sanitizeReturnPath('/sign-in'), null);
  assert.equal(sanitizeReturnPath('/login'), null);
  assert.equal(sanitizeReturnPath('/signup'), null);
  assert.equal(sanitizeReturnPath('/register'), null);
  assert.equal(sanitizeReturnPath('/signin?returnTo=%2Fx'), null);
});

// --------------------------------------------------------- appendReturnTo

test('appendReturnTo appends the encoded internal path', function() {
  assert.equal(
    appendReturnTo('/signin', '/dicom-studies?tab=recent'),
    '/signin?returnTo=' + encodeURIComponent('/dicom-studies?tab=recent')
  );
});

test('appendReturnTo uses & when the base already has a query', function() {
  assert.equal(
    appendReturnTo('/signin?foo=1', '/x'),
    '/signin?foo=1&returnTo=' + encodeURIComponent('/x')
  );
});

test('appendReturnTo is a no-op for absent or invalid return paths', function() {
  assert.equal(appendReturnTo('/signin', null), '/signin');
  assert.equal(appendReturnTo('/signin', ''), '/signin');
  assert.equal(appendReturnTo('/signin', 'https://evil.com'), '/signin');
  assert.equal(appendReturnTo('/signin', '/'), '/signin');
});

test('appendReturnTo is idempotent when the base already carries returnTo', function() {
  const once = appendReturnTo('/signin', '/x?a=1');
  assert.equal(appendReturnTo(once, '/y'), once);
});

test('appendReturnTo round-trips through URLSearchParams decode + sanitize', function() {
  const requested = '/security/two-factor?foo=bar&baz=2';
  const url = appendReturnTo('/signin', requested);
  const decoded = new URLSearchParams(url.split('?')[1]).get('returnTo');
  assert.equal(sanitizeReturnPath(decoded), requested);
});

// ---------------------------------------------------------- first-run route

test('resolveFirstRunRoute is the setup checklist when no route is configured', function() {
  assert.equal(DEFAULT_FIRST_RUN_ROUTE, '/onramping');
  for (const value of [undefined, null, '', '   ', 42, {}, []]) {
    assert.equal(resolveFirstRunRoute(value), '/onramping', String(value));
  }
});

test('resolveFirstRunRoute uses a configured internal path', function() {
  assert.equal(resolveFirstRunRoute('/licensing'), '/licensing');
  assert.equal(resolveFirstRunRoute('/terms?step=1'), '/terms?step=1');
});

test('resolveFirstRunRoute refuses anything that is not an internal page', function() {
  for (const value of ['https://evil.example/x', '//evil.example', 'licensing', '/a\\b', '/a#b', '/', '/x?next=https://evil.example']) {
    assert.equal(resolveFirstRunRoute(value), '/onramping', value);
  }
});

test('resolveFirstRunRoute refuses the sign-in and sign-up pages', function() {
  for (const value of ['/signin', '/login', '/signup', '/register', '/signin?returnTo=%2Fx']) {
    assert.equal(resolveFirstRunRoute(value), '/onramping', value);
  }
});
