// imports/accounts/server/methods.js

import { Meteor } from 'meteor/meteor';
import { Accounts } from 'meteor/accounts-base';
import { check } from 'meteor/check';
import { DDPRateLimiter } from 'meteor/ddp-rate-limiter';
import rpcRateLimiter from '/imports/lib/rpcRateLimiter.js';
import { Random } from 'meteor/random';
import crypto from 'crypto';
import { get } from 'lodash';
import { CarePlans } from '../../lib/schemas/SimpleSchemas/CarePlans';
import { CareTeams } from '../../lib/schemas/SimpleSchemas/CareTeams';
import { Conditions } from '../../lib/schemas/SimpleSchemas/Conditions';
import { Devices } from '../../lib/schemas/SimpleSchemas/Devices';
import { Observations } from '../../lib/schemas/SimpleSchemas/Observations';
import { MedicationStatements } from '../../lib/schemas/SimpleSchemas/MedicationStatements';
import { Patients } from '../../lib/schemas/SimpleSchemas/Patients';
import { Practitioners } from '../../lib/schemas/SimpleSchemas/Practitioners';
import { Procedures } from '../../lib/schemas/SimpleSchemas/Procedures';
import { FhirUtilities } from '../../lib/FhirUtilities';
import patientLinkRules from '/server/lib/patientLinkRules.js';
import { patientWasCreatedFor, patientLinkedToAnotherAccount } from '/imports/api/patients/patientOwnership.js';

const log = (Meteor.Logger ? Meteor.Logger.for('AccountsMethods') : console);

// Security sweep 2026-12-22 (C-2): Meteor lets a signed-in browser write the
// `profile` field of its own user document unless told otherwise, and
// profile.patientId / profile.isPractitioner were read as access decisions.
// The account document is written only by server methods from here on.
Meteor.users.deny({
  insert: function() { return true; },
  update: function() { return true; },
  remove: function() { return true; }
});

Meteor.methods({
  // Removed custom accounts.createUser and accounts.login methods
  // These are handled by Meteor's built-in accounts-password package
  
  // Test method to verify connection
  'accounts.test'() {
    console.log('[Accounts] Test method called successfully');
    return {
      success: true,
      timestamp: new Date(),
      message: 'Accounts test method is working'
    };
  },
  
  // Test method to create user server-side
  'accounts.testCreateUser'(userData) {
    check(userData, {
      username: String,
      email: String,
      password: String
    });
    
    console.log('[Accounts] Test create user method called with:', {
      username: userData.username,
      email: userData.email
    });
    
    try {
      const userId = Accounts.createUser({
        username: userData.username,
        email: userData.email,
        password: userData.password
      });
      
      console.log('[Accounts] User created successfully with ID:', userId);
      return { success: true, userId };
    } catch (error) {
      console.error('[Accounts] Server-side user creation error:', error);
      throw error;
    }
  },
  
  async 'accounts.sendResetPasswordEmail'(email) {
    check(email, String);
    
    // One address gets a few reset emails an hour, whoever asks (security
    // sweep 2026-12-22, M-5): this method could be used to flood an inbox.
    if (!resetEmailLimiter.take('reset:' + email.trim().toLowerCase(), 3, 60 * 60 * 1000)) {
      console.warn('[accounts.sendResetPasswordEmail] Refused: too many reset emails requested for one address');
      throw new Meteor.Error('too-many-requests', 'A reset email was sent recently. Please check your inbox, or try again later.');
    }

    // Find user by email
    const user = await Accounts.findUserByEmail(email);
    if (!user) {
      throw new Meteor.Error(403, 'Email address not found');
    }
    
    // Send reset password email
    try {
      await Accounts.sendResetPasswordEmail(user._id, email);
    } catch (error) {
      console.error('Error sending reset password email:', error);
      throw new Meteor.Error(500, 'Failed to send reset email. Please try again later.');
    }
    
    return true;
  },
  
  'accounts.sendVerificationEmail'(userId) {
    check(userId, String);
    
    // Only allow users to send verification email for themselves
    if (this.userId !== userId) {
      throw new Meteor.Error(403, 'Not authorized');
    }
    
    try {
      Accounts.sendVerificationEmail(userId);
    } catch (error) {
      console.error('Error sending verification email:', error);
      throw new Meteor.Error(500, 'Failed to send verification email. Please try again later.');
    }
    
    return true;
  },
  
  async 'accounts.checkEmailAvailability'(email) {
    check(email, String);
    
    const user = await Accounts.findUserByEmail(email);
    return !user; // true if email is available
  },
  
  async 'accounts.checkUsernameAvailability'(username) {
    check(username, String);
    
    const user = await Accounts.findUserByUsername(username);
    return !user; // true if username is available
  },
  
  // Check if email is configured
  'accounts.isEmailConfigured'() {
    const hasMailUrl = !!process.env.MAIL_URL;
    const smtpConfig = get(Meteor, 'settings.private.email.smtp', {});
    const hasSettingsSmtp = !!(
      smtpConfig.host &&
      smtpConfig.username &&
      smtpConfig.username !== 'YOUR_SMTP_USERNAME' &&
      smtpConfig.password
    );

    return {
      configured: hasMailUrl || hasSettingsSmtp,
      hasMailUrl: hasMailUrl
    };
  },

  // Send a test email to the current user to verify SMTP configuration
  async 'accounts.sendTestEmail'() {
    if (!this.userId) {
      throw new Meteor.Error('not-authenticated', 'User not authenticated');
    }

    const user = await Meteor.users.findOneAsync(this.userId);
    const email = get(user, 'emails.0.address');

    if (!email) {
      throw new Meteor.Error('no-email', 'Your account has no email address');
    }

    const siteName = get(Meteor, 'settings.public.title', 'Honeycomb');

    try {
      Email.send({
        to: email,
        from: get(Accounts, 'emailTemplates.from', 'noreply@example.com'),
        subject: 'Test email from ' + siteName,
        text: 'This is a test email from ' + siteName + '.\n\nIf you received this, your email configuration is working correctly.'
      });

      console.log('[accounts.sendTestEmail] Test email sent to:', email);
      return { success: true, sentTo: email };
    } catch (error) {
      console.error('[accounts.sendTestEmail] Error sending test email:', error);
      throw new Meteor.Error('send-failed', error.message || 'Failed to send test email');
    }
  },

  async 'accounts.checkAvailability'(username, email) {
    check(username, String);
    check(email, String);
    
    console.log('[Debug] checkAvailability called with:', { username, email });
    
    const userByUsername = await Accounts.findUserByUsername(username);
    const userByEmail = await Accounts.findUserByEmail(email);
    
    console.log('[Debug] findUserByUsername result:', userByUsername);
    console.log('[Debug] findUserByEmail result:', userByEmail);
    
    // Direct database check
    const directUsername = await Meteor.users.findOneAsync({ username });
    const directEmail = await Meteor.users.findOneAsync({ 'emails.address': email });
    console.log('[Debug] Direct username check:', directUsername);
    console.log('[Debug] Direct email check:', directEmail);
    console.log('[Debug] Total users:', await Meteor.users.find({}).countAsync());
    
    return {
      usernameAvailable: !userByUsername,
      emailAvailable: !userByEmail,
      suggestions: !userByUsername ? [] : [
        username + '_' + Math.floor(Math.random() * 1000),
        username + new Date().getFullYear(),
        username.replace('@', '_').replace('.', '_')
      ]
    };
  },
  
  async 'accounts.checkUserExists'(usernameOrEmail) {
    check(usernameOrEmail, String);
    
    // Whether the account exists is all the sign-in form needs. This used to
    // write the whole user document, password hash included, to the server
    // log, and told the caller whether the account had a password (security
    // sweep 2026-12-22, M-5).
    const isEmail = usernameOrEmail.includes('@');
    const user = isEmail
      ? await Accounts.findUserByEmail(usernameOrEmail)
      : await Accounts.findUserByUsername(usernameOrEmail);

    return {
      exists: !!user,
      isEmail: isEmail
    };
  },

  async 'deleteMyAccount'() {
    console.log('[deleteMyAccount] Starting account deletion process');
    
    // Get current user from the access token
    // In Meteor 3, we use this.userId for the logged-in user
    const userId = this.userId;
    
    if (!userId) {
      throw new Meteor.Error(401, 'Unauthorized - User not logged in');
    }
    
    const currentUser = await Meteor.users.findOneAsync(userId);
    
    if (!currentUser) {
      throw new Meteor.Error(404, 'User not found');
    }
    
    // Get patientId from user record
    let selectedPatientId = get(currentUser, 'patientId');
    let selectedPatient = null;
    
    // Get patient record if patientId exists
    if (selectedPatientId) {
      selectedPatient = await Patients.findOneAsync({
        $or: [
          { id: selectedPatientId },
          { _id: selectedPatientId }
        ]
      });
    }
    
    console.log('[deleteMyAccount] Deleting user:', userId);
    log.debug('[deleteMyAccount] Patient ID', { selectedPatientId });
    
    // Log HIPAA audit event if enabled
    if (get(Meteor, 'settings.private.accessControl.enableHipaaLogging')) {
      const newAuditEvent = {
        "resourceType": "AuditEvent",
        "type": {
          'code': 'DeactivateUser',
          'display': 'Deactivate User'
        },
        "action": 'Deactivation',
        "recorded": new Date(),
        "outcome": [{
          "code": {
            "display": "Operation Successful",
            "code": "success",
            "system": "http://hl7.org/fhir/issue-severity"
          }
        }],
        "agent": [{
          "name": selectedPatient ? FhirUtilities.pluckName(selectedPatient) : get(currentUser, 'fullLegalName', 'Unknown User'),
          "who": {
            "display": selectedPatient ? FhirUtilities.pluckName(selectedPatient) : get(currentUser, 'fullLegalName', 'Unknown User'),
            "reference": selectedPatientId ? `Patient/${selectedPatientId}` : ''
          },
          "requestor": false
        }],
        "source": {
          "site": Meteor.absoluteUrl(),
          "identifier": {
            "value": Meteor.absoluteUrl()
          }
        },
        "entity": [{
          "reference": {
            "reference": ''
          }
        }]
      };
      
      console.log('[deleteMyAccount] Logging HIPAA event:', newAuditEvent);
      // Use the auditEvents.log method instead
      await Meteor.callAsync("auditEvents.log", 
        'DeactivateUser',
        userId,
        selectedPatientId ? `Patient/${selectedPatientId}` : null,
        'User account and health data deleted',
        { fhirResource: newAuditEvent }
      );
    }
    
    // Delete all patient-related data
    if (selectedPatientId) {
      const patientQuery = FhirUtilities.addPatientFilterToQuery(selectedPatientId);
      
      // Delete Conditions
      const conditionsDeleted = await Conditions.removeAsync(patientQuery);
      console.log(`[deleteMyAccount] Deleted ${conditionsDeleted} conditions`);
      
      // Delete CarePlans
      const carePlansDeleted = await CarePlans.removeAsync(patientQuery);
      console.log(`[deleteMyAccount] Deleted ${carePlansDeleted} care plans`);
      
      // Delete CareTeams
      const careTeamsDeleted = await CareTeams.removeAsync(patientQuery);
      console.log(`[deleteMyAccount] Deleted ${careTeamsDeleted} care teams`);
      
      // Delete Devices
      const devicesDeleted = await Devices.removeAsync(patientQuery);
      console.log(`[deleteMyAccount] Deleted ${devicesDeleted} devices`);
      
      // Delete MedicationStatements
      const medicationStatementsDeleted = await MedicationStatements.removeAsync(patientQuery);
      console.log(`[deleteMyAccount] Deleted ${medicationStatementsDeleted} medication statements`);
      
      // Delete Observations
      const observationsDeleted = await Observations.removeAsync(patientQuery);
      console.log(`[deleteMyAccount] Deleted ${observationsDeleted} observations`);
      
      // Delete Procedures
      const proceduresDeleted = await Procedures.removeAsync(patientQuery);
      console.log(`[deleteMyAccount] Deleted ${proceduresDeleted} procedures`);
      
      // Delete Patient record
      const patientsDeleted = await Patients.removeAsync({
        $or: [
          { id: selectedPatientId },
          { _id: selectedPatientId }
        ]
      });
      log.debug('[deleteMyAccount] Deleted patient records', { patientsDeleted });
    }
    
    // Delete the user account
    await Meteor.users.removeAsync(userId);
    console.log('[deleteMyAccount] User account deleted successfully');
    
    return "User health data deleted, and account deactivated.";
  },

  async 'users.linkPatient'(patientId) {
    // Validate patientId before check() to provide clearer error message
    if (!patientId || typeof patientId !== 'string') {
      log.warn('[users.linkPatient] Invalid patientId', { patientId });
      throw new Meteor.Error(400, 'Patient ID is required and must be a string');
    }

    check(patientId, String);

    // Ensure user is logged in
    if (!this.userId) {
      throw new Meteor.Error(401, 'User must be logged in');
    }

    // Security sweep 2026-12-22 (C-2 / H-2): every patient-scoped read trusts
    // this field, so an account may point itself only at a record that was
    // created for it (server/lib/patientLinkRules.js). It used to accept any id.
    // _id first, FHIR id as a separate fallback — never $or (id-lookup rule).
    let patientRecord = await Patients.findOneAsync({ _id: patientId });
    if (!patientRecord) {
      patientRecord = await Patients.findOneAsync({ id: patientId });
    }
    if (!patientRecord) {
      log.warn('[users.linkPatient] No such patient record', { userId: this.userId });
      throw new Meteor.Error('not-found', 'Patient record not found');
    }
    const caller = await Meteor.users.findOneAsync({ _id: this.userId }, { fields: { roles: 1 } });
    const linkDecision = patientLinkRules.mayLinkAccountToPatient({
      localFamilyMode: get(Meteor, 'settings.private.accessControl.localFamilyMode', false) === true,
      roles: get(caller, 'roles', []),
      createdForCaller: await patientWasCreatedFor(this.userId, patientRecord),
      linkedToAnotherAccount: await patientLinkedToAnotherAccount(this.userId, patientRecord)
    });
    if (!linkDecision.allowed) {
      log.warn('[users.linkPatient] Refused', { userId: this.userId, reason: linkDecision.reason });
      throw new Meteor.Error('not-authorized', linkDecision.reason);
    }

    try {
      // Update the current user's patientId
      const result = await Meteor.users.updateAsync(
        { _id: this.userId },
        { $set: { patientId: patientId } }
      );

      log.debug('[users.linkPatient] Linked patient to user', { patientId, userId: this.userId });
      return result;
    } catch (error) {
      console.error('[users.linkPatient] Error:', error); // phi-audit: ok
      throw new Meteor.Error(500, 'Failed to link patient to user');
    }
  },

  async 'users.clearPatientLink'() {
    // Ensure user is logged in
    if (!this.userId) {
      throw new Meteor.Error(401, 'User must be logged in');
    }

    try {
      const result = await Meteor.users.updateAsync(
        { _id: this.userId },
        { $unset: { patientId: "" } }
      );

      log.debug('[users.clearPatientLink] Cleared patient link for user', { userId: this.userId });
      return result;
    } catch (error) {
      console.error('[users.clearPatientLink] Error:', error); // phi-audit: ok
      throw new Meteor.Error(500, 'Failed to clear patient link');
    }
  },

  async 'users.clearPractitionerLink'() {
    // Ensure user is logged in
    if (!this.userId) {
      throw new Meteor.Error(401, 'User must be logged in');
    }

    try {
      const result = await Meteor.users.updateAsync(
        { _id: this.userId },
        { $unset: { practitionerId: "", practitionerRoleId: "" } }
      );

      console.log(`[users.clearPractitionerLink] Cleared practitioner link for user ${this.userId}`);
      return result;
    } catch (error) {
      console.error('[users.clearPractitionerLink] Error:', error);
      throw new Meteor.Error(500, 'Failed to clear practitioner link');
    }
  },

  // Mint an additional login token the user can use as an API key (My Profile
  // "Regenerate" action). The current session's token stays valid — this adds
  // a new resume token rather than rotating, so a failure can't lock the user
  // out mid-session.
  async 'users.regenerateApiToken'() {
    if (!this.userId) {
      throw new Meteor.Error(401, 'User must be logged in');
    }

    try {
      const stampedToken = Accounts._generateStampedLoginToken();
      const hashedToken = Accounts._hashStampedToken(stampedToken);

      await Meteor.users.updateAsync(
        { _id: this.userId },
        { $push: { 'services.resume.loginTokens': hashedToken } }
      );

      log.debug('[users.regenerateApiToken] Minted new API token for user', { userId: this.userId });
      return stampedToken.token;
    } catch (error) {
      console.error('[users.regenerateApiToken] Error:', error); // phi-audit: ok
      throw new Meteor.Error(500, 'Failed to regenerate API token');
    }
  },

  async 'users.updatePhoneNumber'(phoneNumber) {
    check(phoneNumber, String);

    if (!this.userId) {
      throw new Meteor.Error('not-authorized', 'User must be logged in');
    }

    try {
      const result = await Meteor.users.updateAsync(
        { _id: this.userId },
        { $set: { 'profile.phoneNumber': phoneNumber } }
      );

      console.log(`[users.updatePhoneNumber] Updated phone for user ${this.userId}`);
      return result;
    } catch (error) {
      console.error('[users.updatePhoneNumber] Error:', error);
      throw new Meteor.Error(500, 'Failed to update phone number');
    }
  },

  async 'users.setWelcomeSeen'(hasSeen) {
    check(hasSeen, Boolean);

    if (!this.userId) {
      throw new Meteor.Error(401, 'User must be logged in');
    }

    try {
      const result = await Meteor.users.updateAsync(
        { _id: this.userId },
        { $set: { 'profile.hasSeenWelcome': hasSeen } }
      );

      console.log(`[users.setWelcomeSeen] Set hasSeenWelcome=${hasSeen} for user ${this.userId}`);
      return result;
    } catch (error) {
      console.error('[users.setWelcomeSeen] Error:', error);
      throw new Meteor.Error(500, 'Failed to update welcome status');
    }
  }
});

// Signed-out lookups and the reset email are limited per connection address
// (security sweep 2026-12-22, M-5). The sign-in form still learns whether an
// account exists; it cannot be used to walk the user list or flood an inbox.
const resetEmailLimiter = rpcRateLimiter.createRateLimiter();
const accountLookupRules = [
  { name: 'accounts.checkUserExists', numRequests: 30, timeInterval: 60000 },
  { name: 'accounts.checkEmailAvailability', numRequests: 30, timeInterval: 60000 },
  { name: 'accounts.checkUsernameAvailability', numRequests: 30, timeInterval: 60000 },
  { name: 'accounts.sendResetPasswordEmail', numRequests: 5, timeInterval: 10 * 60000 }
];
accountLookupRules.forEach(function(rule) {
  DDPRateLimiter.addRule(
    { type: 'method', name: rule.name, clientAddress: function() { return true; } },
    rule.numRequests,
    rule.timeInterval
  );
});

