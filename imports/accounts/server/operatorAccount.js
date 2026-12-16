// imports/accounts/server/operatorAccount.js
//
// Creates (or repairs) the settings-declared operator account at boot, so a
// server that offers no sign-up still has an administrator who can reach the
// admin pages (/server-configuration and friends). The declaration and its
// validation rules are in server/lib/operatorSeed.js.
//
// Settings are the authority: on every boot the account's roles are brought
// back to the declared ones and, if the declared password no longer matches,
// the stored password is replaced (rotate by editing settings and redeploying).
// Nothing is created when the declaration is absent, and nothing is created
// from an invalid one. The password is never logged.

import { Meteor } from 'meteor/meteor';
import { Accounts } from 'meteor/accounts-base';
import { get } from 'lodash';

import operatorSeed from '/server/lib/operatorSeed.js';

const log = (Meteor.Logger ? Meteor.Logger.for('OperatorAccount') : console);

async function passwordMatches(user, password) {
  if (typeof Accounts._checkPasswordAsync !== 'function') {
    log.warn('Cannot compare the operator password on this Meteor version; leaving the stored password as it is');
    return true;
  }
  const result = await Accounts._checkPasswordAsync(user, password);
  return !get(result, 'error');
}

export async function ensureOperatorAccount() {
  const seed = operatorSeed.readOperatorSeed(Meteor.settings);

  if (!seed.configured) {
    log.debug('No operator account declared in settings (private.accounts.operator); skipping');
    return { status: 'not-configured' };
  }
  if (!seed.valid) {
    log.error('Operator account NOT created: the settings declaration is invalid', { reason: seed.reason });
    return { status: 'invalid', reason: seed.reason };
  }

  let user = await Meteor.users.findOneAsync({ username: seed.username });
  let status = 'unchanged';

  if (!user) {
    const createOptions = { username: seed.username, email: seed.email, password: seed.password };
    const userId = await Accounts.createUserAsync(createOptions);
    user = await Meteor.users.findOneAsync({ _id: userId });
    status = 'created';
    log.info('Operator account created from settings', { username: seed.username, userId: userId });
  } else if (!(await passwordMatches(user, seed.password))) {
    // Replacing the password also signs out the account's existing sessions.
    await Accounts.setPasswordAsync(user._id, seed.password, { logout: true });
    status = 'password-updated';
    log.warn('Operator account password replaced with the one declared in settings', { username: seed.username, userId: user._id });
  } else {
    log.debug('Operator account already present', { username: seed.username });
  }

  // The sign-in card is email-first: make sure the declared address is on the
  // account (also repairs an operator created before an address was declared).
  const addresses = get(user, 'emails', []).map(function(entry) {
    return String(get(entry, 'address', '')).toLowerCase();
  });
  if (addresses.indexOf(seed.email) === -1) {
    await Accounts.addEmailAsync(user._id, seed.email, true);
    log.info('Operator account email set from settings', { username: seed.username });
    if (status === 'unchanged') {
      status = 'email-updated';
    }
  } else {
    log.debug('Operator account email already matches settings');
  }

  // Roles on the user document (the store the signing-role check reads first).
  // onCreateUser stamps the default roles; the declaration replaces them.
  const currentRoles = get(user, 'roles', []);
  const sameRoles = Array.isArray(currentRoles)
    && currentRoles.length === seed.roles.length
    && seed.roles.every(function(role) { return currentRoles.indexOf(role) !== -1; });

  if (!sameRoles) {
    await Meteor.users.updateAsync({ _id: user._id }, { $set: { roles: seed.roles } });
    log.info('Operator account roles set from settings', { username: seed.username, roles: seed.roles });
    if (status === 'unchanged') {
      status = 'roles-updated';
    }
  } else {
    log.debug('Operator account roles already match settings', { roles: seed.roles });
  }

  return { status: status, userId: user._id, roles: seed.roles };
}

export default ensureOperatorAccount;
