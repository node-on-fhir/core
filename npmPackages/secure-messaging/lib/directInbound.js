// npmPackages/secure-messaging/lib/directInbound.js
//
// Rules for the inbound Direct webhook routes (/direct/receive, /direct/mdn)
// (CareCommons security assessment 2026-12-23, L-cluster).
//
// The routes used to answer anyone, and "verified" a sender by asking whether
// the From header contained the text ".direct.org" anywhere, which
// "attacker@evil.example?.direct.org" satisfies. The rules here:
//
//   - the routes are off unless settings.private.secureMessaging.direct.enabled
//     is true, and refuse every request until an inbound secret is configured;
//   - a sender is accepted only when the DOMAIN of its parsed address equals,
//     or is a subdomain of, a domain on the configured allowlist. There is no
//     built-in allowlist.
//
// A domain allowlist is not certificate verification. A production Direct
// integration receives through a HISP / STA that validates the S/MIME
// signature against a trust bundle; see the note in server/direct-protocol.js.
//
// Pure, zero imports (npmPackages/secure-messaging/tests/directInbound.test.mjs).

const DOMAIN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const LOCAL_PART = /^[a-z0-9._%+-]{1,64}$/i;

// A domain as configured or parsed: lower-cased, no leading dot or wildcard,
// or null when it is not a domain name.
export function normalizeDomain(value) {
  if (typeof value !== 'string') {
    return null;
  }
  const domain = value.trim().toLowerCase().replace(/^\*?\./, '').replace(/\.$/, '');
  return DOMAIN.test(domain) ? domain : null;
}

// The domain of a From header value ("Name <user@host>" or "user@host"), or
// null when the value is not exactly one well-formed address.
export function senderDomain(fromHeader) {
  if (typeof fromHeader !== 'string' || fromHeader.length === 0 || fromHeader.length > 512) {
    return null;
  }
  let address = fromHeader.trim();
  const bracketed = address.match(/^[^<>]*<([^<>]+)>$/);
  if (bracketed) {
    address = bracketed[1].trim();
  }
  if (/[\s<>(),;:"\\]/.test(address)) {
    return null;
  }
  const parts = address.split('@');
  if (parts.length !== 2 || !LOCAL_PART.test(parts[0])) {
    return null;
  }
  return normalizeDomain(parts[1]);
}

// Whether the sender's domain is, or is a subdomain of, an allowlisted domain.
export function isTrustedSender(fromHeader, trustedDomains) {
  const domain = senderDomain(fromHeader);
  if (!domain) {
    return false;
  }
  return (Array.isArray(trustedDomains) ? trustedDomains : []).some(function(entry) {
    const trusted = normalizeDomain(entry);
    return trusted !== null && (domain === trusted || domain.endsWith('.' + trusted));
  });
}

// What the routes do with a request, from the deployment's settings
// (settings.private.secureMessaging.direct) and whether the request carried
// the configured secret.
//   { status: 404 }  the Direct feature is not enabled (default)
//   { status: 503 }  enabled, but no inbound secret is configured
//   { status: 401 }  the request did not present the secret
//   { status: 200, trustedDomains }
export function decideInbound(directSettings, secretMatches) {
  const settings = directSettings && typeof directSettings === 'object' ? directSettings : {};
  if (settings.enabled !== true) {
    return { status: 404, message: 'Not found' };
  }
  if (typeof settings.inboundSecret !== 'string' || settings.inboundSecret.length < 16) {
    return { status: 503, message: 'Direct messaging is enabled but no inbound secret is configured' };
  }
  if (secretMatches !== true) {
    return { status: 401, message: 'Authentication required' };
  }
  const trustedDomains = (Array.isArray(settings.trustedDomains) ? settings.trustedDomains : [])
    .map(normalizeDomain)
    .filter(Boolean);
  return { status: 200, trustedDomains: trustedDomains };
}

// Headers and body of a raw message. Header names are lower-cased; a line
// that is not "Name: value" is skipped.
export function parseRawMessage(rawMessage) {
  const lines = String(rawMessage === undefined || rawMessage === null ? '' : rawMessage).split(/\r?\n/);
  const headers = {};
  let bodyStart = lines.length;
  for (let index = 0; index < lines.length; index++) {
    if (lines[index] === '') {
      bodyStart = index + 1;
      break;
    }
    const separator = lines[index].indexOf(':');
    if (separator > 0) {
      const name = lines[index].slice(0, separator).trim().toLowerCase();
      // Own data properties only: a header named __proto__ must not reach the prototype.
      Object.defineProperty(headers, name, {
        value: lines[index].slice(separator + 1).trim(), enumerable: true, writable: true, configurable: true
      });
    }
  }
  return { headers: headers, body: lines.slice(bodyStart).join('\n') };
}

// The original message id and disposition an MDN reports, or null fields.
export function parseDispositionNotification(rawNotification) {
  const result = { originalMessageId: null, disposition: null };
  String(rawNotification === undefined || rawNotification === null ? '' : rawNotification).split(/\r?\n/).forEach(function(line) {
    const separator = line.indexOf(':');
    if (separator <= 0) {
      return;
    }
    const name = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();
    if (name === 'original-message-id' && value.length > 0 && value.length <= 512) {
      result.originalMessageId = value;
    }
    if (name === 'disposition') {
      result.disposition = value.toLowerCase().includes('displayed') ? 'displayed' : 'processed';
    }
  });
  return result;
}
