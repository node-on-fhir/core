// server/lib/oauthClientPublication.js
//
// Which OAuthClients fields a browser may receive from the "OAuthClients"
// publication. A record holds the client registration and, once a patient has
// authorized the app, that authorization's secrets and context.
//
//   - signed out          -> nothing
//   - signed in           -> the fields needed to list and launch an app
//   - admin or sysadmin   -> the registration record, minus every secret,
//                            token, code and the launch context
//
// Pure and CommonJS (tests/unit/server/lib/oauthClientPublication.test.mjs).

// Allowlist for a signed-in user without an administrative role.
const LAUNCHER_FIELDS = ['client_id', 'client_name', 'description', 'launch_type', 'launch_uri', 'redirect_uris', 'logo_uri'];

// Never sent to a browser, whatever the role.
const SECRET_FIELDS = [
  'client_secret',
  'client_secret_hash',
  'access_token',
  'access_token_hash',
  'refresh_token',
  'refresh_token_hash',
  'authorization_code_hash',
  'id_token',
  'authorization_code',
  'registration_access_token',
  'session_token',
  'client_assertion',
  'code_challenge',
  'code_verifier',
  'state',
  'nonce',
  'launch_context',
  // The hash of a spent launch (server/OAuthEndpoints.js handleAuthorize).
  'launch_context_used_hash',
  'tokens',
  'secrets',
  'used_assertion_jtis',
  'udap_chain_pems'
];

// Mongo `fields` projection for the publication, or null for "publish nothing".
function publicationFields(audience) {
  const fields = {};
  if (audience === 'admin') {
    SECRET_FIELDS.forEach(function(name) { fields[name] = 0; });
    return fields;
  }
  if (audience === 'user') {
    LAUNCHER_FIELDS.forEach(function(name) { fields[name] = 1; });
    return fields;
  }
  return null;
}

function audienceFor(userId, isAdministrator) {
  if (!userId) {
    return 'none';
  }
  return isAdministrator === true ? 'admin' : 'user';
}

module.exports = { LAUNCHER_FIELDS, SECRET_FIELDS, publicationFields, audienceFor };
