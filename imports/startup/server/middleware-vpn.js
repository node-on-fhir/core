// imports/startup/server/middleware-vpn.js
//
// VPN sign-in mode (settings.private.accounts.authMode === 'vpn'): a reverse
// proxy in front of the app authenticates people and passes their identity in
// request headers.
//
// Security sweep 2026-12-22, H-5. This module used to believe those headers
// from any request whose x-forwarded-for started with a private-network
// prefix, and its login handler took the user name and the address from the
// browser. All of that is set by whoever sends the request. Now:
//
//   - identity headers are believed only on a request that also carries the
//     secret shared with the proxy (settings.private.accounts.vpn.proxySecret
//     or VPN_PROXY_SECRET, at least 32 characters; server/lib/vpnTrustRules.js);
//   - with no secret configured, nothing is believed and nobody is provisioned;
//   - the 'vpn' login handler and vpn.login refuse: a DDP connection does not
//     carry the proxy's headers, so there is nothing on it the server can
//     trust. Signing a VPN user in needs a session the server issues over an
//     HTTP request that came through the proxy, which is not built yet.
//
// The proxy must strip the identity headers and the secret header from what
// clients send, and set them itself.

import { Meteor } from 'meteor/meteor';
import { WebApp } from 'meteor/webapp';
import { Accounts } from 'meteor/accounts-base';
import { get } from 'lodash';
import vpnTrustRules from '/server/lib/vpnTrustRules.js';

const log = (Meteor.Logger ? Meteor.Logger.for('VpnAuth') : console);

const vpnConfig = vpnTrustRules.readConfig(get(Meteor, 'settings.private.accounts.vpn'), process.env);

if (vpnConfig.configured) {
  log.info('VPN sign-in mode: identity headers are accepted from the proxy that presents the shared secret', {
    secretHeader: vpnConfig.secretHeader, userHeader: vpnConfig.userHeader, autoCreateUsers: vpnConfig.autoCreateUsers
  });
} else {
  log.error('VPN sign-in mode is on but no proxy secret of at least ' + vpnTrustRules.MINIMUM_SECRET_LENGTH +
    ' characters is configured (settings.private.accounts.vpn.proxySecret or VPN_PROXY_SECRET). Identity headers will be ignored.');
}

// Create the account the proxy vouches for, or bring it up to date.
async function createOrUpdateVpnUser(identity) {
  const roles = vpnTrustRules.rolesForGroups(identity.groups, vpnConfig);
  const existing = await Meteor.users.findOneAsync({ 'services.vpn.username': identity.username }, { fields: { _id: 1, emails: 1 } });

  if (existing) {
    const updates = {
      'services.vpn.lastSeenAt': new Date(),
      'services.vpn.groups': identity.groups
    };
    if (identity.name) {
      updates['profile.name'] = identity.name;
    }
    const modifier = { $set: updates };
    if (roles.length > 0) {
      modifier.$addToSet = { roles: { $each: roles } };
    }
    await Meteor.users.updateAsync({ _id: existing._id }, modifier);
    log.debug('Updated VPN account', { userId: existing._id });
    return existing._id;
  }

  if (!vpnConfig.autoCreateUsers) {
    log.info('No account for this VPN user and autoCreateUsers is off; nothing created');
    return null;
  }
  const userId = await Accounts.insertUserDoc({}, {
    username: identity.username,
    emails: identity.email ? [{ address: identity.email, verified: true }] : undefined,
    profile: { name: identity.name || identity.username, source: 'vpn' },
    roles: roles,
    services: {
      vpn: { username: identity.username, groups: identity.groups, createdAt: new Date(), lastSeenAt: new Date() }
    }
  });
  log.info('Created VPN account', { userId: userId });
  return userId;
}

WebApp.connectHandlers.use(function(req, res, next) {
  const identity = vpnTrustRules.identityFromHeaders(req.headers, vpnConfig);
  if (!identity) {
    // No trusted identity on this request. Say so only when someone sent the
    // identity header without the proxy's secret.
    if (get(req, ['headers', vpnConfig.userHeader])) {
      log.warn('Ignored a VPN identity header on a request without the proxy secret');
    }
    next();
    return;
  }

  req.vpnContext = identity;
  createOrUpdateVpnUser(identity).catch(function(error) {
    log.error('Could not create or update the VPN account', { message: get(error, 'message') });
  });
  next();
});

// A DDP connection carries none of the proxy's headers, so nothing a browser
// sends in a login request can prove a VPN identity. Refuse.
Accounts.registerLoginHandler('vpn', function(loginRequest) {
  if (!loginRequest || loginRequest.vpn === undefined) {
    return undefined; // Let other handlers try
  }
  log.warn('Refused a VPN login request: identity cannot be asserted by the browser');
  throw new Meteor.Error('vpn-login-unavailable', 'VPN sign-in cannot be requested this way.');
});

Meteor.methods({
  'vpn.getCurrentUser': function() {
    // Identity headers do not reach a DDP connection; there is nothing to report.
    return null;
  },

  'vpn.login': function() {
    log.warn('Refused vpn.login: identity cannot be established on a DDP connection');
    throw new Meteor.Error('vpn-login-unavailable', 'VPN sign-in cannot be requested this way.');
  }
});

Meteor.publish('vpn.status', function() {
  this.added('vpn_status', 'current', { authenticated: false });
  this.ready();
});

log.info('VPN authentication middleware loaded');
