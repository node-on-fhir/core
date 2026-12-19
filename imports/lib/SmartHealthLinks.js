// imports/lib/SmartHealthLinks.js
// Pure SMART Health Cards (shc:/) & SMART Health Links (shlink:/) library
// with Post-Quantum QR capacity guard and AES-256-GCM JWE encryption.
//
// CommonJS (dual-context: Meteor client/server bundle + node --test).
//
// References:
//  - SMART Health Cards Framework (https://spec.smarthealth.cards/)
//  - SMART Health Links (https://docs.smarthealthit.org/smart-health-links/)
//  - Post-Quantum Crypto & SHC QR limits (Josh Mandel / lab.smarthealth.cards):
//    ML-DSA-65 (3,309 B) and ML-DSA-87 (4,627 B) signatures exceed the hard
//    Version 40-L QR ceiling (2,879 B) and practical mobile scan ceiling (~2,000 B),
//    so PQC-signed cards should travel inside quantum-durable AES-256-GCM
//    SMART Health Links (shlink:/), keeping the QR code ~160 bytes.

const crypto = require('crypto');
const zlib = require('zlib');

// QR & PQC capacity constants
const QR_MAX_BYTES = 2879;            // Hard Version 40-L binary ceiling
const QR_COMFORTABLE_BYTES = 2000;    // Practical mobile camera scan ceiling
const SHC_SINGLE_CHUNK_MAX_CHARS = 1195; // SHC spec single-QR numeric threshold
const SHC_CHUNK_SIZE = 1191;          // SHC spec multi-chunk split size

const PQC_SIGNATURE_SIZES = {
  'ML-DSA-44': 2420,
  'ML-DSA-65': 3309,
  'ML-DSA-87': 4627
};

/**
 * Assess whether a JWS or payload fits comfortably in a single offline QR code,
 * or whether a quantum-durable SMART Health Link (shlink:/) is recommended.
 */
function assessQrCapacity(jwsOrPayload, algorithm) {
  const text = typeof jwsOrPayload === 'string'
    ? jwsOrPayload
    : (Buffer.isBuffer(jwsOrPayload) ? jwsOrPayload.toString('utf8') : JSON.stringify(jwsOrPayload || ''));
  const byteLength = Buffer.byteLength(text, 'utf8');
  const alg = String(algorithm || '');
  const pqcSigBytes = PQC_SIGNATURE_SIZES[alg] || 0;
  const chunkCount = Math.max(1, Math.ceil(text.length / SHC_CHUNK_SIZE));

  if (pqcSigBytes > 0 && byteLength > SHC_SINGLE_CHUNK_MAX_CHARS) {
    return {
      fitsSingleQr: false,
      exceedsHardQrLimit: byteLength > QR_MAX_BYTES,
      recommendedTransport: 'shlink',
      byteLength: byteLength,
      chunkCount: chunkCount,
      algorithm: alg,
      reason: alg + ' signature (' + pqcSigBytes + ' B) produces a ' + byteLength +
        '-byte JWS that exceeds single-QR capacity (' + SHC_SINGLE_CHUNK_MAX_CHARS +
        ' chars / ' + QR_COMFORTABLE_BYTES + ' B comfortable scan ceiling). Use a quantum-durable AES-256-GCM SMART Health Link (shlink:/).'
    };
  }

  if (byteLength > QR_COMFORTABLE_BYTES || text.length > SHC_SINGLE_CHUNK_MAX_CHARS) {
    return {
      fitsSingleQr: false,
      exceedsHardQrLimit: byteLength > QR_MAX_BYTES,
      recommendedTransport: 'shlink',
      byteLength: byteLength,
      chunkCount: chunkCount,
      algorithm: alg || 'unknown',
      reason: 'Payload (' + byteLength + ' bytes, ' + chunkCount + ' QR chunks) exceeds single-QR comfort ceiling. SMART Health Link (shlink:/) recommended.'
    };
  }

  return {
    fitsSingleQr: true,
    exceedsHardQrLimit: false,
    recommendedTransport: 'shc',
    byteLength: byteLength,
    chunkCount: 1,
    algorithm: alg || 'unknown',
    reason: 'Fits in a single scannable SMART Health Card QR code.'
  };
}

// ---------------------------------------------------------------------------
// SMART Health Cards (shc:/) numeric encoding / decoding + raw DEFLATE
// ---------------------------------------------------------------------------

function deflatePayload(payloadObj) {
  const json = typeof payloadObj === 'string' ? payloadObj : JSON.stringify(payloadObj);
  return zlib.deflateRawSync(Buffer.from(json, 'utf8'));
}

function inflatePayload(buffer) {
  const inflated = zlib.inflateRawSync(buffer);
  return JSON.parse(inflated.toString('utf8'));
}

function jwsToNumericDigits(jws) {
  let digits = '';
  for (let i = 0; i < jws.length; i++) {
    const code = jws.charCodeAt(i) - 45;
    if (code < 0 || code > 99) {
      throw new Error('Invalid character in JWS for SHC numeric encoding at index ' + i);
    }
    digits += code < 10 ? ('0' + code) : String(code);
  }
  return digits;
}

function numericDigitsToJws(digits) {
  if (!digits || digits.length % 2 !== 0 || !/^\d+$/.test(digits)) {
    throw new Error('Invalid SHC numeric payload');
  }
  let jws = '';
  for (let i = 0; i < digits.length; i += 2) {
    const num = parseInt(digits.slice(i, i + 2), 10);
    jws += String.fromCharCode(num + 45);
  }
  return jws;
}

/**
 * Encode a compact JWS string into one or more shc:/ QR URIs.
 * Single chunk: shc:/<digits>
 * Multi-chunk:  shc:/<1-based index>/<total>/<digits>
 */
function encodeShcToNumeric(jws) {
  if (typeof jws !== 'string' || !jws) {
    throw new Error('JWS string is required');
  }
  if (jws.length <= SHC_SINGLE_CHUNK_MAX_CHARS) {
    return ['shc:/' + jwsToNumericDigits(jws)];
  }
  const chunks = [];
  const total = Math.ceil(jws.length / SHC_CHUNK_SIZE);
  const chunkLen = Math.ceil(jws.length / total);
  for (let i = 0; i < total; i++) {
    const slice = jws.slice(i * chunkLen, (i + 1) * chunkLen);
    chunks.push('shc:/' + (i + 1) + '/' + total + '/' + jwsToNumericDigits(slice));
  }
  return chunks;
}

/**
 * Decode one or more shc:/ QR URIs back into the compact JWS string.
 */
function decodeShcFromNumeric(shcUris) {
  const list = Array.isArray(shcUris) ? shcUris : [shcUris];
  if (list.length === 0) throw new Error('At least one shc:/ URI is required');

  if (list.length === 1 && /^shc:\/\d+$/.test(list[0])) {
    return numericDigitsToJws(list[0].slice(5));
  }

  const parsed = list.map(function(uri) {
    const m = String(uri).match(/^shc:\/(\d+)\/(\d+)\/(\d+)$/);
    if (!m) throw new Error('Malformed multi-chunk shc:/ URI');
    return { index: parseInt(m[1], 10), total: parseInt(m[2], 10), digits: m[3] };
  });

  const total = parsed[0].total;
  if (parsed.length !== total) {
    throw new Error('Expected ' + total + ' SHC chunks, got ' + parsed.length);
  }
  parsed.sort(function(a, b) { return a.index - b.index; });
  return parsed.map(function(p) { return numericDigitsToJws(p.digits); }).join('');
}

function buildVerifiableCredentialPayload(options) {
  const issuer = options.issuer;
  const fhirBundle = options.fhirBundle;
  const nbf = options.nbf || Math.floor(Date.now() / 1000);
  const types = options.types || ['https://smarthealth.cards#health-card'];

  return {
    iss: issuer,
    nbf: nbf,
    vc: {
      type: types,
      credentialSubject: {
        fhirVersion: '4.0.1',
        fhirBundle: fhirBundle
      }
    }
  };
}

// ---------------------------------------------------------------------------
// SMART Health Links (shlink:/) — Quantum-Durable AES-256-GCM JWE
// ---------------------------------------------------------------------------

/** Generate a 32-byte (256-bit) random symmetric key encoded as base64url. */
function generateShlKey() {
  return crypto.randomBytes(32).toString('base64url');
}

/**
 * Encrypt plaintext (string or Buffer) into a Compact JWE (alg: dir, enc: A256GCM)
 * per the SMART Health Links specification.
 */
function encryptShlPayload(plaintext, base64urlKey, contentType) {
  const keyBuf = Buffer.from(base64urlKey, 'base64url');
  if (keyBuf.length !== 32) {
    throw new Error('SMART Health Link key must be 32 bytes (256 bits)');
  }
  const protectedHeader = {
    alg: 'dir',
    enc: 'A256GCM'
  };
  if (contentType) {
    protectedHeader.cty = contentType;
  }

  const encodedHeader = Buffer.from(JSON.stringify(protectedHeader), 'utf8').toString('base64url');
  const iv = crypto.randomBytes(12); // 96-bit IV per RFC 7518 §5.3
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, iv);
  cipher.setAAD(Buffer.from(encodedHeader, 'ascii'));

  const input = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(String(plaintext), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(input), cipher.final()]);
  const authTag = cipher.getAuthTag();

  // Compact JWE: header..iv.ciphertext.tag (empty encrypted key for alg=dir)
  return [
    encodedHeader,
    '',
    iv.toString('base64url'),
    ciphertext.toString('base64url'),
    authTag.toString('base64url')
  ].join('.');
}

/**
 * Decrypt a Compact JWE (alg: dir, enc: A256GCM) using the 32-byte base64url SHL key.
 */
function decryptShlPayload(jweCompact, base64urlKey) {
  const parts = String(jweCompact || '').split('.');
  if (parts.length !== 5) {
    throw new Error('Invalid Compact JWE format');
  }
  const [encodedHeader, encryptedKey, encodedIv, encodedCiphertext, encodedTag] = parts;
  if (encryptedKey !== '') {
    throw new Error('Expected empty encrypted key for alg=dir JWE');
  }
  const header = JSON.parse(Buffer.from(encodedHeader, 'base64url').toString('utf8'));
  if (header.alg !== 'dir' || header.enc !== 'A256GCM') {
    throw new Error('Unsupported JWE algorithm/encoding: ' + header.alg + '/' + header.enc);
  }
  const keyBuf = Buffer.from(base64urlKey, 'base64url');
  if (keyBuf.length !== 32) {
    throw new Error('SMART Health Link key must be 32 bytes (256 bits)');
  }

  const iv = Buffer.from(encodedIv, 'base64url');
  const ciphertext = Buffer.from(encodedCiphertext, 'base64url');
  const authTag = Buffer.from(encodedTag, 'base64url');

  const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf, iv);
  decipher.setAAD(Buffer.from(encodedHeader, 'ascii'));
  decipher.setAuthTag(authTag);

  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  return { plaintext: plaintext, header: header };
}

/**
 * Encode a SMART Health Link payload into a shlink:/ URI (or viewerUrl#shlink:/...).
 */
function encodeShlinkUri(payload, viewerBaseUrl) {
  if (!payload || !payload.url || !payload.key) {
    throw new Error('SHL payload requires url and key');
  }
  const body = {
    url: payload.url,
    key: payload.key,
    v: payload.v || 1
  };
  if (payload.exp) body.exp = payload.exp;
  if (payload.flag) body.flag = payload.flag;
  if (payload.label) body.label = String(payload.label).slice(0, 80);

  const shlink = 'shlink:/' + Buffer.from(JSON.stringify(body), 'utf8').toString('base64url');
  if (viewerBaseUrl) {
    return String(viewerBaseUrl).replace(/#.*$/, '') + '#' + shlink;
  }
  return shlink;
}

/**
 * Decode a shlink:/ URI (raw or embedded after # in a viewer URL).
 */
function decodeShlinkUri(uri) {
  const str = String(uri || '').trim();
  const idx = str.indexOf('shlink:/');
  if (idx === -1) {
    throw new Error('Not a valid shlink:/ URI');
  }
  const encoded = str.slice(idx + 'shlink:/'.length);
  const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  if (!parsed.url || !parsed.key) {
    throw new Error('Decoded SHL payload is missing required url or key');
  }
  return parsed;
}

module.exports = {
  QR_MAX_BYTES,
  QR_COMFORTABLE_BYTES,
  SHC_SINGLE_CHUNK_MAX_CHARS,
  SHC_CHUNK_SIZE,
  PQC_SIGNATURE_SIZES,
  assessQrCapacity,
  deflatePayload,
  inflatePayload,
  encodeShcToNumeric,
  decodeShcFromNumeric,
  buildVerifiableCredentialPayload,
  generateShlKey,
  encryptShlPayload,
  decryptShlPayload,
  encodeShlinkUri,
  decodeShlinkUri
};
