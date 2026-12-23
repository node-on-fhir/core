// server/lib/vpnTrustRules.js
//
// Pure rules for the VPN sign-in mode (settings.private.accounts.authMode
// 'vpn', imports/startup/server/middleware-vpn.js): when the identity headers
// a reverse proxy adds to a request may be believed (security sweep
// 2026-12-22, H-5).
//
// The module used to believe x-remote-user from any request whose
// x-forwarded-for started with a private-network prefix. Both headers are set
// by whoever sends the request. Identity headers are now believed only when
// the request also carries the secret shared with the proxy, and with no
// secret configured nothing is believed.
//
// CommonJS; only node's crypto. Used by Meteor and by node --test.

const crypto = require('crypto');

const MINIMUM_SECRET_LENGTH = 32;
const USERNAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$/;

const DEFAULT_HEADERS = {
  secretHeader: 'x-vpn-proxy-secret',
  userHeader: 'x-remote-user',
  groupsHeader: 'x-remote-groups',
  emailHeader: 'x-remote-email',
  nameHeader: 'x-remote-name'
};

// settings.private.accounts.vpn (plus the VPN_PROXY_SECRET environment
// variable, which wins) as a checked configuration.
function readConfig(vpnSettings, env) {
  const settings = vpnSettings && typeof vpnSettings === 'object' ? vpnSettings : {};
  const fromEnv = env && typeof env.VPN_PROXY_SECRET === 'string' ? env.VPN_PROXY_SECRET : '';
  const secret = fromEnv.length > 0 ? fromEnv : (typeof settings.proxySecret === 'string' ? settings.proxySecret : '');
  function header(name) {
    const value = settings[name];
    return (typeof value === 'string' && value.length > 0 ? value : DEFAULT_HEADERS[name]).toLowerCase();
  }
  return {
    proxySecret: secret,
    configured: secret.length >= MINIMUM_SECRET_LENGTH,
    secretHeader: header('secretHeader'),
    userHeader: header('userHeader'),
    groupsHeader: header('groupsHeader'),
    emailHeader: header('emailHeader'),
    nameHeader: header('nameHeader'),
    autoCreateUsers: settings.autoCreateUsers === true,
    defaultRole: typeof settings.defaultRole === 'string' && settings.defaultRole.length > 0 ? settings.defaultRole : null,
    requireGroups: Array.isArray(settings.requireGroups) ? settings.requireGroups.filter(function(group) { return typeof group === 'string'; }) : [],
    mapGroupsToRoles: settings.mapGroupsToRoles && typeof settings.mapGroupsToRoles === 'object' ? settings.mapGroupsToRoles : {}
  };
}

function headerValue(headers, name) {
  const value = headers && typeof headers === 'object' ? headers[name] : undefined;
  return typeof value === 'string' ? value : '';
}

// Does this request carry the proxy's secret? Compared in constant time.
function requestIsFromTrustedProxy(headers, config) {
  if (!config || config.configured !== true) {
    return false;
  }
  const presented = headerValue(headers, config.secretHeader);
  if (presented.length === 0) {
    return false;
  }
  const expectedDigest = crypto.createHash('sha256').update(config.proxySecret).digest();
  const presentedDigest = crypto.createHash('sha256').update(presented).digest();
  return crypto.timingSafeEqual(expectedDigest, presentedDigest);
}

// The identity the proxy vouches for, or null: no secret, a wrong secret, no
// user, a malformed user name, or a missing required group all give null.
function identityFromHeaders(headers, config) {
  if (!requestIsFromTrustedProxy(headers, config)) {
    return null;
  }
  const username = headerValue(headers, config.userHeader).trim();
  if (!USERNAME_PATTERN.test(username)) {
    return null;
  }
  const groups = headerValue(headers, config.groupsHeader).split(',')
    .map(function(group) { return group.trim(); })
    .filter(function(group) { return group.length > 0 && group.length <= 128; });
  if (config.requireGroups.length > 0 && !config.requireGroups.some(function(group) { return groups.includes(group); })) {
    return null;
  }
  const email = headerValue(headers, config.emailHeader).trim();
  const name = headerValue(headers, config.nameHeader).trim();
  return {
    username: username,
    groups: groups,
    email: /^[^\s@]{1,128}@[^\s@]{1,128}$/.test(email) ? email : null,
    name: name.length > 0 ? name.slice(0, 200) : null
  };
}

// The application roles a set of VPN groups maps to. Only own properties of
// the mapping count ("constructor" is not a group).
function rolesForGroups(groups, config) {
  const roles = [];
  const mapping = config && config.mapGroupsToRoles ? config.mapGroupsToRoles : {};
  (Array.isArray(groups) ? groups : []).forEach(function(group) {
    if (!Object.prototype.hasOwnProperty.call(mapping, group)) {
      return;
    }
    const mapped = mapping[group];
    (Array.isArray(mapped) ? mapped : [mapped]).forEach(function(role) {
      if (typeof role === 'string' && role.length > 0 && !roles.includes(role)) {
        roles.push(role);
      }
    });
  });
  if (config && config.defaultRole && !roles.includes(config.defaultRole)) {
    roles.push(config.defaultRole);
  }
  return roles;
}

module.exports = { MINIMUM_SECRET_LENGTH, readConfig, requestIsFromTrustedProxy, identityFromHeaders, rolesForGroups };
