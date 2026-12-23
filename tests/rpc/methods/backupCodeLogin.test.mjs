// tests/rpc/methods/backupCodeLogin.test.mjs
//
// Signing in with a two-factor backup code (security sweep 2026-12-22, H-4),
// over a real DDP connection to a booted dev/TEST_RUN server. The old
// accounts.useBackupCodeForLogin method accepted a valid code with any
// password, signed out, and switched two-factor sign-in off for the account.
// Uses rpcTest.accessControlFixture to give throwaway accounts a password and
// backup codes. Needs a global WebSocket (Node 22+); skipped otherwise.
//
//   node --test tests/rpc/methods/backupCodeLogin.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { rpcCall } from '../lib/rpcClient.mjs';
import { ddpCall, hasWebSocket } from '../lib/ddpClient.mjs';

const PASSWORD = 'correct horse battery staple';

function digest(password) {
  return { digest: crypto.createHash('sha256').update(password).digest('hex'), algorithm: 'sha-256' };
}
function signIn(user, password, code) {
  return ddpCall('login', [{ backupCode: { user: user, password: password, code: code } }]);
}

test('backup-code sign-in', { skip: hasWebSocket ? false : 'needs a global WebSocket (Node 22+)' }, async function(t) {
  const helper = await rpcCall('rpcTest.mintLoginToken', { username: 'access-test-backup-helper', roles: ['user'] });
  const helperOptions = { token: helper.token };
  async function seed(username) {
    return rpcCall('rpcTest.accessControlFixture', { action: 'seedBackupCodeAccount', username: username, password: PASSWORD }, helperOptions);
  }
  async function state(username) {
    return rpcCall('rpcTest.accessControlFixture', { action: 'readTwoFactor', username: username }, helperOptions);
  }

  await t.test('the old method is gone', async function() {
    const account = await seed('access-test-backup-old');
    const outcome = await ddpCall('accounts.useBackupCodeForLogin', ['access-test-backup-old', 'anything', account.backupCodes[0]]);
    assert.ok(outcome.error, 'accounts.useBackupCodeForLogin must not exist any more');
    const after = await state('access-test-backup-old');
    assert.equal(after.backupCodesLeft, 3, 'no code was used up');
    assert.equal(after.hasSecret, true, 'two-factor sign-in is still on');
  });

  await t.test('a valid code with the wrong password does not sign in or use the code', async function() {
    const account = await seed('access-test-backup-wrongpw');
    const outcome = await signIn('access-test-backup-wrongpw', digest('not the password'), account.backupCodes[0]);
    assert.ok(outcome.error, 'must refuse');
    assert.equal(JSON.stringify(outcome).includes('token'), false, 'no session token');
    const after = await state('access-test-backup-wrongpw');
    assert.equal(after.backupCodesLeft, 3);
    assert.equal(after.hasSecret, true);
    assert.equal(after.backupCodeFailures, 1);
  });

  await t.test('the right password with a wrong code does not sign in', async function() {
    await seed('access-test-backup-wrongcode');
    const outcome = await signIn('access-test-backup-wrongcode', digest(PASSWORD), '00000000');
    assert.ok(outcome.error, 'must refuse');
    assert.equal((await state('access-test-backup-wrongcode')).backupCodesLeft, 3);
  });

  await t.test('every failure gets the same answer', async function() {
    const account = await seed('access-test-backup-same');
    const unknownAccount = await signIn('access-test-backup-nobody', digest(PASSWORD), account.backupCodes[0]);
    const wrongPassword = await signIn('access-test-backup-same', digest('nope nope nope'), account.backupCodes[0]);
    const wrongCode = await signIn('access-test-backup-same', digest(PASSWORD), 'ffffffff');
    assert.ok(unknownAccount.error && wrongPassword.error && wrongCode.error);
    assert.equal(unknownAccount.error.reason, wrongPassword.error.reason);
    assert.equal(wrongPassword.error.reason, wrongCode.error.reason);
  });

  await t.test('malformed requests are refused', async function() {
    const account = await seed('access-test-backup-malformed');
    for (const request of [
      { user: { $ne: null }, password: digest(PASSWORD), code: account.backupCodes[0] },
      { user: 'access-test-backup-malformed', password: { $ne: null }, code: account.backupCodes[0] },
      { user: 'access-test-backup-malformed', password: digest(PASSWORD), code: { $ne: null } },
      { user: 'access-test-backup-malformed', code: account.backupCodes[0] },
      {}
    ]) {
      const outcome = await ddpCall('login', [{ backupCode: request }]);
      assert.ok(outcome.error, 'must refuse ' + JSON.stringify(request));
    }
    assert.equal((await state('access-test-backup-malformed')).backupCodesLeft, 3);
  });

  await t.test('the right password and a valid code sign in once, and two-factor stays on', async function() {
    const account = await seed('access-test-backup-good');
    const outcome = await signIn('access-test-backup-good', digest(PASSWORD), account.backupCodes[1]);
    assert.equal(outcome.error, undefined, JSON.stringify(outcome.error));
    assert.equal(outcome.result.id, account.userId);
    assert.equal(typeof outcome.result.token, 'string');
    const after = await state('access-test-backup-good');
    assert.equal(after.backupCodesLeft, 2);
    assert.equal(after.hasSecret, true, 'two-factor sign-in was never switched off');
    const again = await signIn('access-test-backup-good', digest(PASSWORD), account.backupCodes[1]);
    assert.ok(again.error, 'a code works once');
  });

  await t.test('five failures lock the backup-code path, even for the right code', async function() {
    const account = await seed('access-test-backup-lock');
    for (let attempt = 0; attempt < 5; attempt++) {
      const outcome = await signIn('access-test-backup-lock', digest(PASSWORD), 'deadbeef');
      assert.ok(outcome.error);
    }
    const locked = await signIn('access-test-backup-lock', digest(PASSWORD), account.backupCodes[0]);
    assert.ok(locked.error, 'locked');
    assert.equal(locked.error.error, 'too-many-requests');
    assert.equal((await state('access-test-backup-lock')).backupCodesLeft, 3);
  });
});
