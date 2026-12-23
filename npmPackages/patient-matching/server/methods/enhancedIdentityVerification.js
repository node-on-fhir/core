// packages/patient-matching/server/methods/enhancedIdentityVerification.js
//
// rpc-migration: Meteor.methods -> Meteor.ServerMethods.define (npmPackages
// exemplar — GLOBAL Meteor.ServerMethods). Legacy 'PatientMatching.*' names
// renamed to 'patientMatching.*' + aliases. All four methods had `if
// (!this.userId) throw` guards -> deleted in favor of requireAuth default true.
// phi: true (identity proofing over Patient records). The former
// `updateIdentifiersWithVerification` method (invoked via
// `this.updateIdentifiersWithVerification`, not `Meteor.call`) is not an RPC —
// converted to a module-level helper (it never used `this`).
//
// CareCommons security assessment 2026-12-23, NF-12: startIdentityVerification
// and getVerificationStatus acted on whatever patientId the caller sent. Both
// now bind it to the caller (their own record, or any record for a clinician /
// administrator, which is audited), as completeIdentityVerification already
// bound its session. getProviderStatus (provider configuration and its
// warnings) is no longer public.
import { Meteor } from 'meteor/meteor';
import { Mongo } from 'meteor/mongo';
import { identityProofing } from '../identity-providers/IdentityProofing';
import { methodAccess, patientsCollection, findPatientByPlainId } from '../methodAccess.js';

// One collection object for the proofing sessions. It used to be constructed
// inside each handler, which throws on the second call in a process.
const Sessions = new Mongo.Collection('identityProofingSessions');

const PROVIDERS = ['mock', 'idme', 'loginGov', 'clear', 'auth0', 'verato', 'onfido', 'jumio'];

// Former method 'updateIdentifiersWithVerification' — a pure helper that was
// registered in the Meteor.methods map only so completeIdentityVerification
// could call it via `this.updateIdentifiersWithVerification(...)`. It never
// touched `this`; promoted to a module function (not exposed as an RPC).
function updateIdentifiersWithVerification(patient, verifiedAttributes) {
  const identifiers = patient.identifier || [];

  // Add verified flag to existing identifiers
  identifiers.forEach(id => {
    if (id.system === 'http://hl7.org/fhir/sid/us-ssn' && verifiedAttributes.ssn?.verified) {
      id.extension = [{
        url: 'http://hl7.org/fhir/StructureDefinition/identifier-reliability',
        valueCode: 'verified'
      }];
    }
  });

  return identifiers;
}

/**
 * Start enhanced identity verification with external provider
 */
Meteor.ServerMethods.define('patientMatching.startIdentityVerification', {
  description: 'Start an enhanced identity verification session with an external provider',
  aliases: ['PatientMatching.startIdentityVerification'],
  phi: true,
  allow: 'authenticated',
  positionalParams: ['options'],
  schemaObject: {
    type: 'object',
    properties: {
      options: {
        type: 'object',
        properties: {
          patientId: { type: 'string' },
          requiredIAL: { type: 'string', enum: ['IAL1', 'IAL2', 'IAL3'] },
          provider: { type: 'string' }
        },
        required: ['patientId', 'requiredIAL']
      }
    },
    required: ['options']
  }
}, async function(params, context){
  const options = params.options || {};
  const { patientId, requiredIAL } = options;
  const provider = options.provider === undefined ? 'idme' : options.provider;
  if (typeof provider !== 'string' || !PROVIDERS.includes(provider)) {
    throw new Meteor.Error('invalid-params', 'Unknown identity provider.');
  }

  // The patient must be one this caller may reach
  const access = methodAccess();
  await access.requirePatientAccess(context, patientId);
  const patient = await findPatientByPlainId(patientId);
  if (!patient) {
    throw new Meteor.Error(404, 'Patient not found');
  }
  await access.audit(context, {
    method: 'patientMatching.startIdentityVerification',
    action: 'execute',
    patientId: patient._id,
    resourceType: 'Patient',
    resourceId: patient._id,
    description: 'Identity verification session started (' + provider + ')'
  });

  try {
    // Start identity proofing session
    const proofingService = new identityProofing.constructor(provider);
    const session = await proofingService.startProofingSession(patient, requiredIAL);

    // Store session for callback (keyed to the record's primary key)
    await Sessions.insertAsync({
      ...session,
      patientId: patient._id,
      userId: context.userId,
      createdAt: new Date()
    });

    return {
      success: true,
      sessionId: session.sessionId,
      verificationUrl: session.verificationUrl,
      provider: session.provider
    };
  } catch (error) {
    context.log.error('Error starting identity verification', { error: error.message });
    throw new Meteor.Error(500, error.message);
  }
});

/**
 * Complete identity verification after callback
 */
Meteor.ServerMethods.define('patientMatching.completeIdentityVerification', {
  description: 'Complete an identity verification session after the provider callback and stamp verified attributes',
  aliases: ['PatientMatching.completeIdentityVerification'],
  phi: true,
  allow: 'authenticated',
  positionalParams: ['sessionId', 'authorizationCode'],
  schemaObject: {
    type: 'object',
    properties: {
      sessionId: { type: 'string' },
      authorizationCode: { type: 'string' }
    },
    required: ['sessionId', 'authorizationCode']
  }
}, async function(params, context){
  const { sessionId, authorizationCode } = params;

  const access = methodAccess();
  access.assertPlainId(sessionId, 'sessionId');
  access.assertPlainId(authorizationCode, 'authorizationCode');
  const session = await Sessions.findOneAsync({ sessionId });

  if (!session) {
    throw new Meteor.Error(404, 'Session not found');
  }

  if (session.userId !== context.userId) {
    throw new Meteor.Error('not-authorized', 'Not authorized for this session');
  }
  // The session's patient must still be one this caller may reach
  await access.requirePatientAccess(context, session.patientId);
  const Patients = patientsCollection();

  try {
    const proofingService = new identityProofing.constructor(session.provider);
    const result = await proofingService.verifySession(sessionId, authorizationCode);

    // Update patient record with verified identity
    if (result.verified) {
      await Patients.updateAsync({ _id: session.patientId }, {
        $set: {
          'extension': [{
            url: 'http://hl7.org/fhir/us/identity-matching/StructureDefinition/identity-assurance-level',
            valueCode: result.achievedIAL
          }],
          'identifier': updateIdentifiersWithVerification(
            (await Patients.findOneAsync({ _id: session.patientId })) || {},
            result.verifiedAttributes || {}
          )
        }
      });
      await access.audit(context, {
        method: 'patientMatching.completeIdentityVerification',
        action: 'update',
        patientId: session.patientId,
        resourceType: 'Patient',
        resourceId: session.patientId,
        description: 'Identity assurance level recorded on the patient record'
      });
    }

    // Update session
    await Sessions.updateAsync({ _id: session._id }, {
      $set: {
        completed: true,
        result,
        completedAt: new Date()
      }
    });

    return result;
  } catch (error) {
    context.log.error('Error completing identity verification', { error: error.message });
    throw new Meteor.Error(500, error.message);
  }
});

/**
 * Get verification status for a patient
 */
Meteor.ServerMethods.define('patientMatching.getVerificationStatus', {
  description: 'Report the current identity assurance level and verified identifiers for a patient',
  aliases: ['PatientMatching.getVerificationStatus'],
  phi: true,
  allow: 'authenticated',
  positionalParams: ['patientId'],
  schemaObject: {
    type: 'object',
    properties: { patientId: { type: 'string' } },
    required: ['patientId']
  }
}, async function(params, context){
  const { patientId } = params;

  // The patient must be one this caller may reach
  const access = methodAccess();
  await access.requirePatientAccess(context, patientId);
  const patient = await findPatientByPlainId(patientId);

  if (!patient) {
    throw new Meteor.Error(404, 'Patient not found');
  }
  await access.audit(context, {
    method: 'patientMatching.getVerificationStatus',
    action: 'read',
    patientId: patient._id,
    resourceType: 'Patient',
    resourceId: patient._id,
    description: 'Identity verification status read'
  });

  // Extract IAL from extensions
  const ialExtension = patient.extension?.find(
    ext => ext.url === 'http://hl7.org/fhir/us/identity-matching/StructureDefinition/identity-assurance-level'
  );

  // Check for verified identifiers
  const verifiedIdentifiers = (patient.identifier || []).filter(id =>
    id.extension?.some(ext =>
      ext.url === 'http://hl7.org/fhir/StructureDefinition/identifier-reliability' &&
      ext.valueCode === 'verified'
    )
  );

  return {
    patientId,
    currentIAL: ialExtension?.valueCode || 'IAL0',
    verifiedIdentifiers: verifiedIdentifiers.map(id => ({
      system: id.system,
      type: id.type?.text,
      verified: true
    })),
    lastVerified: patient.meta?.lastUpdated
  };
});

/**
 * Get identity provider status and configuration
 */
Meteor.ServerMethods.define('patientMatching.getProviderStatus', {
  description: 'Report configured identity providers, the active provider, and configuration warnings',
  aliases: ['PatientMatching.getProviderStatus'],
  // Reports settings-derived provider configuration and its warnings (never
  // secrets). The only caller is the signed-in /identity-assurance page.
  allow: 'authenticated'
}, async function(){
  const warnings = [];
  const availableProviders = [];
  let activeProvider = 'none';
  let configStatus = 'Not configured';

  // Check if we're in development mode
  const isDevelopment = Meteor.settings?.development?.mockIdentityProvider ||
                        Meteor.settings?.private?.identityProviders?.mock?.enabled;

  // Check each provider's configuration
  const providers = Meteor.settings?.private?.identityProviders || {};

  // Mock provider
  if (providers.mock?.enabled) {
    availableProviders.push('mock');
    activeProvider = 'mock';
    configStatus = 'Mock provider active (Development)';
  }

  // ID.me
  if (providers.idme?.enabled) {
    if (!providers.idme?.clientId || !providers.idme?.clientSecret) {
      warnings.push('ID.me enabled but missing credentials');
    } else {
      availableProviders.push('ID.me');
      if (activeProvider === 'none') activeProvider = 'ID.me';
    }
  }

  // Login.gov
  if (providers.loginGov?.enabled) {
    if (!providers.loginGov?.clientId || !providers.loginGov?.privateKeyPath) {
      warnings.push('Login.gov enabled but missing credentials');
    } else {
      availableProviders.push('Login.gov');
      if (activeProvider === 'none') activeProvider = 'Login.gov';
    }
  }

  // CLEAR
  if (providers.clear?.enabled) {
    if (!providers.clear?.partnerId || !providers.clear?.apiKey) {
      warnings.push('CLEAR enabled but missing credentials');
    } else {
      availableProviders.push('CLEAR');
      if (activeProvider === 'none') activeProvider = 'CLEAR';
    }
  }

  // Other providers
  ['auth0', 'verato', 'onfido', 'jumio'].forEach(provider => {
    if (providers[provider]?.enabled) {
      availableProviders.push(provider.charAt(0).toUpperCase() + provider.slice(1));
    }
  });

  // Add warnings for common issues
  if (availableProviders.length === 0) {
    warnings.push('No identity providers are enabled');
  }

  if (!isDevelopment && activeProvider === 'mock') {
    warnings.push('Using mock provider in production is not recommended');
  }

  if (availableProviders.length > 0 && activeProvider !== 'mock') {
    configStatus = `${availableProviders.length} provider(s) configured`;
  }

  return {
    isDevelopment,
    activeProvider,
    availableProviders,
    configStatus,
    warnings,
    defaultProvider: Meteor.settings?.public?.identityVerification?.defaultProvider || 'mock',
    requiredIAL: Meteor.settings?.public?.identityVerification?.requiredIAL || 'IAL1',
    sessionTimeout: Meteor.settings?.public?.identityVerification?.sessionTimeout || 1800000
  };
});
