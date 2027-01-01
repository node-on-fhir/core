// npmPackages/byollmk/lib/llmEndpoint.js
//
// Bring-your-own-LLM endpoint validation (CareCommons security assessment
// 2026-12-23, NF-10). The caller chooses where a prompt is sent: a hosted API
// they hold a key for, or a model they run locally (Ollama on localhost or a
// private address). Loopback and private addresses are allowed on purpose.
// Refused: anything that is not http(s), URLs carrying embedded credentials,
// and cloud instance-metadata addresses.
//
// Pure and zero-dependency (bare-checkout node --test safe).

const METADATA_HOSTNAMES = [
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  'instance-data',
  'instance-data.ec2.internal'
];

// IPv6 metadata addresses, compared after expansion to eight groups.
const METADATA_IPV6 = [
  'fd00:ec2:0:0:0:0:0:254'    // AWS IMDS over IPv6 (fd00:ec2::254)
];

// Other well-known metadata IPv4 addresses outside 169.254.0.0/16.
const METADATA_IPV4 = [
  '100.100.100.200'           // Alibaba Cloud
];

const DOTTED_QUAD = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function ipv4Octets(text) {
  const match = String(text).match(DOTTED_QUAD);
  if (!match) {
    return null;
  }
  const octets = match.slice(1).map(Number);
  return octets.every(function(octet) { return octet <= 255; }) ? octets : null;
}

function expandIpv6(text) {
  if (typeof text !== 'string' || text.indexOf(':') === -1) {
    return null;
  }
  let address = text.toLowerCase().split('%')[0];
  const lastColon = address.lastIndexOf(':');
  const tail = address.slice(lastColon + 1);
  if (tail.indexOf('.') !== -1) {
    const octets = ipv4Octets(tail);
    if (!octets) {
      return null;
    }
    address = address.slice(0, lastColon + 1)
      + ((octets[0] << 8) | octets[1]).toString(16) + ':' + ((octets[2] << 8) | octets[3]).toString(16);
  }
  const halves = address.split('::');
  if (halves.length > 2) {
    return null;
  }
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 0) {
    return null;
  }
  const groups = head.concat(new Array(halves.length === 2 ? missing : 0).fill('0'), rest);
  if (groups.length !== 8 || !groups.every(function(group) { return /^[0-9a-f]{1,4}$/.test(group); })) {
    return null;
  }
  return groups.map(function(group) { return parseInt(group, 16).toString(16); });
}

function isMetadataIpv4(octets) {
  if (octets[0] === 169 && octets[1] === 254) {
    return true;
  }
  return METADATA_IPV4.includes(octets.join('.'));
}

export function isMetadataAddress(rawHost) {
  if (typeof rawHost !== 'string' || rawHost.length === 0) {
    return false;
  }
  const host = rawHost.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (METADATA_HOSTNAMES.includes(host)) {
    return true;
  }
  const octets = ipv4Octets(host);
  if (octets) {
    return isMetadataIpv4(octets);
  }
  const groups = expandIpv6(host);
  if (!groups) {
    return false;
  }
  if (METADATA_IPV6.includes(groups.join(':'))) {
    return true;
  }
  const leadingZeros = groups.slice(0, 5).every(function(group) { return group === '0'; });
  if (leadingZeros && (groups[5] === 'ffff' || groups[5] === '0')) {
    const high = parseInt(groups[6], 16);
    const low = parseInt(groups[7], 16);
    return isMetadataIpv4([high >> 8, high & 255, low >> 8, low & 255]);
  }
  return false;
}

export function checkLlmEndpoint(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    return { ok: false, reason: 'An endpoint URL is required.' };
  }
  if (rawUrl.length > 2048) {
    return { ok: false, reason: 'The endpoint URL is too long.' };
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch (parseError) {
    return { ok: false, reason: 'The endpoint is not a valid URL.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'The endpoint must be an http:// or https:// URL.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'The endpoint URL must not contain a user name or password.' };
  }
  if (!parsed.hostname) {
    return { ok: false, reason: 'The endpoint URL has no host.' };
  }
  if (isMetadataAddress(parsed.hostname)) {
    return { ok: false, reason: 'That address is a cloud metadata service, not a language model endpoint.' };
  }
  return {
    ok: true,
    base: parsed.origin + parsed.pathname.replace(/\/+$/, ''),
    origin: parsed.origin,
    host: parsed.host,
    hostname: parsed.hostname.replace(/^\[|\]$/g, '')
  };
}

export default { checkLlmEndpoint, isMetadataAddress };
