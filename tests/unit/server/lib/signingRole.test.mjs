// tests/unit/server/lib/signingRole.test.mjs
//
// Who may ask the server to sign with its own key (admin or sysadmin), and
// which JWT header fields such a caller may set.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  SIGNING_ROLES,
  hasSigningRole,
  userMaySign,
  buildSignedHeader
} = require('../../../../server/lib/signingRole.js');

test('signing roles are admin and sysadmin', function() {
  assert.deepEqual(SIGNING_ROLES.slice().sort(), ['admin', 'sysadmin']);
});

test('hasSigningRole', async function(t) {
  await t.test('admin and sysadmin are accepted', function() {
    assert.equal(hasSigningRole(['admin']), true);
    assert.equal(hasSigningRole(['user', 'sysadmin']), true);
  });

  await t.test('role objects from older data are accepted', function() {
    assert.equal(hasSigningRole([{ _id: 'sysadmin' }]), true);
  });

  await t.test('other roles are refused', function() {
    assert.equal(hasSigningRole(['user']), false);
    assert.equal(hasSigningRole(['healthcare practitioner', 'patient']), false);
    assert.equal(hasSigningRole(['administrator']), false);
    assert.equal(hasSigningRole([{ _id: 'user' }, null, 7]), false);
  });

  await t.test('a non-array is refused', function() {
    assert.equal(hasSigningRole(undefined), false);
    assert.equal(hasSigningRole(null), false);
    assert.equal(hasSigningRole('admin'), false);
    assert.equal(hasSigningRole({ admin: true }), false);
  });
});

test('userMaySign', async function(t) {
  await t.test('no user id is refused without a lookup', async function() {
    let lookups = 0;
    const deps = { findUserRoles: async function() { lookups++; return ['admin']; } };
    assert.equal(await userMaySign(null, deps), false);
    assert.equal(await userMaySign('', deps), false);
    assert.equal(await userMaySign({ $ne: null }, deps), false);
    assert.equal(lookups, 0);
  });

  await t.test('role on the user document admits', async function() {
    const deps = { findUserRoles: async function(userId) { return userId === 'u1' ? ['sysadmin'] : ['user']; } };
    assert.equal(await userMaySign('u1', deps), true);
    assert.equal(await userMaySign('u2', deps), false);
  });

  await t.test('an unknown user is refused', async function() {
    assert.equal(await userMaySign('ghost', { findUserRoles: async function() { return undefined; } }), false);
  });

  await t.test('the second role store can admit', async function() {
    const deps = {
      findUserRoles: async function() { return ['user']; },
      lookupAssignedRole: async function(userId, roles) {
        assert.deepEqual(roles.slice().sort(), ['admin', 'sysadmin']);
        return userId === 'u3';
      }
    };
    assert.equal(await userMaySign('u3', deps), true);
    assert.equal(await userMaySign('u4', deps), false);
  });

  await t.test('a failing or truthy-but-not-true second store is refused', async function() {
    const throwing = {
      findUserRoles: async function() { return []; },
      lookupAssignedRole: async function() { throw new Error('roles collection unavailable'); }
    };
    assert.equal(await userMaySign('u5', throwing), false);
    const truthy = {
      findUserRoles: async function() { return []; },
      lookupAssignedRole: async function() { return 'yes'; }
    };
    assert.equal(await userMaySign('u5', truthy), false);
  });

  await t.test('missing data access is refused', async function() {
    assert.equal(await userMaySign('u6', undefined), false);
    assert.equal(await userMaySign('u6', {}), false);
  });
});

test('buildSignedHeader', async function(t) {
  await t.test('the caller cannot choose the algorithm', function() {
    assert.deepEqual(buildSignedHeader({ alg: 'none' }, 'RS256'), { alg: 'RS256' });
    assert.deepEqual(buildSignedHeader({ alg: 'HS256', typ: 'JWT' }, 'RS256'), { typ: 'JWT', alg: 'RS256' });
  });

  await t.test('typ, kid and x5c pass through', function() {
    const header = buildSignedHeader({ typ: 'JWT', kid: 'key-1', x5c: ['MIIB...'] }, 'RS256');
    assert.deepEqual(header, { typ: 'JWT', kid: 'key-1', x5c: ['MIIB...'], alg: 'RS256' });
  });

  await t.test('key-pointing and unknown fields are dropped', function() {
    const header = buildSignedHeader({
      jku: 'https://attacker.example/jwks.json',
      jwk: { kty: 'RSA' },
      x5u: 'https://attacker.example/cert.pem',
      crit: ['exp'],
      custom: 'x'
    }, 'RS256');
    assert.deepEqual(header, { alg: 'RS256' });
  });

  await t.test('wrongly typed values are dropped', function() {
    assert.deepEqual(buildSignedHeader({ kid: { $ne: 1 }, typ: 7, x5c: 'not-an-array' }, 'RS256'), { alg: 'RS256' });
    assert.deepEqual(buildSignedHeader({ x5c: ['ok', 3] }, 'RS256'), { alg: 'RS256' });
  });

  await t.test('inherited fields are ignored and the input is not changed', function() {
    const inherited = Object.create({ kid: 'inherited' });
    assert.deepEqual(buildSignedHeader(inherited, 'RS256'), { alg: 'RS256' });
    const input = { typ: 'JWT', x5c: ['a'] };
    const header = buildSignedHeader(input, 'RS256');
    header.x5c.push('b');
    assert.deepEqual(input, { typ: 'JWT', x5c: ['a'] });
  });

  await t.test('no header at all still yields the algorithm', function() {
    assert.deepEqual(buildSignedHeader(undefined, 'RS256'), { alg: 'RS256' });
    assert.deepEqual(buildSignedHeader(null, 'RS256'), { alg: 'RS256' });
    assert.deepEqual(buildSignedHeader(['typ'], 'RS256'), { alg: 'RS256' });
  });
});
