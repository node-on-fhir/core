// server/lib/operatorSeed.js
//
// Reads and validates the settings-declared operator account
// (Meteor.settings.private.accounts.operator). Pure: no Meteor imports, so it
// runs under `node --test` (tests/unit/server/lib/operatorSeed.test.mjs). The
// Meteor side (creating the account, pinning roles) is in
// imports/accounts/server/operatorAccount.js.
//
// The operator account is how a server that does not offer sign-up gets its
// first administrator: the server creates it at boot with the admin/sysadmin
// role, and the operator signs in at /signin to reach the admin pages.
//
//   "private": { "accounts": { "operator": {
//     "username": "operator",
//     "email": "ops@example.org",        // what the operator types at /signin
//     "password": "<at least 16 characters>",
//     "roles": ["sysadmin"]              // optional; admin and/or sysadmin
//   } } }
//
// CommonJS on purpose: loaded by the Meteor server bundle and by `node --test`
// (same dual-context pattern as server/lib/signingRole.js).

const OPERATOR_ROLES = ['admin', 'sysadmin'];
const DEFAULT_ROLES = ['sysadmin'];
const MIN_USERNAME_LENGTH = 3;
const MIN_PASSWORD_LENGTH = 16;

function refuse(reason) {
  return { configured: true, valid: false, reason: reason };
}

// Returns one of:
//   { configured: false }                       nothing declared
//   { configured: true, valid: false, reason }  declared but unusable
//   { configured: true, valid: true, username, password, email, roles }
function readOperatorSeed(settings) {
  const accounts = settings && settings.private && settings.private.accounts;
  const operator = accounts && accounts.operator;

  if (operator === undefined || operator === null) {
    return { configured: false };
  }
  if (typeof operator !== 'object' || Array.isArray(operator)) {
    return refuse('private.accounts.operator must be an object');
  }

  const username = typeof operator.username === 'string' ? operator.username.trim() : '';
  if (username.length < MIN_USERNAME_LENGTH) {
    return refuse('private.accounts.operator.username must be at least ' + MIN_USERNAME_LENGTH + ' characters');
  }

  const password = operator.password;
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    return refuse('private.accounts.operator.password must be at least ' + MIN_PASSWORD_LENGTH + ' characters');
  }
  if (password.toLowerCase().includes(username.toLowerCase())) {
    return refuse('private.accounts.operator.password must not contain the username');
  }

  // Required: the sign-in card is email-first, so an operator without an
  // address could not sign in through the UI.
  if (typeof operator.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(operator.email.trim())) {
    return refuse('private.accounts.operator.email must be a valid address (the sign-in page asks for it)');
  }
  const email = operator.email.trim().toLowerCase();

  let roles = DEFAULT_ROLES.slice();
  if (operator.roles !== undefined) {
    if (!Array.isArray(operator.roles) || operator.roles.length === 0) {
      return refuse('private.accounts.operator.roles must be a non-empty array');
    }
    const unknown = operator.roles.filter(function(role) {
      return OPERATOR_ROLES.indexOf(role) === -1;
    });
    if (unknown.length > 0) {
      return refuse('private.accounts.operator.roles may only hold admin and sysadmin');
    }
    roles = operator.roles.filter(function(role, index) {
      return operator.roles.indexOf(role) === index;
    });
  }

  return {
    configured: true,
    valid: true,
    username: username,
    password: password,
    email: email,
    roles: roles
  };
}

module.exports = {
  OPERATOR_ROLES: OPERATOR_ROLES,
  MIN_PASSWORD_LENGTH: MIN_PASSWORD_LENGTH,
  readOperatorSeed: readOperatorSeed
};
