// server/lib/bulkExportScopeRules.js
//
// Which resource types a Group/$export may write for the token that started
// it. A backend-services token carries one system/ scope per resource type it
// was granted (SMART Backend Services); the export contains those types and
// no others, whatever else the group's patients have on file.
//
// A scope grants a type when it is system/<Type> or system/* with read access:
// ".read", ".*", or a SMART v2 permission string that includes "r" (".rs",
// ".cruds"). A scope with a query part (system/Observation.rs?category=...)
// grants nothing here: the export does not filter by search parameters, so
// treating it as the whole type would hand out more than was granted.
//
// Pure and CommonJS (tests/unit/server/lib/bulkExportScopeRules.test.mjs).

const SYSTEM_SCOPE = /^system\/(\*|[A-Za-z]+)\.([A-Za-z*]+)$/;
const V2_PERMISSIONS = /^[cruds]+$/;

function grantsRead(permission) {
  if (permission === 'read' || permission === '*') {
    return true;
  }
  return V2_PERMISSIONS.test(permission) && permission.includes('r');
}

// { all, types } where all is true for a system/* read scope and types is the
// set of resource types named by a system/<Type> read scope.
function readGrants(scope) {
  const grants = { all: false, types: new Set() };
  if (typeof scope !== 'string') {
    return grants;
  }
  scope.split(/\s+/).forEach(function(token) {
    const parts = token.match(SYSTEM_SCOPE);
    if (!parts || !grantsRead(parts[2])) {
      return;
    }
    if (parts[1] === '*') {
      grants.all = true;
    } else {
      grants.types.add(parts[1]);
    }
  });
  return grants;
}

// The members of candidateTypes the scope grants read access to, in the order
// given. Empty for a missing or malformed scope.
function typesGrantedBySystemScope(scope, candidateTypes) {
  const grants = readGrants(scope);
  return (Array.isArray(candidateTypes) ? candidateTypes : []).filter(function(type) {
    return typeof type === 'string' && (grants.all || grants.types.has(type));
  });
}

module.exports = { typesGrantedBySystemScope };
