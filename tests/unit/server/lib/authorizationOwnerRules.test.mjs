// tests/unit/server/lib/authorizationOwnerRules.test.mjs
//
// Who may see and revoke an app authorization on My Profile: the patient it
// is for, and the person who created it. Nobody else.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { USER_GRANT_CONTEXT_FIELDS, ownerClauses, ownerSelector, mayManageAuthorization } = require('../../../../server/lib/authorizationOwnerRules.js');

const AUTH = { _id: 'c1', patient_id: 'pat-1', authorized_by_user_id: 'user-clin' };

test('ownerClauses', async function(t) {
  await t.test('a linked patient matches by patient and by creator', function() {
    assert.deepEqual(ownerClauses({ userId: 'u1', patientId: 'pat-1' }), [{ patient_id: 'pat-1' }, { authorized_by_user_id: 'u1' }]);
  });
  await t.test('an account with no linked patient matches only what it created', function() {
    assert.deepEqual(ownerClauses({ userId: 'u1' }), [{ authorized_by_user_id: 'u1' }]);
    assert.deepEqual(ownerClauses({ userId: 'u1', patientId: '' }), [{ authorized_by_user_id: 'u1' }]);
  });
  await t.test('nothing usable gives no selector at all', function() {
    for (const caller of [null, undefined, {}, { userId: '', patientId: '' }, { userId: { $ne: null }, patientId: { $exists: false } }]) {
      assert.equal(ownerClauses(caller), null);
    }
  });
});

test('mayManageAuthorization', async function(t) {
  await t.test('the patient the authorization is for', function() {
    assert.deepEqual(mayManageAuthorization(AUTH, { userId: 'user-pat', patientId: 'pat-1' }), { allowed: true, via: 'patient' });
  });
  await t.test('the person who created it, with no patient link', function() {
    assert.deepEqual(mayManageAuthorization(AUTH, { userId: 'user-clin' }), { allowed: true, via: 'creator' });
  });
  await t.test('another patient, another clinician, or nobody', function() {
    assert.equal(mayManageAuthorization(AUTH, { userId: 'user-x', patientId: 'pat-2' }).allowed, false);
    assert.equal(mayManageAuthorization(AUTH, { userId: 'user-other-clin' }).allowed, false);
    assert.equal(mayManageAuthorization(AUTH, {}).allowed, false);
    assert.equal(mayManageAuthorization(AUTH, null).allowed, false);
    assert.equal(mayManageAuthorization(null, { userId: 'user-clin' }).allowed, false);
  });
  await t.test('a record with no creator or patient is never matched by a caller missing the same field', function() {
    assert.equal(mayManageAuthorization({ _id: 'c2' }, { userId: undefined, patientId: undefined }).allowed, false);
    assert.equal(mayManageAuthorization({ _id: 'c2' }, { userId: 'u1' }).allowed, false);
  });
});

test('a backend-services token is nobody\'s authorization', async function(t) {
  const SYSTEM = { _id: 'c3', patient_id: 'pat-1', authorized_by_user_id: 'user-clin', issuing_grant: 'client_credentials' };
  await t.test('neither the leftover patient nor the leftover creator may revoke it', function() {
    assert.equal(mayManageAuthorization(SYSTEM, { userId: 'user-pat', patientId: 'pat-1' }).allowed, false);
    assert.equal(mayManageAuthorization(SYSTEM, { userId: 'user-clin' }).allowed, false);
  });
  await t.test('the selector leaves such records out, and is null when the caller owns nothing', function() {
    assert.deepEqual(ownerSelector({ userId: 'u1', patientId: 'pat-1' }),
      { $or: [{ patient_id: 'pat-1' }, { authorized_by_user_id: 'u1' }], issuing_grant: { $ne: 'client_credentials' } });
    assert.equal(ownerSelector({}), null);
  });
  await t.test('issuing one clears the patient, the creator and the expiry', function() {
    for (const field of ['patient_id', 'user_id', 'authorized_by_user_id', 'authorization_expires_at', 'encounter_id', 'launch_context']) {
      assert.ok(USER_GRANT_CONTEXT_FIELDS.includes(field), field);
    }
  });
});
