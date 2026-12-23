// imports/api/patientHeader/methods.js
//
// Saves the signed-in person's choice of patient-header display profile to
// their own user document (profile.preferences.patientHeader). The choice is
// per person, not per patient, and affects display only: nothing on any
// Patient record is read or changed here.

import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';

import patientHeaderProfileCore from '/imports/lib/patientHeaderProfileCore.js';

const { PREFERENCE_PATH, normalizePreference } = patientHeaderProfileCore;

Meteor.ServerMethods.define('patientHeader.savePreference', {
  allow: 'authenticated',
  description: 'Save the signed-in user\'s patient-header display profile choice',
  phi: false,
  // preference is nested and validated by normalizePreference below.
}, async function(params, context) {
  if (!context.userId) {
    throw new Meteor.Error('not-authorized', 'Sign in to save a patient header display choice.');
  }

  // Everything is passed through the same validation the header uses to read
  // it, so only known field keys and bounded strings are ever stored.
  const preference = normalizePreference(get(params, 'preference'));

  await Meteor.users.updateAsync(
    { _id: context.userId },
    { $set: { [PREFERENCE_PATH]: preference } }
  );

  context.log.info('Saved patient header display preference', {
    profileId: preference.profileId,
    customized: preference.customized,
    fieldCount: preference.customFields.length
  });
  return preference;
});
