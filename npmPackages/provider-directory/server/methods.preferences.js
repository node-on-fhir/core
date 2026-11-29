// npmPackages/provider-directory/server/methods.preferences.js
//
// providerDirectory.savePreferences stores how the signed-in person likes the
// directory's search results laid out, on their own user document at
// profile.preferences.providerDirectory. The values are checked against the
// allowlist in ../lib/directoryPreferences.mjs, so nothing else can be written
// through this method. The client reads them back from Meteor.user().

import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';

import { PREFERENCES_PATH, normalizePreferences } from '../lib/directoryPreferences.mjs';

const log = (Meteor.Logger ? Meteor.Logger.for('provider-directory') : console);

Meteor.ServerMethods.define('providerDirectory.savePreferences', {
  description: 'Save the caller\'s Provider Directory view preferences (section layout, row count, section order) on their own user profile.',
  requireAuth: true,
  schemaObject: {
    type: 'object',
    properties: {
      sectionsExpanded: { type: 'boolean' },
      rowLimit: { type: 'number' },
      overflow: { type: 'string' },
      endpointsFirst: { type: 'boolean' },
      showPrecisionScan: { type: 'boolean' }
    }
  }
}, async function (params, context) {
  if (!context.userId) {
    throw new Meteor.Error('not-authorized', 'Sign in to save directory preferences.');
  }
  const user = await Meteor.users.findOneAsync({ _id: context.userId }, { fields: { profile: 1 } });
  if (!user) {
    throw new Meteor.Error('not-found', 'Your account could not be found.');
  }
  // A partial save keeps the other saved values.
  const merged = normalizePreferences(Object.assign({}, get(user, PREFERENCES_PATH, {}), params || {}));
  const setDoc = {};
  setDoc[PREFERENCES_PATH] = merged;
  await Meteor.users.updateAsync({ _id: context.userId }, { $set: setDoc });
  log.debug('directory preferences saved', { preferences: merged });
  return merged;
});
