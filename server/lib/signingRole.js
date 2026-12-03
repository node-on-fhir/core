// server/lib/signingRole.js
//
// Who may ask the server to sign with its own key, and which JWT header
// fields such a caller may set. Pure: no Meteor imports, data access is
// injected, so it runs under `node --test`
// (tests/unit/server/lib/signingRole.test.mjs).
//
// CommonJS on purpose: loaded by the Meteor server bundle and by `node --test`
// (same dual-context pattern as server/lib/verifyClientAssertion.js).

const SIGNING_ROLES = ['admin', 'sysadmin'];

// Header fields a caller may supply. `alg` is never taken from the caller:
// the signer sets it. Anything else (jku, jwk, crit, ...) is dropped.
const CALLER_HEADER_FIELDS = ['typ', 'kid', 'x5c'];

// Roles are stored on the user document as a plain string array; older data
// may hold { _id: 'role' } objects.
function hasSigningRole(roles) {
  if (!Array.isArray(roles)) {
    return false;
  }
  return roles.some(function(entry) {
    if (typeof entry === 'string') {
      return SIGNING_ROLES.includes(entry);
    }
    return Boolean(entry) && typeof entry === 'object' && SIGNING_ROLES.includes(entry._id);
  });
}

// deps.findUserRoles(userId)      -> the `roles` value on the user document
// deps.lookupAssignedRole(userId, roles) -> optional second role store
//                                     (alanning:roles); a throw counts as "no"
async function userMaySign(userId, deps) {
  if (!userId || typeof userId !== 'string') {
    return false;
  }
  const findUserRoles = deps && deps.findUserRoles;
  if (typeof findUserRoles !== 'function') {
    return false;
  }
  if (hasSigningRole(await findUserRoles(userId))) {
    return true;
  }
  const lookupAssignedRole = deps && deps.lookupAssignedRole;
  if (typeof lookupAssignedRole !== 'function') {
    return false;
  }
  try {
    return (await lookupAssignedRole(userId, SIGNING_ROLES.slice())) === true;
  } catch (error) {
    return false;
  }
}

// Returns a new header holding only the fields a caller may set, with `alg`
// fixed by the signer.
function buildSignedHeader(callerHeader, algorithm) {
  const header = {};
  if (callerHeader && typeof callerHeader === 'object' && !Array.isArray(callerHeader)) {
    CALLER_HEADER_FIELDS.forEach(function(field) {
      if (!Object.hasOwn(callerHeader, field)) {
        return;
      }
      const value = callerHeader[field];
      if (field === 'x5c') {
        if (Array.isArray(value) && value.every(function(item) { return typeof item === 'string'; })) {
          header.x5c = value.slice();
        }
        return;
      }
      if (typeof value === 'string') {
        header[field] = value;
      }
    });
  }
  header.alg = algorithm;
  return header;
}

module.exports = {
  SIGNING_ROLES,
  CALLER_HEADER_FIELDS,
  hasSigningRole,
  userMaySign,
  buildSignedHeader
};
