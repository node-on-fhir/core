// imports/accounts/server/backupCodeLogin.js
//
// Signing in with a two-factor backup code, as a login handler (security
// sweep 2026-12-22, H-4).
//
// It replaces the accounts.useBackupCodeForLogin method, which could be
// called signed out, never checked the password it was given, and on a valid
// code switched the account's two-factor sign-in off so that the browser's
// next password sign-in would get through. Here the password and the code are
// checked together, the session is created by this handler, and two-factor
// sign-in is never switched off. Five failures in a row lock the backup-code
// path for the account for fifteen minutes.
//
// Browser side:
//   Accounts.callLoginMethod({
//     methodArguments: [{ backupCode: { user, password: Accounts._hashPassword(password), code } }],
//     userCallback
//   });

import { Meteor } from 'meteor/meteor';
import { Accounts } from 'meteor/accounts-base';
import { get } from 'lodash';
import backupCodeRules from '/server/lib/backupCodeRules.js';

const log = (Meteor.Logger ? Meteor.Logger.for('BackupCodeLogin') : console);

// One answer for every way this can fail, so the reply does not say whether
// the account exists, the password was right, or the code was right.
function refuse() {
  return new Meteor.Error(403, 'Incorrect sign-in details or backup code');
}

function isPasswordArgument(password) {
  if (typeof password === 'string') {
    return password.length > 0;
  }
  return Boolean(password) && typeof password === 'object' &&
    typeof password.digest === 'string' && password.algorithm === 'sha-256';
}

async function recordFailure(user, now) {
  const failures = backupCodeRules.afterFailure(get(user, 'services.twoFactorAuthentication.backupCodeFailures'), now);
  await Meteor.users.updateAsync({ _id: user._id }, {
    $set: { 'services.twoFactorAuthentication.backupCodeFailures': failures }
  });
  log.warn('Backup-code sign-in failed', { userId: user._id, failures: failures.count, locked: failures.lockedUntil > 0 });
}

Accounts.registerLoginHandler('backupCode', async function(options) {
  if (!options || options.backupCode === undefined) {
    return undefined;                                   // not ours: let the other handlers try
  }
  const request = options.backupCode;
  const identifier = get(request, 'user');
  const password = get(request, 'password');
  const code = get(request, 'code');
  if (typeof identifier !== 'string' || identifier.length === 0 || typeof code !== 'string' || !isPasswordArgument(password)) {
    throw refuse();
  }

  let user = await Accounts.findUserByUsername(identifier);
  if (!user) {
    user = await Accounts.findUserByEmail(identifier);
  }
  if (!user) {
    log.debug('Backup-code sign-in for an unknown account');
    throw refuse();
  }

  const now = Date.now();
  const lock = backupCodeRules.lockState(get(user, 'services.twoFactorAuthentication.backupCodeFailures'), now);
  if (lock.locked) {
    log.warn('Backup-code sign-in refused: locked after repeated failures', { userId: user._id });
    throw new Meteor.Error('too-many-requests', 'Too many failed attempts. Try again in ' + Math.ceil(lock.retryAfterMilliseconds / 60000) + ' minutes.');
  }

  if (typeof Accounts._checkPasswordAsync !== 'function') {
    log.error('Accounts._checkPasswordAsync is not available; backup-code sign-in is refused');
    throw refuse();
  }
  const passwordCheck = await Accounts._checkPasswordAsync(user, password);
  if (get(passwordCheck, 'error')) {
    await recordFailure(user, now);
    throw refuse();
  }

  const storedCodes = get(user, 'services.twoFactorAuthentication.backupCodes', []);
  const codeIndex = backupCodeRules.matchingCodeIndex(storedCodes, code);
  if (codeIndex === -1) {
    await recordFailure(user, now);
    throw refuse();
  }

  // Use the code up, and only if it is still there: two sign-ins racing with
  // the same code cannot both succeed.
  const used = await Meteor.users.updateAsync(
    { _id: user._id, 'services.twoFactorAuthentication.backupCodes': storedCodes[codeIndex] },
    {
      $pull: { 'services.twoFactorAuthentication.backupCodes': storedCodes[codeIndex] },
      $unset: { 'services.twoFactorAuthentication.backupCodeFailures': '' }
    }
  );
  if (used !== 1) {
    log.warn('Backup code was used by another sign-in first', { userId: user._id });
    throw refuse();
  }

  log.info('Signed in with a backup code', { userId: user._id, remaining: storedCodes.length - 1 });
  return { userId: user._id };
});
