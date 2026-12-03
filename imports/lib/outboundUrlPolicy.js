// imports/lib/outboundUrlPolicy.js
//
// SERVER ONLY. One place for "may the server fetch this caller-supplied URL?".
// Wraps the pure guard (server/lib/outboundUrlGuard.js) with this deployment's
// settings:
//
//   settings.private.fhir.outboundFetchAllowlist    optional list of hostnames;
//                                                   when set, only those hosts
//                                                   (and their subdomains)
//   settings.private.fhir.allowPrivateOutboundUrls  development opt-in for
//                                                   loopback / private targets;
//                                                   ignored in production
//
// Lives under imports/ so workflow packages can import it by absolute path.

import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';

import outboundUrlGuard from '/server/lib/outboundUrlGuard.js';

const log = (Meteor.Logger ? Meteor.Logger.for('OutboundUrlPolicy') : console);

export function outboundGuardOptions(allowlistSetting) {
  return outboundUrlGuard.outboundGuardOptions(get(Meteor, 'settings.private'), process.env, allowlistSetting);
}

// Returns { safe, reason }.
export function checkOutboundUrl(url, allowlistSetting) {
  return outboundUrlGuard.isSafeOutboundUrl(url, outboundGuardOptions(allowlistSetting));
}

// Throws Meteor.Error('unsafe-url') unless the server may fetch `url`.
export function assertSafeOutboundUrl(url, purpose) {
  const check = checkOutboundUrl(url);
  if (!check.safe) {
    log.warn('outbound request refused', { purpose: purpose, reason: check.reason });
    throw new Meteor.Error('unsafe-url', 'The server will not send a request to that address (' + check.reason + ').');
  }
}
