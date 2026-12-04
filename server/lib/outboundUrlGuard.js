// server/lib/outboundUrlGuard.js
//
// CR-10 remediation (security audit 2026-07-01): validate a URL before the
// server fetches it, so a caller-controlled URL (e.g. a UDAP certificate's
// authorityInfoAccess / cRLDistributionPoints extension) cannot make the server
// reach internal targets — cloud metadata (169.254.169.254), loopback, or
// RFC-1918 private ranges (SSRF).
//
// CommonJS module (require + module.exports), NOT ESM export — dual-context
// (Meteor bundle + node --test on CI's node 20). See memory
// dual-context-lib-must-be-cjs.
// TODO(node24): revert to ESM export once CI runs Node >=24 (Meteor 3.6+).
//
// isSafeOutboundUrl validates the URL's literal host (synchronous).
// checkOutboundUrl adds a DNS check, and safeFetch re-checks every redirect
// hop. Residual: the check and the fetch resolve the name separately, so a
// DNS answer that changes in between (rebinding) is not caught; that needs
// the socket pinned to the checked address.

const net = require('net');
const dns = require('dns');

function isPrivateIpv4(address) {
  const parts = address.split('.').map(function(part) { return parseInt(part, 10); });
  const a = parts[0];
  const b = parts[1];
  if (a === 0) { return true; }                        // 0.0.0.0/8
  if (a === 127) { return true; }                      // loopback
  if (a === 10) { return true; }                       // private
  if (a === 172 && b >= 16 && b <= 31) { return true; }// private
  if (a === 192 && b === 168) { return true; }         // private
  if (a === 169 && b === 254) { return true; }         // link-local (IMDS)
  if (a === 100 && b >= 64 && b <= 127) { return true; }// CGNAT 100.64/10
  if (a === 192 && b === 0 && parts[2] === 0) { return true; } // 192.0.0.0/24 protocol assignments
  if (a === 198 && (b === 18 || b === 19)) { return true; }    // benchmarking
  if (a >= 224) { return true; }                       // multicast / reserved
  return false;
}

// Expand an IPv6 literal to its eight 16-bit groups, or null.
function ipv6Groups(address) {
  let text = address;
  const zone = text.indexOf('%');
  if (zone !== -1) { text = text.slice(0, zone); }
  // A trailing dotted quad ("::ffff:127.0.0.1") becomes two groups.
  const lastColon = text.lastIndexOf(':');
  const tail = text.slice(lastColon + 1);
  if (tail.includes('.')) {
    if (net.isIP(tail) !== 4) { return null; }
    const quad = tail.split('.').map(function(part) { return parseInt(part, 10); });
    text = text.slice(0, lastColon + 1) + ((quad[0] << 8) | quad[1]).toString(16) + ':' + ((quad[2] << 8) | quad[3]).toString(16);
  }
  const halves = text.split('::');
  if (halves.length > 2) { return null; }
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 0) { return null; }
  const groups = head.concat(new Array(halves.length === 2 ? missing : 0).fill('0'), rest).map(function(group) { return parseInt(group, 16); });
  if (groups.length !== 8 || groups.some(function(group) { return Number.isNaN(group) || group < 0 || group > 0xffff; })) { return null; }
  return groups;
}

function embeddedIpv4(groups, firstIndex) {
  return [groups[firstIndex] >> 8, groups[firstIndex] & 0xff, groups[firstIndex + 1] >> 8, groups[firstIndex + 1] & 0xff].join('.');
}

function isPrivateIpv6(address) {
  const groups = ipv6Groups(address);
  if (!groups) { return true; }                         // unreadable: refuse
  const allZeroTo = function(count) { return groups.slice(0, count).every(function(group) { return group === 0; }); };
  if (allZeroTo(7) && (groups[7] === 0 || groups[7] === 1)) { return true; }   // :: and ::1
  if (allZeroTo(5) && groups[5] === 0xffff) { return isPrivateIpv4(embeddedIpv4(groups, 6)); } // ::ffff:a.b.c.d (IPv4-mapped)
  if (allZeroTo(6)) { return isPrivateIpv4(embeddedIpv4(groups, 6)); }         // ::a.b.c.d (IPv4-compatible)
  if (groups[0] === 0x64 && groups[1] === 0xff9b) { return isPrivateIpv4(embeddedIpv4(groups, 6)); } // 64:ff9b::/96 NAT64
  if (groups[0] === 0x2002) { return isPrivateIpv4(embeddedIpv4(groups, 1)); } // 2002::/16 6to4
  if ((groups[0] & 0xffc0) === 0xfe80) { return true; }  // fe80::/10 link-local
  if ((groups[0] & 0xfe00) === 0xfc00) { return true; }  // fc00::/7 unique-local
  if ((groups[0] & 0xff00) === 0xff00) { return true; }  // ff00::/8 multicast
  return false;
}

// True for an IPv4/IPv6 LITERAL in a loopback / private / link-local / reserved
// range that must never be reachable from a server-side fetch. A hostname
// (anything that is not an IP literal) is never matched here: "fda.gov" is not
// an fd00::/8 address.
function isPrivateOrReservedIp(host) {
  const literal = String(host).replace(/^\[/, '').replace(/\]$/, '');
  const family = net.isIP(literal.split('%')[0]);
  if (family === 4) { return isPrivateIpv4(literal); }
  if (family === 6) { return isPrivateIpv6(literal.toLowerCase()); }
  return false;
}

// True for hostnames that conventionally resolve to internal infrastructure.
function isInternalHostname(host) {
  const h = host.toLowerCase();
  if (h === 'localhost') { return true; }
  if (h === 'metadata.google.internal') { return true; }
  if (h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.localdomain')) { return true; }
  return false;
}

// Validate a URL for server-side fetching.
//   rawUrl    — the candidate URL string
//   allowlist — optional array of hostnames; when non-empty, the host MUST match
//               one (exact, or as a dot-suffix — 'ca.example.com' allows
//               'certs.ca.example.com'). Internal/private targets are blocked
//               regardless of the allowlist.
//   allowPrivate — development opt-in: when exactly true, loopback / private /
//               internal targets are allowed (a local test server, a local
//               Inferno). The caller decides when that is permitted; it must
//               never be true in production. The scheme check and the
//               allowlist still apply.
// Returns { safe: boolean, reason: string }. Never throws.
function isSafeOutboundUrl(rawUrl, { allowlist = [], allowPrivate = false } = {}) {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0) {
    return { safe: false, reason: 'unparseable url' };
  }
  let url;
  try {
    url = new URL(rawUrl);
  } catch (parseError) {
    return { safe: false, reason: 'unparseable url' };
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { safe: false, reason: 'non-http(s) scheme: ' + url.protocol };
  }

  const host = url.hostname;
  if (!host) {
    return { safe: false, reason: 'no host' };
  }
  if (url.username || url.password) {
    return { safe: false, reason: 'credentials in url' };
  }
  if (allowPrivate !== true) {
    if (isInternalHostname(host)) {
      return { safe: false, reason: 'internal hostname: ' + host };
    }
    if (isPrivateOrReservedIp(host)) {
      return { safe: false, reason: 'private/reserved address: ' + host };
    }
  }

  if (Array.isArray(allowlist) && allowlist.length > 0) {
    const matched = allowlist.some(function(entry) {
      return host === entry || host.endsWith('.' + entry);
    });
    if (!matched) {
      return { safe: false, reason: 'host not in allowlist: ' + host };
    }
  }

  return { safe: true, reason: 'ok' };
}

// Options for isSafeOutboundUrl from application settings and the process
// environment. `settings.private.fhir.allowPrivateOutboundUrls: true` is the
// development opt-in and is ignored when NODE_ENV is production.
function outboundGuardOptions(settingsPrivate, env, allowlistSetting) {
  const fhir = (settingsPrivate && settingsPrivate.fhir) || {};
  const configuredAllowlist = fhir[allowlistSetting || 'outboundFetchAllowlist'];
  return {
    allowlist: Array.isArray(configuredAllowlist) ? configuredAllowlist.filter(function(entry) { return typeof entry === 'string' && entry.length > 0; }) : [],
    allowPrivate: fhir.allowPrivateOutboundUrls === true && !(env && env.NODE_ENV === 'production')
  };
}

// The URL check above plus a DNS check: every address the hostname resolves
// to must be public (unless the development opt-in is on). A public-looking
// name that points at 127.0.0.1 or a private network is refused.
//   options.lookup — injectable resolver for tests: async (hostname) =>
//                    [{ address, family }]
// Returns { safe, reason, addresses? }. Never throws.
async function checkOutboundUrl(rawUrl, options) {
  const settings = options || {};
  const literalCheck = isSafeOutboundUrl(rawUrl, settings);
  if (!literalCheck.safe) {
    return literalCheck;
  }
  if (settings.allowPrivate === true) {
    return literalCheck;
  }
  const host = new URL(rawUrl).hostname.replace(/^\[/, '').replace(/\]$/, '');
  if (net.isIP(host) !== 0) {
    return literalCheck;                               // a literal: already checked
  }
  const lookup = typeof settings.lookup === 'function'
    ? settings.lookup
    : function(hostname) { return dns.promises.lookup(hostname, { all: true }); };
  let addresses;
  try {
    addresses = await lookup(host);
  } catch (lookupError) {
    return { safe: false, reason: 'hostname did not resolve: ' + host };
  }
  if (!Array.isArray(addresses) || addresses.length === 0) {
    return { safe: false, reason: 'hostname did not resolve: ' + host };
  }
  for (const entry of addresses) {
    const address = entry && entry.address;
    if (typeof address !== 'string' || net.isIP(address) === 0 || isPrivateOrReservedIp(address)) {
      return { safe: false, reason: 'hostname resolves to a private/reserved address: ' + host };
    }
  }
  return { safe: true, reason: 'ok', addresses: addresses.map(function(entry) { return entry.address; }) };
}

const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = [301, 302, 303, 307, 308];

// Fetch a caller-supplied URL without letting a redirect lead somewhere the
// first URL would not have been allowed to go. Redirects are followed by hand
// (GET and HEAD only, at most five hops), and every hop is checked like the
// first URL. A redirect on any other method is returned to the caller as it
// is, never followed.
//   fetchImpl — the fetch to use (meteor/fetch in the app, a stub in tests)
//   options   — as for checkOutboundUrl
// Throws an Error with .code === 'unsafe-url' when a URL is refused.
//
// Residual: the address is checked and then fetched by name, so a DNS answer
// that changes between the two is not caught (that needs the socket pinned to
// the checked address).
async function safeFetch(rawUrl, init, fetchImpl, options) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('safeFetch needs a fetch implementation');
  }
  const requestInit = Object.assign({}, init || {}, { redirect: 'manual' });
  const method = String(requestInit.method || 'GET').toUpperCase();
  let currentUrl = rawUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const check = await checkOutboundUrl(currentUrl, options);
    if (!check.safe) {
      const refused = new Error('unsafe outbound url: ' + check.reason);
      refused.code = 'unsafe-url';
      refused.reason = check.reason;
      throw refused;
    }
    const response = await fetchImpl(currentUrl, requestInit);
    const status = response && response.status;
    if (!REDIRECT_STATUSES.includes(status)) {
      return response;
    }
    if (method !== 'GET' && method !== 'HEAD') {
      return response;
    }
    const location = response.headers && typeof response.headers.get === 'function' ? response.headers.get('location') : null;
    if (!location) {
      return response;
    }
    try {
      currentUrl = new URL(location, currentUrl).toString();
    } catch (locationError) {
      const badLocation = new Error('unsafe outbound url: unparseable redirect');
      badLocation.code = 'unsafe-url';
      badLocation.reason = 'unparseable redirect';
      throw badLocation;
    }
  }
  const tooMany = new Error('unsafe outbound url: too many redirects');
  tooMany.code = 'unsafe-url';
  tooMany.reason = 'too many redirects';
  throw tooMany;
}

module.exports = { isSafeOutboundUrl, outboundGuardOptions, checkOutboundUrl, safeFetch, isPrivateOrReservedIp };
