// imports/accounts/server/test-methods.js

import { Meteor } from 'meteor/meteor';
import { Accounts } from 'meteor/accounts-base';
import { check, Match } from 'meteor/check';
import { get } from 'lodash';

const log = (Meteor.Logger ? Meteor.Logger.for('TestMethods') : console);

// Get the Patients collection
let Patients;
Meteor.startup(function(){
  if (Meteor.Collections?.Patients) {
    Patients = Meteor.Collections.Patients;
  }
});

// Only register test methods in test/development environments.
// Meteor.isProduction (NODE_ENV=production) is the authoritative gate: the
// settings key alone is opt-in, so a deployment that simply omitted
// settings.public.environment used to expose these unauthenticated methods
// (password reset for any account, Meteor.users.removeAsync({})).
if (Meteor.isProduction || get(Meteor, 'settings.public.environment') === 'production') {
  log.info('Test methods not registered (production)');
} else {
  Meteor.methods({
  'test.ping': function() {
    // Simple ping method for connectivity testing
    console.log('[test.ping] Received ping from client');
    return 'pong';
  },
    // Clear all test users (be careful with this!)
    async 'test.clearUsers'() {
      // Only allow in test environments
      if (get(Meteor, 'settings.public.environment') === 'production') {
        throw new Meteor.Error('not-allowed', 'Cannot clear users in production');
      }

      // Remove all users except the current one (if any)
      const currentUserId = this.userId;
      
      await Meteor.users.removeAsync({
        _id: { $ne: currentUserId },
        // Only remove test users (safety check)
        $or: [
          { username: /^testuser/ },
          { 'emails.address': /^test.*@example\.com$/ }
        ]
      });

      return true;
    },

    // Create a test user
    async 'test.createTestUser'(userData) {
      check(userData, {
        username: String,
        email: String,
        password: String,
        roles: Match.Optional([String])
      });

      // Only allow in test environments
      if (get(Meteor, 'settings.public.environment') === 'production') {
        throw new Meteor.Error('not-allowed', 'Cannot create test users in production');
      }

      // Check if user already exists
      const existingUser = await Accounts.findUserByUsername(userData.username) || 
                          await Accounts.findUserByEmail(userData.email);
      
      if (existingUser) {
        // Update password if user exists
        await Accounts.setPasswordAsync(existingUser._id, userData.password);
        // Test fixture (dev/TEST_RUN only): apply the caller-specified roles, if
        // any, so a suite can seed a role-appropriate actor (e.g. a dedicated
        // test clinician). With no roles param the account keeps the deployment
        // default role — the generic login user stays a plain patient.
        if (Array.isArray(userData.roles)) {
          await Meteor.users.updateAsync({ _id: existingUser._id }, { $set: { roles: userData.roles } });
        }
        return existingUser._id;
      }

      // Create new user
      const userId = await Accounts.createUserAsync({
        username: userData.username,
        email: userData.email,
        password: userData.password
      });

      // Verify email automatically for test users
      if (userId && userData.email) {
        const user = await Meteor.users.findOneAsync(userId);
        if (user.emails && user.emails[0]) {
          await Meteor.users.updateAsync(
            { _id: userId, 'emails.address': userData.email },
            { $set: { 'emails.$.verified': true } }
          );
        }
      }

      // Test fixture (dev/TEST_RUN only): apply the caller-specified roles, if
      // any, so a suite can seed a role-appropriate actor (e.g. a dedicated test
      // clinician). With no roles param the account keeps the deployment default
      // role (the generic login user stays a plain patient).
      if (userId && Array.isArray(userData.roles)) {
        await Meteor.users.updateAsync({ _id: userId }, { $set: { roles: userData.roles } });
      }
      return userId;
    },

    // Set first run status
    async 'test.setFirstRun'(isFirstRun) {
      check(isFirstRun, Boolean);

      // Only allow in test environments
      if (get(Meteor, 'settings.public.environment') === 'production') {
        throw new Meteor.Error('not-allowed', 'Cannot modify first run in production');
      }

      // In a real app, this might update a settings collection
      // For now, we'll just set it in memory
      if (!Meteor.settings.public) {
        Meteor.settings.public = {};
      }
      Meteor.settings.public.firstRun = isFirstRun;

      // If first run, clear all users
      if (isFirstRun) {
        await Meteor.users.removeAsync({});
      }

      return true;
    },

    // Check if system is in first run state
    async 'test.isFirstRun'() {
      const userCount = await Meteor.users.find().countAsync();
      return userCount === 0;
    },

    // Clear all test patients
    async 'test.clearPatients'() {
      // Only allow in test environments
      if (get(Meteor, 'settings.public.environment') === 'production') {
        throw new Meteor.Error('not-allowed', 'Cannot clear patients in production');
      }

      if (!Patients) {
        console.warn('Patients collection not available'); // phi-audit: ok
        return 0;
      }

      // Remove all test patients (those with test identifier prefix)
      const result = await Patients.removeAsync({
        'identifier.value': /^test-patient-/
      });

      log.phi('Cleared test patients', { result }, { action: 'delete' });
      return result;
    }
  });
}