// packages/patient-matching/lib/methods/verifyIdentity.js
//
// rpc-migration: Meteor.methods -> Meteor.ServerMethods.define (npmPackages
// exemplar — GLOBAL Meteor.ServerMethods). Legacy 'PatientMatching.verifyIdentity'
// renamed to 'patientMatching.verifyIdentity' + alias.
//
// CareCommons security assessment 2026-12-23 (NF-1 review of the package's
// public methods): this method was public, looked a patient up with an
// `$or` over _id / id / identifier.value built from the caller's value, and
// reported which identity checks that patient's record passes. It now requires
// sign-in and binds the patient id to the caller (their own record, or any
// record for a clinician / administrator); the lookup is by primary key, then
// FHIR id, and by business identifier only for a caller with full access.
import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';
import { IdentityValidation } from '../utils/identityValidation';
import { methodAccess, patientsCollection, findPatientByPlainId } from '../../server/methodAccess.js';

Meteor.ServerMethods.define('patientMatching.verifyIdentity', {
  description: 'Verify a patient identity to a requested NIST 800-63 assurance level (IAL1/2/3)',
  aliases: ['PatientMatching.verifyIdentity'],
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
          level: { type: 'string' },
          additionalCredentials: { type: 'array', items: { type: 'object' } },
          biometricData: { type: 'object' }
        },
        required: ['patientId']
      }
    },
    required: ['options']
  }
}, async function(params, context){
  const options = params.options || {};
  context.log.info('patientMatching.verifyIdentity called');

  const { patientId, biometricData } = options;
  const level = ['basic', 'standard', 'enhanced'].includes(options.level) ? options.level : 'basic';
  const additionalCredentials = (Array.isArray(options.additionalCredentials) ? options.additionalCredentials : []).slice(0, 10);

  const access = methodAccess();
  access.assertPlainId(patientId, 'patientId');
  const caller = await access.requireCaller(context);

  // Find the patient. Anyone without full access must name one of their own
  // records; a clinician or administrator may also name a business identifier.
  let patient = null;
  if (caller.fullAccess) {
    patient = await findPatientByPlainId(patientId);
    if (!patient) {
      patient = await patientsCollection().findOneAsync({ 'identifier.value': patientId });
    }
    if (!patient) {
      throw new Meteor.Error(404, 'Patient not found. Please verify the patient ID is correct.');
    }
  } else {
    await access.requirePatientAccess(context, patientId);
    patient = await findPatientByPlainId(patientId);
    if (!patient) {
      throw new Meteor.Error(404, 'Patient not found. Please verify the patient ID is correct.');
    }
  }
  await access.audit(context, {
    method: 'patientMatching.verifyIdentity',
    action: 'execute',
    patientId: patient._id,
    resourceType: 'Patient',
    resourceId: patient._id,
    description: 'Identity verification check (' + level + ')'
  });

  try {
    // Check if mock provider is enabled
    const isMockEnabled = get(Meteor, 'settings.private.identityProviders.mock.enabled', false) ||
                         get(Meteor, 'settings.development.mockIdentityProvider', false);

    context.log.info('Mock provider enabled', { isMockEnabled });

    // Initialize verification result
    const verificationResult = {
      verified: false,
      assuranceLevel: 'IAL1',
      confidence: 0,
      checks: [],
      isDevelopment: isMockEnabled,
      provider: isMockEnabled ? 'mock' : 'configured'
    };

    // If using mock provider, simulate verification based on test data
    if (isMockEnabled) {
      context.log.info('Using mock identity verification provider');

      // Mock verification always passes for development
      const mockSettings = get(Meteor, 'settings.private.identityProviders.mock', {});
      const autoApprove = get(mockSettings, 'autoApprove', true);

      if (autoApprove) {
        // Simulate different levels of verification
        if (level === 'basic') {
          verificationResult.checks.push({ type: 'demographics', passed: true });
          verificationResult.confidence = 0.3;
          verificationResult.assuranceLevel = 'IAL1';
        } else if (level === 'standard') {
          verificationResult.checks.push({ type: 'demographics', passed: true });
          verificationResult.checks.push({ type: 'government_id', passed: true });
          verificationResult.confidence = 0.7;
          verificationResult.assuranceLevel = 'IAL2';
        } else if (level === 'enhanced') {
          verificationResult.checks.push({ type: 'demographics', passed: true });
          verificationResult.checks.push({ type: 'government_id', passed: true });
          verificationResult.checks.push({ type: 'biometric', passed: true });
          verificationResult.confidence = 0.95;
          verificationResult.assuranceLevel = 'IAL3';
        }

        // Mock verification always succeeds in development
        verificationResult.verified = true;

        context.log.info('Mock verification completed', { verificationResult });
        return verificationResult;
      }
    }

    // Real verification logic
    // Basic verification (IAL1)
    if (level === 'basic' || level === 'standard' || level === 'enhanced') {
      // Check basic demographics
      const hasName = patient.name?.length > 0 && patient.name[0].family;
      const hasBirthDate = !!patient.birthDate;

      if (hasName && hasBirthDate) {
        verificationResult.checks.push({ type: 'demographics', passed: true });
        verificationResult.confidence += 0.3;
      } else {
        verificationResult.checks.push({ type: 'demographics', passed: false });
        if (!hasName) {
          context.log.warn('Patient missing name information');
        }
        if (!hasBirthDate) {
          context.log.warn('Patient missing birth date');
        }
      }
    }

    // Standard verification (IAL2)
    if (level === 'standard' || level === 'enhanced') {
      // Check identifiers
      const identifiers = patient.identifier || [];
      let verifiedIdFound = false;

      for (const id of identifiers) {
        if (id.system === 'http://hl7.org/fhir/sid/us-ssn') {
          const ssnValidation = IdentityValidation.validateSSN(id.value);
          if (ssnValidation.isValid) {
            verifiedIdFound = true;
            verificationResult.checks.push({ type: 'ssn', passed: true });
            verificationResult.confidence += 0.3;
          }
        } else if (id.system === 'http://hl7.org/fhir/sid/us-dl') {
          const dlValidation = IdentityValidation.validateDriversLicense(id.value, 'CA');
          if (dlValidation.isValid) {
            verifiedIdFound = true;
            verificationResult.checks.push({ type: 'drivers_license', passed: true });
            verificationResult.confidence += 0.3;
          }
        }
      }

      if (verifiedIdFound) {
        verificationResult.assuranceLevel = 'IAL2';
      }
    }

    // Enhanced verification (IAL3)
    if (level === 'enhanced') {
      // Check additional credentials
      for (const cred of additionalCredentials) {
        if (get(cred, 'system') === 'http://hl7.org/fhir/sid/passport' && typeof get(cred, 'value') === 'string') {
          const passportValidation = IdentityValidation.validatePassport(cred.value);
          if (passportValidation.isValid) {
            verificationResult.checks.push({ type: 'passport', passed: true });
            verificationResult.confidence += 0.2;
          }
        }
      }

      // Biometric verification
      if (biometricData) {
        verificationResult.checks.push({ type: 'biometric', passed: true });
        verificationResult.confidence += 0.2;
        verificationResult.assuranceLevel = 'IAL3';
      }
    }

    // Calculate final IAL based on confidence
    verificationResult.confidence = Math.min(verificationResult.confidence, 1.0);
    verificationResult.verified = verificationResult.confidence >= 0.5;

    // Determine assurance level
    const ial = IdentityValidation.calculateIAL(patient,
      verificationResult.checks.filter(c => c.passed).map(c => c.type)
    );
    verificationResult.assuranceLevel = ial;

    context.log.info('Identity verification result', { verificationResult });

    return verificationResult;
  } catch (error) {
    context.log.error('Error in patientMatching.verifyIdentity', { error: error?.message });
    throw new Meteor.Error(500, `Identity verification failed: ${error.message}`);
  }
});
