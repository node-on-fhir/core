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
import { fetch } from 'meteor/fetch';

import outboundUrlGuard from '/server/lib/outboundUrlGuard.js';

const log = (Meteor.Logger ? Meteor.Logger.for('OutboundUrlPolicy') : console);

export function outboundGuardOptions(allowlistSetting) {
  return outboundUrlGuard.outboundGuardOptions(get(Meteor, 'settings.private'), process.env, allowlistSetting);
}

// Returns { safe, reason }.
export function checkOutboundUrl(url, allowlistSetting) {
  return outboundUrlGuard.isSafeOutboundUrl(url, outboundGuardOptions(allowlistSetting));
}

// Fetch a caller-supplied URL: the URL, what its hostname resolves to, and
// every redirect hop are checked (server/lib/outboundUrlGuard.js safeFetch).
// Throws Meteor.Error('unsafe-url') when any of them is refused; other fetch
// errors pass through unchanged.
export async function safeOutboundFetch(url, init, purpose) {
  try {
    return await outboundUrlGuard.safeFetch(url, init, fetch, outboundGuardOptions());
  } catch (error) {
    if (error && error.code === 'unsafe-url') {
      log.warn('outbound request refused', { purpose: purpose, reason: error.reason });
      throw new Meteor.Error('unsafe-url', 'The server will not send a request to that address (' + error.reason + ').');
    }
    throw error;
  }
}

// Throws Meteor.Error('unsafe-url') unless the server may fetch `url`.
// (Literal check only; use safeOutboundFetch to make the request.)
export function assertSafeOutboundUrl(url, purpose) {
  const check = checkOutboundUrl(url);
  if (!check.safe) {
    log.warn('outbound request refused', { purpose: purpose, reason: check.reason });
    throw new Meteor.Error('unsafe-url', 'The server will not send a request to that address (' + check.reason + ').');
  }
}
