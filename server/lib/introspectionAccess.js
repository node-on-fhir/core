// server/lib/introspectionAccess.js
//
// Who may ask POST /authorizations/introspect about a token (RFC 7662
// section 2.1 requires the caller to authenticate), and which tokens they may
// learn about:
//
//   - a registered client that proves itself with its secret (HTTP Basic) may
//     ask about tokens issued to that same client;
//   - the holder of an active access token (Bearer) may ask about tokens on
//     the same authorization;
//   - a signed-in admin or sysadmin may ask about any token.
//
// Anyone else is refused with 401. A caller asking about a token that is not
// theirs is told only that it is not active.
//
// Pure and CommonJS (tests/unit/server/lib/introspectionAccess.test.mjs).

function toTime(value) {
  if (value instanceof Date) {
    return value.getTime();
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const time = new Date(value).getTime();
    return Number.isNaN(time) ? null : time;
  }
  return null;
}

// Is the access token on this record usable right now?
function accessTokenIsActive(record, now, timeoutSeconds) {
  if (!record || typeof record !== 'object' || record.revoked_at) {
    return false;
  }
  const nowMs = toTime(now) === null ? Date.now() : toTime(now);
  if (record.authorization_expires_at !== undefined && record.authorization_expires_at !== null) {
    const expiresAt = toTime(record.authorization_expires_at);
    if (expiresAt === null || nowMs >= expiresAt) {
      return false;
    }
  }
  const createdAt = toTime(record.access_token_created_at);
  if (createdAt === null) {
    return false;
  }
  const lifetime = typeof timeoutSeconds === 'number' && timeoutSeconds > 0 ? timeoutSeconds : 86400;
  return nowMs - createdAt <= lifetime * 1000;
}

// caller: { kind: 'client' | 'token-holder' | 'admin', recordId? } or null
// tokenRecordId: the _id of the OAuthClients record the asked-about token is on
function mayDescribeToken(caller, tokenRecordId) {
  if (!caller || typeof caller !== 'object') {
    return false;
  }
  if (caller.kind === 'admin') {
    return true;
  }
  if (caller.kind === 'client' || caller.kind === 'token-holder') {
    return typeof caller.recordId === 'string' && caller.recordId.length > 0 && caller.recordId === tokenRecordId;
  }
  return false;
}

module.exports = { accessTokenIsActive, mayDescribeToken };
