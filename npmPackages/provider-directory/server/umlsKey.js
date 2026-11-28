// npmPackages/provider-directory/server/umlsKey.js
//
// Finds the UMLS key to use for the calling user. The key never leaves the
// server and is never logged.
//
// A person's own key is saved through the core per-user key store
// (imports/api/userApiKeys/methods.js) in the `umls` slot. A host can instead
// set settings.private.vsac.apiKey or the VSAC_API_KEY environment variable.

import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';

import { pickUmlsKey } from '../lib/umlsKey.mjs';

export const UMLS_PROVIDER = 'umls';

export async function resolveUmlsKey(userId) {
  let accountKey = '';
  if (userId) {
    const user = await Meteor.users.findOneAsync({ _id: userId }, { fields: { apiKeys: 1 } });
    const entry = get(user, 'apiKeys', []).find(function(candidate) {
      return get(candidate, 'provider') === UMLS_PROVIDER;
    });
    accountKey = get(entry, 'value', '');
  }
  return pickUmlsKey({
    accountKey: accountKey,
    settingsVsacKey: get(Meteor, 'settings.private.vsac.apiKey', ''),
    settingsLegacyKey: get(Meteor, 'settings.private.nationalLibraryOfMedicine.apiKey', ''),
    envKey: process.env.VSAC_API_KEY
  });
}
