// server/lib/TokenSigner.js
//
// The one place where this server signs and verifies JSON Web Tokens. Every
// call site goes through here, so the set of algorithms, the rule that a
// verifier must name the algorithms it accepts, and (from Phase 3 of the
// post-quantum work) the ML-DSA signature path are decided in one module.
//
// For the classic algorithms (RS256, RS384, ES256, HS256, ...) this delegates
// to jsonwebtoken, unchanged: same inputs, same tokens, same errors.
// ML-DSA-44 / 65 / 87 (RFC 9964) are signed and verified here with
// node:crypto; they need Node 24.7 or later.
//
// CommonJS: loaded by the Meteor server bundle and by `node --test`
// (tests/unit/server/lib/TokenSigner.test.mjs).

const jwt = require('jsonwebtoken');
const crypto = require('crypto');

// ML-DSA (FIPS 204) signature algorithms, by their JOSE names (RFC 9964).
const ML_DSA_ALGORITHMS = ['ML-DSA-44', 'ML-DSA-65', 'ML-DSA-87'];

// Signing options the ML-DSA path understands. Anything else is refused
// rather than silently ignored.
const ML_DSA_SIGN_OPTIONS = ['algorithm', 'header', 'keyid', 'expiresIn', 'noTimestamp'];

function isMlDsa(algorithm) {
  return typeof algorithm === 'string' && ML_DSA_ALGORITHMS.includes(algorithm);
}

function base64url(input) {
  return Buffer.from(input).toString('base64url');
}

// A key given as a KeyObject, a PEM string or a JWK object, as a KeyObject of
// the wanted kind. Throws when it cannot be read.
function toKeyObject(key, kind) {
  if (key instanceof crypto.KeyObject) {
    if (kind === 'public' && key.type === 'private') {
      return crypto.createPublicKey(key);
    }
    return key;
  }
  const isJwk = key && typeof key === 'object' && !Buffer.isBuffer(key) && typeof key.kty === 'string';
  const input = isJwk ? { key: key, format: 'jwk' } : key;
  return kind === 'private' ? crypto.createPrivateKey(input) : crypto.createPublicKey(input);
}

// The key must be an ML-DSA key of exactly the parameter set the algorithm
// names: an ML-DSA-65 token is never checked with an ML-DSA-87 or RSA key.
function mlDsaKey(key, kind, algorithm) {
  let keyObject;
  try {
    keyObject = toKeyObject(key, kind);
  } catch (keyError) {
    throw new jwt.JsonWebTokenError('the key cannot be used for ' + algorithm);
  }
  if (keyObject.type !== kind || keyObject.asymmetricKeyType !== algorithm.toLowerCase()) {
    throw new jwt.JsonWebTokenError('the key is not an ' + algorithm + ' ' + kind + ' key');
  }
  return keyObject;
}

// "300", 300, "5m", "1h", "30s", "7d" -> seconds
function secondsFrom(expiresIn) {
  if (typeof expiresIn === 'number' && Number.isFinite(expiresIn) && expiresIn > 0) {
    return Math.floor(expiresIn);
  }
  const match = typeof expiresIn === 'string' ? /^(\d+)\s*(s|m|h|d)?$/.exec(expiresIn.trim()) : null;
  if (!match) {
    throw new Error('"expiresIn" should be a number of seconds or a string such as "5m", "1h", "7d"');
  }
  return parseInt(match[1], 10) * { s: 1, m: 60, h: 3600, d: 86400 }[match[2] || 's'];
}

function signMlDsa(payload, key, options) {
  const algorithm = options.algorithm;
  Object.keys(options).forEach(function(name) {
    if (!ML_DSA_SIGN_OPTIONS.includes(name)) {
      throw new Error('signing option "' + name + '" is not supported for ' + algorithm);
    }
  });
  const privateKey = mlDsaKey(key, 'private', algorithm);

  const isObjectPayload = payload !== null && typeof payload === 'object' && !Buffer.isBuffer(payload);
  let body;
  if (isObjectPayload) {
    const claims = Object.assign({}, payload);
    const now = Math.floor(Date.now() / 1000);
    if (claims.iat === undefined && options.noTimestamp !== true) {
      claims.iat = now;
    }
    if (options.expiresIn !== undefined) {
      if (claims.exp !== undefined) {
        throw new Error('Bad "options.expiresIn" option the payload already has an "exp" property.');
      }
      claims.exp = (typeof claims.iat === 'number' ? claims.iat : now) + secondsFrom(options.expiresIn);
    }
    body = JSON.stringify(claims);
  } else if (typeof payload === 'string' || Buffer.isBuffer(payload)) {
    if (options.expiresIn !== undefined) {
      throw new Error('invalid expiresIn option for string payload');
    }
    body = payload;
  } else {
    throw new Error('payload is required');
  }

  // The caller may add header fields; `alg` is always the signer's.
  const header = Object.assign({}, isObjectPayload ? { typ: 'JWT' } : {}, options.keyid !== undefined ? { kid: options.keyid } : {}, options.header || {});
  const ordered = Object.assign({ alg: algorithm }, header, { alg: algorithm });

  const signingInput = base64url(JSON.stringify(ordered)) + '.' + base64url(body);
  const signature = crypto.sign(null, Buffer.from(signingInput), privateKey);
  return signingInput + '.' + base64url(signature);
}

const ML_DSA_UNSUPPORTED_VERIFY_OPTIONS = ['audience', 'issuer', 'subject', 'jwtid', 'nonce', 'maxAge', 'complete'];

function verifyMlDsa(token, key, options, header, parts) {
  const algorithm = header.alg;
  const publicKey = mlDsaKey(key, 'public', algorithm);
  // jsonwebtoken checks these for the classic algorithms. They are not
  // implemented here, so a caller that asks for one is refused rather than
  // given an unchecked token.
  for (const unsupported of ML_DSA_UNSUPPORTED_VERIFY_OPTIONS) {
    if (options[unsupported] !== undefined) {
      throw new jwt.JsonWebTokenError('the ' + unsupported + ' option is not supported when verifying ' + algorithm);
    }
  }
  if (header.crit !== undefined) {
    throw new jwt.JsonWebTokenError('a crit header is not supported when verifying ' + algorithm);
  }
  const signature = Buffer.from(parts[2], 'base64url');
  // Strict base64url: the signature text must be exactly its canonical encoding.
  if (signature.toString('base64url') !== parts[2]) {
    throw new jwt.JsonWebTokenError('invalid signature');
  }
  let valid = false;
  try {
    valid = signature.length > 0 && crypto.verify(null, Buffer.from(parts[0] + '.' + parts[1]), publicKey, signature);
  } catch (verifyError) {
    valid = false;
  }
  if (valid !== true) {
    throw new jwt.JsonWebTokenError('invalid signature');
  }

  const text = Buffer.from(parts[1], 'base64url').toString('utf8');
  let payload = text;
  try {
    const parsed = JSON.parse(text);
    if (parsed !== null && typeof parsed === 'object') {
      payload = parsed;
    }
  } catch (notJson) {
    // a non-JSON payload is returned as text, as jsonwebtoken does
  }

  if (payload !== null && typeof payload === 'object') {
    const now = Math.floor(Date.now() / 1000);
    const tolerance = typeof options.clockTolerance === 'number' ? options.clockTolerance : 0;
    if (payload.nbf !== undefined && options.ignoreNotBefore !== true) {
      if (typeof payload.nbf !== 'number') {
        throw new jwt.JsonWebTokenError('invalid nbf value');
      }
      if (payload.nbf > now + tolerance) {
        throw new jwt.NotBeforeError('jwt not active', new Date(payload.nbf * 1000));
      }
    }
    if (payload.exp !== undefined && options.ignoreExpiration !== true) {
      if (typeof payload.exp !== 'number') {
        throw new jwt.JsonWebTokenError('invalid exp value');
      }
      if (now >= payload.exp + tolerance) {
        throw new jwt.TokenExpiredError('jwt expired', new Date(payload.exp * 1000));
      }
    }
  }
  return payload;
}

// The protected header of a compact JWS, or null when the token is not one.
function readHeader(token) {
  if (typeof token !== 'string') {
    return null;
  }
  const parts = token.split('.');
  if (parts.length !== 3) {
    return null;
  }
  try {
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    return header !== null && typeof header === 'object' ? { header: header, parts: parts } : null;
  } catch (headerError) {
    return null;
  }
}

// Sign a JWT. `options` are jsonwebtoken's (algorithm, header, keyid,
// expiresIn, ...). Synchronous; throws what jsonwebtoken throws. With no
// algorithm the default is jsonwebtoken's (HS256), which is what the
// symmetric session-token call sites rely on.
//
// With algorithm ML-DSA-44, ML-DSA-65 or ML-DSA-87 the token is a compact JWS
// signed with node:crypto (RFC 9964). The key is an ML-DSA private key of
// that parameter set (KeyObject, PKCS#8 PEM or AKP JWK).
function signJwt(payload, key, options) {
  if (options && isMlDsa(options.algorithm)) {
    return signMlDsa(payload, key, options);
  }
  return jwt.sign(payload, key, options || {});
}

// Verify a JWT. The caller MUST name the algorithms it accepts: a verifier
// that lets the token's own header choose is how algorithm-confusion attacks
// work. With a callback this behaves like jsonwebtoken's callback form;
// without one it returns the payload or throws.
//
// A token whose header names an ML-DSA algorithm is verified with node:crypto
// when (and only when) that algorithm is on the caller's list and the key is
// an ML-DSA public key of that parameter set.
function verifyJwt(token, key, options, callback) {
  const algorithms = options && options.algorithms;
  if (!Array.isArray(algorithms) || algorithms.length === 0 || algorithms.some(function(name) { return typeof name !== 'string' || name.length === 0 || name.toLowerCase() === 'none'; })) {
    const error = new jwt.JsonWebTokenError('verifyJwt requires options.algorithms (a non-empty list, never "none")');
    if (typeof callback === 'function') {
      callback(error);
      return undefined;
    }
    throw error;
  }

  const compact = readHeader(token);
  if (compact && isMlDsa(compact.header.alg)) {
    try {
      if (!algorithms.includes(compact.header.alg)) {
        throw new jwt.JsonWebTokenError('invalid algorithm');
      }
      const payload = verifyMlDsa(token, key, options, compact.header, compact.parts);
      if (typeof callback === 'function') {
        callback(null, payload);
        return undefined;
      }
      return payload;
    } catch (mlDsaError) {
      if (typeof callback === 'function') {
        callback(mlDsaError);
        return undefined;
      }
      throw mlDsaError;
    }
  }

  // Classic algorithms: jsonwebtoken, with only the classic names from the
  // caller's list (an ML-DSA key can never satisfy them).
  const classicAlgorithms = algorithms.filter(function(name) { return !isMlDsa(name); });
  if (classicAlgorithms.length === 0) {
    const error = new jwt.JsonWebTokenError('invalid algorithm');
    if (typeof callback === 'function') {
      callback(error);
      return undefined;
    }
    throw error;
  }
  if (typeof callback === 'function') {
    return jwt.verify(token, key, Object.assign({}, options, { algorithms: classicAlgorithms }), callback);
  }
  return jwt.verify(token, key, Object.assign({}, options, { algorithms: classicAlgorithms }));
}

// ---- ML-DSA keys as JWKs (RFC 9964: key type "AKP")

// The JOSE algorithm name of an ML-DSA key object, or null for any other key.
function mlDsaAlgorithmOf(keyObject) {
  const type = keyObject instanceof crypto.KeyObject ? keyObject.asymmetricKeyType : null;
  const name = typeof type === 'string' ? type.toUpperCase() : null;
  return isMlDsa(name) ? name : null;
}

// An ML-DSA key (KeyObject, PEM, or AKP JWK) as a KeyObject of the wanted
// kind ('public' or 'private'). A JWK must say what it is: kty "AKP" and an
// alg that matches the key material. Throws for anything that is not an
// ML-DSA key.
function importMlDsaKey(key, kind) {
  if (kind !== 'public' && kind !== 'private') {
    throw new Error('importMlDsaKey: kind must be "public" or "private"');
  }
  const isJwk = key && typeof key === 'object' && !Buffer.isBuffer(key) && !(key instanceof crypto.KeyObject);
  if (isJwk) {
    if (key.kty !== 'AKP' || !isMlDsa(key.alg) || typeof key.pub !== 'string') {
      throw new Error('not an ML-DSA (AKP) JWK');
    }
    if (kind === 'private' && typeof key.priv !== 'string') {
      throw new Error('the JWK has no private part');
    }
  }
  let keyObject;
  try {
    keyObject = toKeyObject(key, kind);
  } catch (keyError) {
    throw new Error('the ML-DSA key could not be read');
  }
  const algorithm = mlDsaAlgorithmOf(keyObject);
  if (!algorithm) {
    throw new Error('not an ML-DSA key');
  }
  if (keyObject.type !== kind) {
    throw new Error('not an ML-DSA ' + kind + ' key');
  }
  if (isJwk && key.alg !== algorithm) {
    throw new Error('the JWK alg does not match its ML-DSA key material');
  }
  return keyObject;
}

// The public members of an ML-DSA key: { kty: 'AKP', alg, pub }.
function publicMembers(key) {
  const publicKey = importMlDsaKey(key && typeof key === 'object' && !(key instanceof crypto.KeyObject) && !Buffer.isBuffer(key)
    ? { kty: key.kty, alg: key.alg, pub: key.pub }
    : key, 'public');
  const jwk = publicKey.export({ format: 'jwk' });
  return { kty: jwk.kty, alg: jwk.alg, pub: jwk.pub };
}

// RFC 9964 section 6: the JWK Thumbprint (RFC 7638, SHA-256) of an AKP key is
// taken over exactly the members alg, kty and pub, in that order.
function akpThumbprint(key) {
  const members = publicMembers(key);
  const canonical = JSON.stringify({ alg: members.alg, kty: members.kty, pub: members.pub });
  return crypto.createHash('sha256').update(canonical).digest('base64url');
}

// The JWK to publish for an ML-DSA key: public members only, with the
// thumbprint as `kid`. Whatever is passed in (a private key included), the
// result never carries `priv`.
function exportPublicJwk(key) {
  const members = publicMembers(key);
  return {
    kty: members.kty,
    alg: members.alg,
    use: 'sig',
    kid: akpThumbprint(members),
    pub: members.pub
  };
}

// ---- one key, one algorithm

const EC_CURVE_ALGORITHMS = { 'P-256': 'ES256', 'P-384': 'ES384', 'P-521': 'ES512' };

// May a token whose header names `algorithm` be verified with this JWK?
// A key answers to one algorithm (or, for an RSA key that names none, to the
// RSA signature family only):
//   - a JWK with an `alg` member accepts exactly that algorithm;
//   - AKP (ML-DSA) keys must carry `alg` and accept exactly that parameter set;
//   - RSA keys accept RS* / PS*; EC keys accept the ES* of their curve;
//   - symmetric keys, and anything unrecognised, accept nothing here.
// This is what stops a token from naming one key's kid while claiming another
// algorithm.
function jwkAcceptsAlgorithm(jwk, algorithm) {
  if (!jwk || typeof jwk !== 'object' || typeof algorithm !== 'string' || algorithm.length === 0) {
    return false;
  }
  if (jwk.kty === 'AKP') {
    return isMlDsa(jwk.alg) && jwk.alg === algorithm;
  }
  if (jwk.kty === 'RSA') {
    if (!/^(RS|PS)(256|384|512)$/.test(algorithm)) {
      return false;
    }
    return typeof jwk.alg === 'string' ? jwk.alg === algorithm : true;
  }
  if (jwk.kty === 'EC') {
    if (EC_CURVE_ALGORITHMS[jwk.crv] !== algorithm) {
      return false;
    }
    return typeof jwk.alg === 'string' ? jwk.alg === algorithm : true;
  }
  return false;
}

// Verify a token against a JWK Set ({ keys: [...] }): pick the key the header
// names by `kid` (or the only key when there is no kid), require that key to
// be bound to the header's algorithm, then verify. options.algorithms is
// required, as for verifyJwt. Returns the payload or throws.
function verifyJwtWithJwks(token, jwks, options) {
  const algorithms = options && options.algorithms;
  if (!Array.isArray(algorithms) || algorithms.length === 0 || algorithms.includes('none')) {
    throw new jwt.JsonWebTokenError('verifyJwt requires options.algorithms (a non-empty list, never "none")');
  }
  const compact = readHeader(token);
  if (!compact) {
    throw new jwt.JsonWebTokenError('jwt malformed');
  }
  const header = compact.header;
  if (typeof header.alg !== 'string' || !algorithms.includes(header.alg)) {
    throw new jwt.JsonWebTokenError('invalid algorithm');
  }
  const keys = jwks && Array.isArray(jwks.keys) ? jwks.keys.filter(function(key) { return key && typeof key === 'object'; }) : [];
  if (keys.length === 0) {
    throw new jwt.JsonWebTokenError('no key to verify with');
  }
  let jwk;
  if (header.kid !== undefined) {
    jwk = keys.find(function(key) { return key.kid === header.kid; });
    if (!jwk) {
      throw new jwt.JsonWebTokenError('no key matches kid ' + String(header.kid));
    }
  } else if (keys.length === 1) {
    jwk = keys[0];
  } else {
    throw new jwt.JsonWebTokenError('the token has no kid and the key set has several keys');
  }
  if (!jwkAcceptsAlgorithm(jwk, header.alg)) {
    throw new jwt.JsonWebTokenError('the key is not bound to algorithm ' + header.alg);
  }
  if (jwk.kty === 'AKP') {
    return verifyJwt(token, { kty: jwk.kty, alg: jwk.alg, pub: jwk.pub }, Object.assign({}, options, { algorithms: [header.alg] }));
  }
  let pem;
  try {
    pem = crypto.createPublicKey({ key: jwk, format: 'jwk' }).export({ type: 'spki', format: 'pem' });
  } catch (keyError) {
    throw new jwt.JsonWebTokenError('the key could not be read');
  }
  return verifyJwt(token, pem, Object.assign({}, options, { algorithms: [header.alg] }));
}

// Decode without verifying. The result proves nothing about who made the
// token; it is for reading a header or claim before choosing how to verify.
function decodeJwt(token, options) {
  return jwt.decode(token, options);
}

module.exports = { ML_DSA_ALGORITHMS, signJwt, verifyJwt, verifyJwtWithJwks, jwkAcceptsAlgorithm, decodeJwt, mlDsaAlgorithmOf, importMlDsaKey, akpThumbprint, exportPublicJwk };
