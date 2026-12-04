// server/lib/requestBodyLimit.js
//
// The largest request body the app-wide body parsers accept. The default is
// 50 MB; an operator can set settings.private.fhir.maxRequestBodySize (for
// example "200mb") for deployments that post larger bundles. Values that are
// not a plain size, and anything above the ceiling, fall back to the default.
//
// Pure and CommonJS (tests/unit/server/lib/requestBodyLimit.test.mjs).

const DEFAULT_BODY_LIMIT = '50mb';
const CEILING_BYTES = 500 * 1024 * 1024;
const UNITS = { b: 1, kb: 1024, mb: 1024 * 1024, gb: 1024 * 1024 * 1024 };

function toBytes(size) {
  if (typeof size !== 'string') {
    return null;
  }
  const match = /^(\d+(?:\.\d+)?)\s*(b|kb|mb|gb)$/i.exec(size.trim());
  if (!match) {
    return null;
  }
  return Math.floor(parseFloat(match[1]) * UNITS[match[2].toLowerCase()]);
}

function resolveBodyLimit(configured) {
  const bytes = toBytes(configured);
  if (bytes === null || bytes <= 0 || bytes > CEILING_BYTES) {
    return DEFAULT_BODY_LIMIT;
  }
  return configured.trim().toLowerCase().replace(/\s+/g, '');
}

module.exports = { DEFAULT_BODY_LIMIT, CEILING_BYTES, toBytes, resolveBodyLimit };
