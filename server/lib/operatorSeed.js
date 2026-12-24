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
// A second, optional declaration seeds one clinician account the same way
// (demo and sandbox servers whose default sign-up role is patient still need
// someone who can open a chart):
//
//   "private": { "accounts": { "clinician": {
//     "username": "demo-clinician",
//     "email": "clinician@example.org",
//     "password": "<at least 16 characters>",
//     "roles": ["healthcare practitioner"]   // optional; clinician roles only
//   } } }
//
// It can never carry an administrator role, and it may not reuse the
// operator's username or email (the two declarations would fight over one
// account's roles on every boot).
//
// CommonJS on purpose: loaded by the Meteor server bundle and by `node --test`
// (same dual-context pattern as server/lib/signingRole.js).

const OPERATOR_ROLES = ['admin', 'sysadmin'];
const DEFAULT_ROLES = ['sysadmin'];
// Same names as CLINICIAN_ROLES in server/lib/patientLinkRules.js (kept in
// step by tests/unit/server/lib/operatorSeed.test.mjs).
const CLINICIAN_ROLES = [
  'healthcare practitioner', 'healthcare-practitioner', 'practitioner',
  'healthcare provider', 'healthcare-provider'
];
const DEFAULT_CLINICIAN_ROLES = ['healthcare practitioner'];
const MIN_USERNAME_LENGTH = 3;
const MIN_PASSWORD_LENGTH = 16;

function refuse(reason) {
  return { configured: true, valid: false, reason: reason };
}

// Shared reader. `spec` is { key, allowedRoles, defaultRoles, rolesHint }.
// Returns one of:
//   { configured: false }                       nothing declared
//   { configured: true, valid: false, reason }  declared but unusable
//   { configured: true, valid: true, username, password, email, roles }
function readAccountSeed(settings, spec) {
  const accounts = settings && settings.private && settings.private.accounts;
  const declared = accounts && accounts[spec.key];
  const where = 'private.accounts.' + spec.key;

  if (declared === undefined || declared === null) {
    return { configured: false };
  }
  if (typeof declared !== 'object' || Array.isArray(declared)) {
    return refuse(where + ' must be an object');
  }

  const username = typeof declared.username === 'string' ? declared.username.trim() : '';
  if (username.length < MIN_USERNAME_LENGTH) {
    return refuse(where + '.username must be at least ' + MIN_USERNAME_LENGTH + ' characters');
  }

  const password = declared.password;
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    return refuse(where + '.password must be at least ' + MIN_PASSWORD_LENGTH + ' characters');
  }
  if (password.toLowerCase().includes(username.toLowerCase())) {
    return refuse(where + '.password must not contain the username');
  }

  // Required: the sign-in card is email-first, so an account without an
  // address could not sign in through the UI.
  if (typeof declared.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(declared.email.trim())) {
    return refuse(where + '.email must be a valid address (the sign-in page asks for it)');
  }
  const email = declared.email.trim().toLowerCase();

  let roles = spec.defaultRoles.slice();
  if (declared.roles !== undefined) {
    if (!Array.isArray(declared.roles) || declared.roles.length === 0) {
      return refuse(where + '.roles must be a non-empty array');
    }
    const unknown = declared.roles.filter(function(role) {
      return spec.allowedRoles.indexOf(role) === -1;
    });
    if (unknown.length > 0) {
      return refuse(where + '.roles may only hold ' + spec.rolesHint);
    }
    roles = declared.roles.filter(function(role, index) {
      return declared.roles.indexOf(role) === index;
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

function readOperatorSeed(settings) {
  return readAccountSeed(settings, {
    key: 'operator',
    allowedRoles: OPERATOR_ROLES,
    defaultRoles: DEFAULT_ROLES,
    rolesHint: 'admin and sysadmin'
  });
}

function readClinicianSeed(settings) {
  const seed = readAccountSeed(settings, {
    key: 'clinician',
    allowedRoles: CLINICIAN_ROLES,
    defaultRoles: DEFAULT_CLINICIAN_ROLES,
    rolesHint: 'clinician roles (' + CLINICIAN_ROLES.join(', ') + ')'
  });
  if (!seed.valid) {
    return seed;
  }

  const operator = readOperatorSeed(settings);
  if (operator.valid) {
    if (operator.username.toLowerCase() === seed.username.toLowerCase()) {
      return refuse('private.accounts.clinician.username must differ from the operator username');
    }
    if (operator.email === seed.email) {
      return refuse('private.accounts.clinician.email must differ from the operator email');
    }
  } else {
    // Nothing to collide with: the operator is absent or was itself refused.
  }
  return seed;
}

module.exports = {
  OPERATOR_ROLES: OPERATOR_ROLES,
  CLINICIAN_ROLES: CLINICIAN_ROLES,
  MIN_PASSWORD_LENGTH: MIN_PASSWORD_LENGTH,
  readOperatorSeed: readOperatorSeed,
  readClinicianSeed: readClinicianSeed
};
