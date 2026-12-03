// server/lib/inboundRequestRedaction.js
//
// What is safe to keep when an inbound HTTP request is recorded in the
// InboundRequests collection (settings.private.fhir.inboundQueue). Credentials
// are replaced with a marker before the record is stored: authorization and
// cookie headers, and body / query fields that carry a secret, a token, an
// authorization code or a signed assertion.
//
// Pure and CommonJS: loaded by the Meteor server bundle and by `node --test`
// (tests/unit/server/lib/inboundRequestRedaction.test.mjs).

const REDACTED = '[redacted]';

const SENSITIVE_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'session',
  'x-api-key',
  'x-auth-token',
  'x-csrf-token',
  'x-provenance'
]);

// Field names (body, query, nested objects) whose value is a credential.
// Matches client_secret, password, access_token, refresh_token, id_token,
// token, client_assertion, assertion, code, code_verifier, software_statement,
// privateKey, private_key, privateKeyPem, apiKey, api_key, authorization.
const SENSITIVE_FIELD = /(secret|passw(or)?d|token|assertion|^code$|code_verifier|software_statement|private_?key|api_?key|authorization|credential)/i;

const MAX_DEPTH = 8;

function isSensitiveField(name) {
  return typeof name === 'string' && SENSITIVE_FIELD.test(name);
}

function redactValue(value, depth) {
  if (depth > MAX_DEPTH) {
    return REDACTED;
  }
  if (Array.isArray(value)) {
    return value.map(function(item) { return redactValue(item, depth + 1); });
  }
  if (value && typeof value === 'object') {
    if (Buffer.isBuffer(value)) {
      return REDACTED;
    }
    const copy = {};
    Object.keys(value).forEach(function(key) {
      copy[key] = isSensitiveField(key) ? REDACTED : redactValue(value[key], depth + 1);
    });
    return copy;
  }
  return value;
}

// name=value pairs in a query string or a form-encoded body.
function redactPairs(text) {
  return text.replace(/([^&=?#\s]+)=([^&#\s]*)/g, function(match, name) {
    let decoded = name;
    try { decoded = decodeURIComponent(name); } catch (error) { /* keep raw name */ }
    return isSensitiveField(decoded) ? name + '=' + REDACTED : match;
  });
}

function redactUrl(url) {
  if (typeof url !== 'string') {
    return url;
  }
  const queryStart = url.indexOf('?');
  if (queryStart === -1) {
    return url;
  }
  return url.slice(0, queryStart + 1) + redactPairs(url.slice(queryStart + 1));
}

function redactHeaders(headers) {
  if (!headers || typeof headers !== 'object') {
    return headers;
  }
  const copy = {};
  Object.keys(headers).forEach(function(name) {
    copy[name] = SENSITIVE_HEADERS.has(name.toLowerCase()) || isSensitiveField(name) ? REDACTED : headers[name];
  });
  return copy;
}

// A string body is form-encoded text, JSON text, or a bare token (a JWT
// posted as text/plain). Anything that is not clearly name=value pairs or
// JSON is replaced whole.
function redactBody(body) {
  if (typeof body !== 'string') {
    return redactValue(body, 0);
  }
  const trimmed = body.trim();
  if (trimmed === '') {
    return body;
  }
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.stringify(redactValue(JSON.parse(trimmed), 0));
    } catch (error) {
      return REDACTED;
    }
  }
  if (/^[^=&\s]+=/.test(trimmed)) {
    return redactPairs(body);
  }
  return REDACTED;
}

// Returns a new record; the request object is not changed.
function redactInboundRequest(request) {
  const source = request && typeof request === 'object' ? request : {};
  const record = {};
  if (source.method !== undefined) { record.method = source.method; }
  if (source.url !== undefined) { record.url = redactUrl(source.url); }
  if (source.originalUrl !== undefined) { record.originalUrl = redactUrl(source.originalUrl); }
  if (source.body !== undefined) { record.body = redactBody(source.body); }
  if (source.query !== undefined) { record.query = redactValue(source.query, 0); }
  if (source.headers !== undefined) { record.headers = redactHeaders(source.headers); }
  return record;
}

module.exports = {
  REDACTED,
  isSensitiveField,
  redactHeaders,
  redactUrl,
  redactBody,
  redactInboundRequest
};
