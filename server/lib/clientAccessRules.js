// server/lib/clientAccessRules.js
//
// What a registered OAuth client may do, depending on whether an
// administrator has verified it (security sweep 2026-12-22, finding C-4).
//
// Dynamic client registration is open: anyone may POST /oauth/registration.
// Such a client is stored with verified:false and may only run the
// authorization-code flow, where a signed-in user approves it. Everything that
// lets a client act with no user in the loop needs verified:true, which only
// an administrator (or a UDAP certificate chain) can set:
//
//   - HTTP Basic auth with the client's id and secret, which also needs a role
//     an administrator assigned to the client (there is no default role);
//   - the client_credentials grant;
//   - any system/ scope, and so bulk export.
//
// system/ scopes belong to client_credentials alone. They are removed from
// whatever an authorization-code request asks for, and from the scope read
// off any token that client_credentials did not issue, so a user approving an
// app for their own record can never hand it system-wide access.
//
// Pure and CommonJS (tests/unit/server/lib/clientAccessRules.test.mjs).

// The roles an administrator may assign to a client for Basic auth.
const ASSIGNABLE_CLIENT_ROLES = ['patient', 'healthcare practitioner', 'healthcare provider', 'system'];

function isVerifiedClient(client) {
  return Boolean(client) && typeof client === 'object' && client.verified === true;
}

function isAssignableClientRole(role) {
  return typeof role === 'string' && ASSIGNABLE_CLIENT_ROLES.includes(role);
}

// The access-control role a client gets when it authenticates with HTTP Basic
// auth, or null when it gets none. 'system' maps to the 'SYSTEM' role name the
// access-control list uses.
function basicAuthClientRole(client) {
  if (!isVerifiedClient(client) || !isAssignableClientRole(client.role)) {
    return null;
  }
  return client.role === 'system' ? 'SYSTEM' : client.role;
}

// Which Basic-auth identities the resource server accepts.
//   enableBasicAuth — settings.private.accessControl.enableBasicAuth
//   devAutoLogin    — DEV_AUTO_LOGIN === 'true'
//   isProduction    — Meteor.isProduction
// The dev auto-login account is a development convenience: it never opens the
// system-secret or client branches, and never works in production.
function basicAuthBranches(input) {
  const enableBasicAuth = Boolean(input && input.enableBasicAuth === true);
  const devUser = Boolean(input && input.devAutoLogin === true && input.isProduction !== true);
  return {
    any: enableBasicAuth || devUser,
    devUser: devUser,
    system: enableBasicAuth,
    client: enableBasicAuth
  };
}

function mayUseClientCredentials(client) {
  return isVerifiedClient(client);
}

function splitScopes(scope) {
  return typeof scope === 'string' ? scope.trim().split(/\s+/).filter(Boolean) : [];
}

function isSystemScope(scope) {
  return typeof scope === 'string' && scope.indexOf('system/') === 0;
}

function hasSystemScope(scope) {
  return splitScopes(scope).some(isSystemScope);
}

// A scope string with every system/ scope removed.
function withoutSystemScopes(scope) {
  return splitScopes(scope).filter(function(entry) { return !isSystemScope(entry); }).join(' ');
}

// The scope an authorization-code approval may record: the requested scope,
// or the client's registered scope when nothing was requested, minus system/
// scopes. Refused when scopes were asked for and nothing is left.
function authorizationCodeScope(requestedScope, registeredScope) {
  const requested = splitScopes(requestedScope);
  const source = requested.length > 0 ? requested.join(' ') : (typeof registeredScope === 'string' ? registeredScope : '');
  const scope = withoutSystemScopes(source);
  if (splitScopes(source).length > 0 && scope.length === 0) {
    return { ok: false, error: 'invalid_scope', description: 'system/ scopes are only available through the client_credentials grant' };
  }
  return { ok: true, scope: scope, removedSystemScopes: hasSystemScope(source) };
}

// The scope a stored token carries, read off the client record that holds it.
// The record remembers which grant issued its current token (issuing_grant);
// only a client_credentials token keeps system/ scopes. This matters because
// the record's registered scope is the fallback when no scope was requested,
// and a backend client's registered scope is all system/ scopes.
function tokenScope(clientRecord) {
  if (!clientRecord || typeof clientRecord !== 'object') {
    return '';
  }
  const requested = typeof clientRecord.requested_scope === 'string' ? clientRecord.requested_scope : '';
  const registered = typeof clientRecord.scope === 'string' ? clientRecord.scope : '';
  const scope = requested || registered;
  return clientRecord.issuing_grant === 'client_credentials' ? scope : withoutSystemScopes(scope);
}

// May a token with this scope, held by this client, use system-level access
// (bulk export)? Only a verified client's token that carries a system/ scope.
function mayUseSystemAccess(client, scope) {
  return isVerifiedClient(client) && hasSystemScope(scope);
}

module.exports = {
  ASSIGNABLE_CLIENT_ROLES,
  isVerifiedClient,
  isAssignableClientRole,
  basicAuthClientRole,
  basicAuthBranches,
  mayUseClientCredentials,
  isSystemScope,
  hasSystemScope,
  withoutSystemScopes,
  authorizationCodeScope,
  tokenScope,
  mayUseSystemAccess
};
