// npmPackages/smart-web-messaging/lib/utilities/navigationTarget.js
//
// Where a ui.done navigation hint may send the browser. The hint comes from
// the embedded SMART app, so its url is untrusted.
//
// The url is resolved against the page's origin by the same parser the browser
// uses, and the decision is made on the result, never on the text as it
// arrived. Text checks miss forms the browser rewrites: "/\evil.example" looks
// like a path but resolves to another site.
//
// Allowed: http(s) urls on the page's own origin, and http(s) urls whose host
// is in the operator's trusted list (settings.public.smartMessaging
// .trustedDomains; "*.example.org" covers the domain and its subdomains).
//
// Pure and CommonJS
// (tests/unit/npmPackages/smart-web-messaging/lib/utilities/navigationTarget.test.mjs).

function hostIsTrusted(hostname, trustedDomains) {
  if (typeof hostname !== 'string' || hostname.length === 0 || !Array.isArray(trustedDomains)) {
    return false;
  }
  const host = hostname.toLowerCase();
  return trustedDomains.some(function(entry) {
    if (typeof entry !== 'string' || entry.length === 0) {
      return false;
    }
    const domain = entry.toLowerCase();
    if (domain.startsWith('*.')) {
      const baseDomain = domain.slice(2);
      return baseDomain.length > 0 && (host === baseDomain || host.endsWith('.' + baseDomain));
    }
    return host === domain;
  });
}

// The absolute url to navigate to, or null when the hint must be refused.
// pageOrigin is window.location.origin.
function resolveNavigationTarget(url, pageOrigin, trustedDomains) {
  if (typeof url !== 'string' || url.length === 0 || typeof pageOrigin !== 'string' || pageOrigin.length === 0) {
    return null;
  }
  let resolved;
  try {
    resolved = new URL(url, pageOrigin);
  } catch (error) {
    // Not a url the browser could navigate to: refused like any other bad hint.
    return null;
  }
  if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
    return null;
  }
  if (resolved.origin === pageOrigin) {
    return resolved.href;
  }
  if (hostIsTrusted(resolved.hostname, trustedDomains)) {
    return resolved.href;
  }
  return null;
}

module.exports = { resolveNavigationTarget, hostIsTrusted };
