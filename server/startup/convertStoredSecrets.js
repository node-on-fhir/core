// server/startup/convertStoredSecrets.js
//
// At startup, convert OAuthClients records that still hold an access token,
// refresh token, authorization code or client secret as issued into the
// hashed shape (server/lib/storedSecrets.js; security sweep 2026-12-22, H-1).
//
// This is the "converge in the background" step of a rolling data upgrade
// (.claude/rules/meteor/rolling-data-upgrades.md). Readers already accept
// both shapes, so the server does not wait for this. It is safe on every
// boot: a converted record no longer matches. When this logs zero old-shape
// records on every deployment, the old-shape readers can be removed.

import { Meteor } from 'meteor/meteor';
import { OAuthClients } from '/imports/collections/OAuthClients';
import storedSecrets from '/server/lib/storedSecrets.js';

const log = (Meteor.Logger ? Meteor.Logger.for('StoredSecrets') : console);

// The raw collection, so the conversion is not held up by schema validation
// of whatever else an old record carries.
function rawClients() {
  return OAuthClients._collection || OAuthClients;
}

export async function convertStoredSecrets() {
  const converted = await storedSecrets.convertOldShapeRecords(rawClients());
  const remaining = await rawClients().find(storedSecrets.oldShapeSelector()).countAsync();
  if (converted > 0 || remaining > 0) {
    log.info('OAuth client secrets and tokens: old-shape records converted to hashes', { converted: converted, remaining: remaining });
  } else {
    log.info('OAuth client secrets and tokens: no old-shape records', { converted: 0, remaining: 0 });
  }
  if (remaining > 0) {
    log.warn('Some OAuth client records still hold a secret or token as issued', { remaining: remaining });
  }
  return { converted: converted, remaining: remaining };
}

Meteor.startup(function() {
  convertStoredSecrets().catch(function(error) {
    // Readers accept both shapes, so the server keeps working; say so loudly.
    log.error('Could not convert old-shape OAuth client records', { message: error && error.message });
  });
});
