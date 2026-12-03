// server/lib/TokenSigner.js
//
// The one place where this server signs and verifies JSON Web Tokens. Every
// call site goes through here, so the set of algorithms, the rule that a
// verifier must name the algorithms it accepts, and (from Phase 3 of the
// post-quantum work) the ML-DSA signature path are decided in one module.
//
// For the classic algorithms (RS256, RS384, ES256, HS256, ...) this delegates
// to jsonwebtoken, unchanged: same inputs, same tokens, same errors.
//
// CommonJS: loaded by the Meteor server bundle and by `node --test`
// (tests/unit/server/lib/TokenSigner.test.mjs).

const jwt = require('jsonwebtoken');

// Sign a JWT. `options` are jsonwebtoken's (algorithm, header, keyid,
// expiresIn, ...). Synchronous; throws what jsonwebtoken throws. With no
// algorithm the default is jsonwebtoken's (HS256), which is what the
// symmetric session-token call sites rely on.
function signJwt(payload, key, options) {
  return jwt.sign(payload, key, options || {});
}

// Verify a JWT. The caller MUST name the algorithms it accepts: a verifier
// that lets the token's own header choose is how algorithm-confusion attacks
// work. With a callback this behaves like jsonwebtoken's callback form;
// without one it returns the payload or throws.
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
  if (typeof callback === 'function') {
    return jwt.verify(token, key, Object.assign({}, options, { algorithms: algorithms.slice() }), callback);
  }
  return jwt.verify(token, key, Object.assign({}, options, { algorithms: algorithms.slice() }));
}

// Decode without verifying. The result proves nothing about who made the
// token; it is for reading a header or claim before choosing how to verify.
function decodeJwt(token, options) {
  return jwt.decode(token, options);
}

module.exports = { signJwt, verifyJwt, decodeJwt };
