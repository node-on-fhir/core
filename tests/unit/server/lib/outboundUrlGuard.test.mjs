// tests/unit/server/lib/outboundUrlGuard.test.mjs
//
// CR-10 reproduction + regression test (security audit 2026-07-01).
//
// The hole: the UDAP registration flow fetches URLs extracted verbatim from a
// caller-supplied certificate's authorityInfoAccess / cRLDistributionPoints
// extensions (OAuthEndpoints.js recursive fetchCertificate / fetchRevokationList),
// with no host validation. A crafted cert makes the server fetch internal
// endpoints — cloud metadata (169.254.169.254), loopback, private ranges (SSRF).
//
// Drives server/lib/outboundUrlGuard.js — isSafeOutboundUrl(), which the fetch
// sites now consult before making a request.
// Run: node --test tests/unit/server/lib/outboundUrlGuard.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import outboundUrlGuardModule from '../../../../server/lib/outboundUrlGuard.js';
const { isSafeOutboundUrl } = outboundUrlGuardModule;

// --- the vulnerability: internal / metadata / private targets are blocked -----

test('blocks the cloud-metadata IMDS address (the sharpest SSRF)', () => {
  assert.equal(isSafeOutboundUrl('http://169.254.169.254/latest/meta-data/').safe, false);
});

test('blocks loopback (v4 + v6) and localhost', () => {
  assert.equal(isSafeOutboundUrl('http://127.0.0.1/x').safe, false);
  assert.equal(isSafeOutboundUrl('http://localhost:8080/x').safe, false);
  assert.equal(isSafeOutboundUrl('http://[::1]/x').safe, false);
});

test('blocks RFC-1918 private ranges', () => {
  for (const h of ['http://10.0.0.5/', 'http://172.16.0.1/', 'http://172.31.255.1/', 'http://192.168.1.1/']) {
    assert.equal(isSafeOutboundUrl(h).safe, false, h);
  }
});

test('blocks internal-looking hostnames and metadata alias', () => {
  assert.equal(isSafeOutboundUrl('http://foo.internal/x').safe, false);
  assert.equal(isSafeOutboundUrl('http://db.local/x').safe, false);
  assert.equal(isSafeOutboundUrl('http://metadata.google.internal/x').safe, false);
});

test('blocks non-http(s) schemes', () => {
  assert.equal(isSafeOutboundUrl('file:///etc/passwd').safe, false);
  assert.equal(isSafeOutboundUrl('gopher://x/').safe, false);
});

test('rejects an unparseable url', () => {
  assert.equal(isSafeOutboundUrl('not a url').safe, false);
  assert.equal(isSafeOutboundUrl('').safe, false);
});

// --- legitimate public CA endpoints are allowed ------------------------------

test('allows a public https CA endpoint', () => {
  assert.equal(isSafeOutboundUrl('https://certs.ca.example.com/aia/intermediate.crt').safe, true);
  assert.equal(isSafeOutboundUrl('http://crl.ca.example.com/list.crl').safe, true);
});

// --- optional allowlist tightens to specific hosts ---------------------------

test('an allowlist, when configured, restricts to matching hosts (suffix match)', () => {
  const opts = { allowlist: ['ca.example.com'] };
  assert.equal(isSafeOutboundUrl('https://certs.ca.example.com/x', opts).safe, true, 'subdomain matches');
  assert.equal(isSafeOutboundUrl('https://ca.example.com/x', opts).safe, true, 'exact matches');
  assert.equal(isSafeOutboundUrl('https://evil.example.org/x', opts).safe, false, 'non-listed host blocked');
});

test('an internal target is still blocked even if the allowlist would match', () => {
  const opts = { allowlist: ['internal'] };
  assert.equal(isSafeOutboundUrl('http://foo.internal/x', opts).safe, false);
});

// --- H1.16: development opt-in, credentials in the URL, settings-derived options

test('allowPrivate (development opt-in) lets loopback and private targets through, nothing else', async () => {
  const { isSafeOutboundUrl: guard } = (await import('node:module')).createRequire(import.meta.url)('../../../../server/lib/outboundUrlGuard.js');
  assert.equal(guard('http://localhost:4567/jwks.json', { allowPrivate: true }).safe, true);
  assert.equal(guard('http://127.0.0.1:3000/x', { allowPrivate: true }).safe, true);
  assert.equal(guard('http://10.0.0.5/x', { allowPrivate: true }).safe, true);
  // only exactly true turns it on
  assert.equal(guard('http://localhost:4567/x', { allowPrivate: 'true' }).safe, false);
  assert.equal(guard('http://localhost:4567/x', { allowPrivate: 1 }).safe, false);
  // the scheme check and the allowlist still apply
  assert.equal(guard('file:///etc/passwd', { allowPrivate: true }).safe, false);
  assert.equal(guard('http://localhost:4567/x', { allowPrivate: true, allowlist: ['example.org'] }).safe, false);
});

test('a URL carrying credentials, or a non-string, is refused', async () => {
  const { isSafeOutboundUrl: guard } = (await import('node:module')).createRequire(import.meta.url)('../../../../server/lib/outboundUrlGuard.js');
  assert.equal(guard('https://user:pass@example.org/x').safe, false);
  assert.equal(guard(undefined).safe, false);
  assert.equal(guard({ href: 'https://example.org' }).safe, false);
  assert.equal(guard('').safe, false);
});

test('outboundGuardOptions: the opt-in comes from settings and is ignored in production', async () => {
  const { outboundGuardOptions } = (await import('node:module')).createRequire(import.meta.url)('../../../../server/lib/outboundUrlGuard.js');
  assert.deepEqual(outboundGuardOptions(undefined, {}), { allowlist: [], allowPrivate: false });
  assert.deepEqual(outboundGuardOptions({ fhir: {} }, { NODE_ENV: 'development' }), { allowlist: [], allowPrivate: false });
  assert.equal(outboundGuardOptions({ fhir: { allowPrivateOutboundUrls: true } }, { NODE_ENV: 'development' }).allowPrivate, true);
  assert.equal(outboundGuardOptions({ fhir: { allowPrivateOutboundUrls: true } }, {}).allowPrivate, true);
  assert.equal(outboundGuardOptions({ fhir: { allowPrivateOutboundUrls: true } }, { NODE_ENV: 'production' }).allowPrivate, false);
  assert.equal(outboundGuardOptions({ fhir: { allowPrivateOutboundUrls: 'true' } }, {}).allowPrivate, false);
  assert.deepEqual(outboundGuardOptions({ fhir: { outboundFetchAllowlist: ['example.org', 7, ''] } }, {}).allowlist, ['example.org']);
  assert.deepEqual(outboundGuardOptions({ fhir: { udapFetchAllowlist: ['ca.example'] } }, {}, 'udapFetchAllowlist').allowlist, ['ca.example']);
});

// --- H1.17: IP-literal forms, DNS resolution, redirect hops

const hardened = (await import('node:module')).createRequire(import.meta.url)('../../../../server/lib/outboundUrlGuard.js');

test('IPv4-mapped, IPv4-compatible, NAT64 and 6to4 forms of private addresses are blocked', () => {
  for (const url of [
    'http://[::ffff:127.0.0.1]/x',
    'http://[::ffff:7f00:1]/x',
    'http://[::ffff:169.254.169.254]/latest/meta-data/',
    'http://[::ffff:10.0.0.1]/x',
    'http://[0:0:0:0:0:ffff:c0a8:0101]/x',
    'http://[::127.0.0.1]/x',
    'http://[64:ff9b::7f00:1]/x',
    'http://[2002:7f00:1::]/x',
    'http://[fe80::1]/x',
    'http://[fd12:3456:789a::1]/x',
    'http://[fc00::1]/x',
    'http://[ff02::1]/x',
    'http://[::]/x'
  ]) {
    assert.equal(hardened.isSafeOutboundUrl(url).safe, false, url);
  }
});

test('decimal, hex and short IPv4 spellings of loopback are blocked', () => {
  for (const url of ['http://2130706433/x', 'http://0x7f000001/x', 'http://127.1/x', 'http://0177.0.0.1/x', 'http://0/x']) {
    assert.equal(hardened.isSafeOutboundUrl(url).safe, false, url);
  }
});

test('public addresses and hostnames that merely look like IPv6 prefixes are allowed', () => {
  for (const url of [
    'https://[2606:4700:4700::1111]/x',
    'https://[::ffff:8.8.8.8]/x',
    'https://fda.gov/x',
    'https://fcbank.example.com/x',
    'https://fe80.example.org/x',
    'https://fd.example.org/x'
  ]) {
    assert.equal(hardened.isSafeOutboundUrl(url).safe, true, url);
  }
});

test('checkOutboundUrl: a public name that resolves to a private address is refused', async () => {
  const toLoopback = async function() { return [{ address: '127.0.0.1', family: 4 }]; };
  const mixed = async function() { return [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.7', family: 4 }]; };
  const mapped = async function() { return [{ address: '::ffff:169.254.169.254', family: 6 }]; };
  const toPublic = async function() { return [{ address: '93.184.216.34', family: 4 }, { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 }]; };

  assert.equal((await hardened.checkOutboundUrl('https://rebind.example.org/x', { lookup: toLoopback })).safe, false);
  assert.equal((await hardened.checkOutboundUrl('https://rebind.example.org/x', { lookup: mixed })).safe, false);
  assert.equal((await hardened.checkOutboundUrl('https://rebind.example.org/x', { lookup: mapped })).safe, false);
  const ok = await hardened.checkOutboundUrl('https://example.org/x', { lookup: toPublic });
  assert.equal(ok.safe, true);
  assert.equal(ok.addresses.length, 2);
});

test('checkOutboundUrl: a name that does not resolve is refused; a literal needs no lookup', async () => {
  const failing = async function() { throw new Error('ENOTFOUND'); };
  const empty = async function() { return []; };
  let lookups = 0;
  const counting = async function() { lookups++; return [{ address: '93.184.216.34', family: 4 }]; };

  assert.equal((await hardened.checkOutboundUrl('https://nope.example.org/x', { lookup: failing })).safe, false);
  assert.equal((await hardened.checkOutboundUrl('https://nope.example.org/x', { lookup: empty })).safe, false);
  assert.equal((await hardened.checkOutboundUrl('https://93.184.216.34/x', { lookup: counting })).safe, true);
  assert.equal((await hardened.checkOutboundUrl('http://127.0.0.1/x', { lookup: counting })).safe, false);
  assert.equal(lookups, 0);
});

test('checkOutboundUrl: the development opt-in skips the private-address checks', async () => {
  const toLoopback = async function() { return [{ address: '127.0.0.1', family: 4 }]; };
  assert.equal((await hardened.checkOutboundUrl('http://localhost:4567/x', { allowPrivate: true, lookup: toLoopback })).safe, true);
  assert.equal((await hardened.checkOutboundUrl('https://internal.example.org/x', { allowPrivate: true, lookup: toLoopback })).safe, true);
  assert.equal((await hardened.checkOutboundUrl('file:///etc/passwd', { allowPrivate: true })).safe, false);
});

function response(status, location) {
  return { status: status, ok: status >= 200 && status < 300, headers: { get: function(name) { return name.toLowerCase() === 'location' ? (location || null) : null; } } };
}
const publicLookup = async function() { return [{ address: '93.184.216.34', family: 4 }]; };

test('safeFetch: follows a redirect to a public address, by hand', async () => {
  const seen = [];
  const fetchImpl = async function(url, init) {
    seen.push({ url: url, redirect: init.redirect });
    return url.endsWith('/start') ? response(302, '/final') : response(200);
  };
  const result = await hardened.safeFetch('https://example.org/start', {}, fetchImpl, { lookup: publicLookup });
  assert.equal(result.status, 200);
  assert.deepEqual(seen.map(function(s) { return s.url; }), ['https://example.org/start', 'https://example.org/final']);
  assert.ok(seen.every(function(s) { return s.redirect === 'manual'; }));
});

test('safeFetch: a redirect to an internal address is refused before it is fetched', async () => {
  for (const target of ['http://169.254.169.254/latest/meta-data/', 'http://localhost:3000/api/rpc', 'http://[::ffff:127.0.0.1]/x', 'file:///etc/passwd']) {
    const fetched = [];
    const fetchImpl = async function(url) { fetched.push(url); return response(302, target); };
    await assert.rejects(
      hardened.safeFetch('https://example.org/start', {}, fetchImpl, { lookup: publicLookup }),
      function(error) { return error.code === 'unsafe-url'; },
      target
    );
    assert.deepEqual(fetched, ['https://example.org/start'], target);
  }
});

test('safeFetch: a redirect to a name that resolves privately is refused', async () => {
  const lookup = async function(host) { return host === 'example.org' ? [{ address: '93.184.216.34', family: 4 }] : [{ address: '10.1.2.3', family: 4 }]; };
  const fetched = [];
  const fetchImpl = async function(url) { fetched.push(url); return response(301, 'https://internal-alias.example.net/secret'); };
  await assert.rejects(hardened.safeFetch('https://example.org/start', {}, fetchImpl, { lookup: lookup }), function(error) { return error.code === 'unsafe-url'; });
  assert.equal(fetched.length, 1);
});

test('safeFetch: the first URL is checked too, and nothing is fetched when it is refused', async () => {
  let fetched = 0;
  const fetchImpl = async function() { fetched++; return response(200); };
  await assert.rejects(hardened.safeFetch('http://127.0.0.1/x', {}, fetchImpl, {}), function(error) { return error.code === 'unsafe-url'; });
  assert.equal(fetched, 0);
});

test('safeFetch: redirect loops stop after five hops', async () => {
  let fetched = 0;
  const fetchImpl = async function() { fetched++; return response(302, 'https://example.org/again'); };
  await assert.rejects(hardened.safeFetch('https://example.org/start', {}, fetchImpl, { lookup: publicLookup }), function(error) { return error.code === 'unsafe-url' && /too many redirects/.test(error.message); });
  assert.equal(fetched, 6);
});

test('safeFetch: a redirect on POST is returned, not followed', async () => {
  const fetched = [];
  const fetchImpl = async function(url) { fetched.push(url); return response(307, 'https://example.org/elsewhere'); };
  const result = await hardened.safeFetch('https://example.org/post', { method: 'POST', body: 'x' }, fetchImpl, { lookup: publicLookup });
  assert.equal(result.status, 307);
  assert.equal(fetched.length, 1);
});
