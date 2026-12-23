// npmPackages/patient-matching/server/security/requestAuthentication.js
//
// Authentication for the package's HTTP match routes (/idi/match and
// /fhir/Patient/$match), which used to answer anyone (CareCommons security
// assessment 2026-12-23, NF-1). Patient matching is a clinician /
// administrator function, so a request must carry a credential the host
// accepts AND that credential must belong to a clinician, an administrator,
// the operator's system account, or an OAuth client an administrator has
// verified and given a clinician role. Fails closed.
//
// Credentials are resolved by the host's authorization module
// (global.FhirAuth, server/lib/FhirAuth.js); the role decision is the same
// table the method pipeline uses (Meteor.MethodAccess.rules.decide).
import { Meteor } from 'meteor/meteor';
import { Accounts } from 'meteor/accounts-base';
import { get } from 'lodash';

const log = (Meteor.Logger ? Meteor.Logger.for('patient-matching') : console);

function refusal(status, message) {
  return { status: status, message: message };
}

// A context FhirAuth resolved from an OAuth access token, a verified OAuth
// client, or the system account. Those paths check expiry and revocation; its
// login-token paths do not, so a login token is re-checked below.
function isOAuthShaped(context) {
  return Boolean(
    get(context, 'isOAuthToken') ||
    get(context, 'isOAuthClient') ||
    get(context, 'isSystemAccount')
  );
}

// "Authorization: Bearer <meteor login token>" (or the `session` header) to
// its user, or null. Unexpired tokens only.
async function userForLoginToken(req) {
  const header = String(get(req, 'headers.authorization', ''));
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : String(get(req, 'headers.session', '') || '').trim();
  if (!token) {
    return null;
  }
  const hashedToken = Accounts._hashLoginToken(token);
  const user = await Meteor.users.findOneAsync(
    { 'services.resume.loginTokens.hashedToken': hashedToken },
    { fields: { roles: 1, 'services.resume.loginTokens': 1 } }
  );
  if (!user) {
    return null;
  }
  const record = get(user, 'services.resume.loginTokens', []).find(function(candidate) {
    return candidate.hashedToken === hashedToken;
  });
  const issued = record && record.when ? new Date(record.when).getTime() : NaN;
  const lifetime = Accounts._getTokenLifetimeMs();
  if (!Number.isFinite(issued) || !(lifetime > 0) || (Date.now() - issued) >= lifetime) {
    log.info('match request refused: login token is expired or undated');
    return null;
  }
  return user;
}

// Returns { status: 200, userId, roles, contextRole, ip } for a clinician or
// administrator, or { status: 401 | 403 | 503, message }.
export async function authenticateClinicianRequest(req, what) {
  const access = Meteor.MethodAccess;
  const FhirAuth = global.FhirAuth;
  if (!access || !FhirAuth) {
    log.error('match request refused: the host authorization modules are not available');
    return refusal(503, 'Authorization module unavailable');
  }

  let identity = null;
  try {
    const context = await FhirAuth.parseUserAuthorization(req);
    const authorized = context ? (await FhirAuth.isAuthorized(context)) === true : false;
    // A 'noauth' context means authentication is switched off for the FHIR
    // API; that is not a credential, and this route does not honour it.
    if (context && authorized && context.userId && context.role !== 'noauth' && isOAuthShaped(context)) {
      identity = { userId: String(context.userId), contextRole: context.role };
    }
  } catch (error) {
    // A credential that cannot be parsed is treated as no credential (401 below).
    log.warn('match request: authorization could not be parsed', { message: error.message });
  }

  if (!identity) {
    const loginUser = await userForLoginToken(req);
    if (loginUser) {
      identity = { userId: loginUser._id, roles: get(loginUser, 'roles', []) };
    }
  }
  if (!identity) {
    return refusal(401, 'Authentication required');
  }

  if (!Array.isArray(identity.roles)) {
    const user = await Meteor.users.findOneAsync({ _id: identity.userId }, { fields: { roles: 1 } });
    identity.roles = get(user, 'roles', []);
  }

  const decision = access.rules.decide({
    allow: 'clinician',
    userId: identity.userId,
    roles: identity.roles,
    contextRole: identity.contextRole,
    methodName: what
  });
  if (!get(decision, 'allowed')) {
    log.warn('match request refused: caller is not a clinician or administrator', { userId: identity.userId });
    return refusal(403, 'Patient matching is limited to clinicians and administrators');
  }

  return {
    status: 200,
    userId: identity.userId,
    roles: identity.contextRole ? identity.roles.concat([identity.contextRole]) : identity.roles,
    ip: get(req, 'socket.remoteAddress')
  };
}
