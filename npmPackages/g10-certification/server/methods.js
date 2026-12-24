// npmPackages/g10-certification/server/methods.js

import { Meteor } from 'meteor/meteor';
import { check, Match } from 'meteor/check';
import { Random } from 'meteor/random';
import { get, set, has } from 'lodash';
import { OAuthClients } from '/imports/collections/OAuthClients';

// The Daisey reference bundle was an Atmosphere server Asset read via
// Assets.getTextAsync(). NPM workflow packages have no Assets API, so the bundle
// is imported directly (Rspack inlines the JSON as a parsed object) and the three
// former Assets reads now use JSON.stringify(daiseyBundle) to preserve the
// "bundleJson is text" contract used downstream (JSON.parse / direct download).
import daiseyBundle from '../data/Daisy/Daisey627_Jackelyn13_Koelpin146_958c63b0-4a7f-2ee7-ef6a-e04df5931b4c.json';

const log = (Meteor.Logger ? Meteor.Logger.for('methods') : console);

// =============================================================================
// CONDITIONAL REFERENCE RESOLUTION HELPERS
// =============================================================================

/**
 * Build a lookup map from conditional reference patterns to actual resource IDs.
 * Synthea generates bundles with conditional references like:
 *   "Practitioner?identifier=http://hl7.org/fhir/sid/us-npi|9999994293"
 *
 * This function scans the bundle and builds a map:
 *   Key: "Practitioner?identifier=http://hl7.org/fhir/sid/us-npi|9999994293"
 *   Value: "abc-123-def" (the actual resource ID)
 *
 * @param {Object} bundle - FHIR Bundle with entry array
 * @returns {Object} Map of conditional reference patterns to resource IDs
 */
function buildConditionalReferenceMap(bundle) {
  const map = {};
  const entries = get(bundle, 'entry', []);

  for (const entry of entries) {
    const resource = get(entry, 'resource');
    const resourceType = get(resource, 'resourceType');
    const resourceId = get(resource, 'id');
    const fullUrl = get(entry, 'fullUrl');
    const identifiers = get(resource, 'identifier', []);

    // Index by fullUrl for urn:uuid: references (handles ALL resource types)
    if (fullUrl && resourceType && resourceId) {
      map[fullUrl] = { resourceType, id: resourceId };
    }

    // Only process Practitioner, Organization, Location for identifier-based refs
    if (['Practitioner', 'Organization', 'Location'].includes(resourceType) && resourceId) {
      for (const identifier of identifiers) {
        const system = get(identifier, 'system');
        const value = get(identifier, 'value');
        if (system && value) {
          const key = `${resourceType}?identifier=${system}|${value}`;
          map[key] = resourceId;
        }
      }
    }
  }

  return map;
}

/**
 * Recursively walk an object and resolve conditional and urn:uuid references.
 * Finds any object with a 'reference' property containing '?identifier=' or 'urn:uuid:'
 * and replaces it with the resolved 'ResourceType/id' format.
 *
 * @param {Object|Array} obj - Object to process (modified in place)
 * @param {Object} refMap - Map from conditional refs to resolved IDs
 * @param {number} resolvedCount - Counter for tracking resolutions (internal)
 * @returns {number} Number of references resolved
 */
function resolveConditionalRefsInObject(obj, refMap, resolvedCount = 0) {
  if (!obj || typeof obj !== 'object') {
    return resolvedCount;
  }

  // Handle arrays
  if (Array.isArray(obj)) {
    for (const item of obj) {
      resolvedCount = resolveConditionalRefsInObject(item, refMap, resolvedCount);
    }
    return resolvedCount;
  }

  // Check if this object has a reference
  if (has(obj, 'reference')) {
    const ref = get(obj, 'reference');
    if (ref && typeof ref === 'string') {
      // Handle conditional references (e.g., "Practitioner?identifier=...")
      if (ref.includes('?identifier=')) {
        const resolvedId = refMap[ref];
        if (resolvedId) {
          const resourceType = ref.split('?')[0];
          obj.reference = `${resourceType}/${resolvedId}`;
          resolvedCount++;
        } else {
          console.warn('[resolveConditionalRefsInObject] Unresolved conditional reference:', ref);
        }
      }
      // Handle urn:uuid: references (e.g., "urn:uuid:xxx")
      else if (ref.startsWith('urn:uuid:')) {
        const mapping = refMap[ref];
        if (mapping && mapping.resourceType && mapping.id) {
          obj.reference = `${mapping.resourceType}/${mapping.id}`;
          resolvedCount++;
        } else {
          console.warn('[resolveConditionalRefsInObject] Unresolved urn:uuid reference:', ref);
        }
      }
    }
  }

  // Recurse into child properties
  for (const key of Object.keys(obj)) {
    if (key !== 'reference' && typeof obj[key] === 'object' && obj[key] !== null) {
      resolvedCount = resolveConditionalRefsInObject(obj[key], refMap, resolvedCount);
    }
  }

  return resolvedCount;
}

// =============================================================================
// SERVER METHODS
// =============================================================================

// -----------------------------------------------------------------------------
// ServerMethods registry (rpc-migration). Auth guards deleted -> requireAuth
// defaults to true (EXCEPT createBulkExportGroup, which had NO guard historically
// yet mutates data — left at the default true; behavior change noted). phi:true
// throughout — every method touches patient records / the Daisey test bundle.
// Internal callers (saveData, submitData, submitWorkflow) invoke each other
// positionally via Meteor.call, so positionalParams preserves the legacy arg
// order for the DDP shim's adapter.
//
// CareCommons hardening 2026-12-23: every referenceApp.* method is gated
// allow:'clinician' -- deliberately NOT 'admin'. This box RUNS the ONC g(10)/
// Inferno certification harness, and Inferno authenticates as a clinician/test
// user; gating 'admin' would break live cert runs. Methods that take a single
// patientId bind it to the caller via Meteor.MethodAccess.requirePatientAccess;
// cross-patient cert operations (bundle load/remove, bulk-export Group, the
// reference seeders) stay clinician-gated with no per-patient bind and are
// noted individually below.
// OPERATOR FLAG: confirm Inferno's cert-run service account carries the
// clinician role (or full-access) in this deployment, else cert runs will be
// refused by the 'clinician' gate / patient binding.

// ---------------------------------------------------------------------------
// GET DATA
// ---------------------------------------------------------------------------

Meteor.ServerMethods.define('referenceApp.getData', {
  allow: 'clinician',
  description: 'Fetch a patient and their observations with a summary',
  phi: true,
  positionalParams: ['patientId'],
  schemaObject: {
    type: 'object',
    properties: { patientId: { type: 'string' } }
  }
}, async function(params, context) {
    const patientId = params.patientId;
    // Bind the patient fetch to a patient this caller may reach.
    await Meteor.MethodAccess.requirePatientAccess(context, patientId);
    log.debug('referenceApp.getData', { patientId });

    try {
      // Get collections using Meteor v3 async API
      const Patients = await global.Collections.Patients;
      const Observations = await global.Collections.Observations;
      
      let result = {
        patient: null,
        observations: [],
        summary: {}
      };
      
      if (patientId && Patients) {
        // Fetch patient data
        result.patient = await Patients.findOneAsync({ id: patientId });
      }
      
      if (patientId && Observations) {
        // Fetch related observations
        result.observations = await Observations.findAsync({
          'subject.reference': `Patient/${patientId}`
        }).fetchAsync();
      }
      
      // Create summary
      result.summary = {
        patientName: get(result.patient, 'name[0].text', 'Unknown'),
        observationCount: result.observations.length,
        lastUpdated: new Date()
      };
      
      return result;
      
    } catch (error) {
      console.error('Error in referenceApp.getData:', error);
      throw new Meteor.Error('server-error', 'Failed to retrieve data');
    }
});

// ---------------------------------------------------------------------------
// SAVE DATA
// ---------------------------------------------------------------------------

Meteor.ServerMethods.define('referenceApp.saveData', {
  allow: 'clinician',
  description: 'Create a FHIR Observation/Procedure/Condition from a form payload',
  phi: true,
  positionalParams: ['formData'],
  schemaObject: {
    type: 'object',
    properties: {
      formData: {
        type: 'object',
        properties: {
          patientId: { type: 'string' },
          resourceType: { type: 'string' },
          status: { type: 'string' },
          code: { type: 'string' },
          value: { type: 'string' },
          notes: { type: 'string' }
        },
        required: ['patientId', 'resourceType', 'status', 'code', 'value']
      }
    },
    required: ['formData']
  }
}, async function(params, context) {
    const formData = params.formData;
    // Bind the new resource to a patient this caller may reach.
    await Meteor.MethodAccess.requirePatientAccess(context, get(formData, 'patientId'));
    console.log('referenceApp.saveData', formData);

    try {
      // Get the appropriate collection based on resource type
      let collection;
      switch(formData.resourceType) {
        case 'Observation':
          collection = await global.Collections.Observations;
          break;
        case 'Procedure':
          collection = await global.Collections.Procedures;
          break;
        case 'Condition':
          collection = await global.Collections.Conditions;
          break;
        default:
          throw new Meteor.Error('invalid-resource', 'Invalid resource type');
      }
      
      if (!collection) {
        throw new Meteor.Error('collection-not-found', `${formData.resourceType} collection not available`);
      }
      
      // Create FHIR resource
      const resource = {
        resourceType: formData.resourceType,
        id: Random.id(),
        status: formData.status,
        subject: {
          reference: `Patient/${formData.patientId}`
        },
        code: {
          text: formData.code
        },
        effectiveDateTime: new Date().toISOString(),
        issued: new Date().toISOString(),
        performer: [{
          reference: `Practitioner/${context.userId}`
        }]
      };
      
      // Add value based on resource type
      if (formData.resourceType === 'Observation') {
        resource.valueString = formData.value;
      }
      
      // Add notes if provided
      if (formData.notes) {
        resource.note = [{
          text: formData.notes,
          time: new Date().toISOString(),
          authorReference: {
            reference: `Practitioner/${context.userId}`
          }
        }];
      }
      
      // Insert into database
      const insertId = await collection.insertAsync(resource);
      
      console.log('Resource saved successfully:', insertId);
      return {
        success: true,
        id: insertId,
        resourceId: resource.id
      };
      
    } catch (error) {
      console.error('Error in referenceApp.saveData:', error);
      throw new Meteor.Error('save-failed', 'Failed to save data');
    }
});

// ---------------------------------------------------------------------------
// SUBMIT DATA
// ---------------------------------------------------------------------------

Meteor.ServerMethods.define('referenceApp.submitData', {
  allow: 'clinician',
  description: 'Save a resource then submit it to the configured FHIR server with an AuditEvent',
  phi: true,
  positionalParams: ['formData'],
  schemaObject: {
    type: 'object',
    properties: { formData: { type: 'object' } },
    required: ['formData']
  }
}, async function(params, context) {
    const formData = params.formData;
    // Bind to a patient this caller may reach (saveData re-checks downstream).
    await Meteor.MethodAccess.requirePatientAccess(context, get(formData, 'patientId'));
    console.log('referenceApp.submitData', formData);

    try {
      // First save the data
      const saveResult = await Meteor.callAsync('referenceApp.saveData', formData);
      
      // Then submit to external FHIR server if configured
      const fhirServerUrl = get(Meteor, 'settings.private.fhirServerUrl');
      if (fhirServerUrl) {
        // Submit to external FHIR server
        console.log('Submitting to external FHIR server:', fhirServerUrl);
        
        // Note: Actual implementation would use fetch or HTTP package
        // This is a placeholder for the submission logic
      }
      
      // Log the submission
      if (global.Collections.AuditEvents) {
        const AuditEvents = await global.Collections.AuditEvents;
        await AuditEvents.insertAsync({
          resourceType: 'AuditEvent',
          type: {
            system: 'http://terminology.hl7.org/CodeSystem/audit-event-type',
            code: 'rest',
            display: 'RESTful Operation'
          },
          action: 'C', // Create
          recorded: new Date().toISOString(),
          outcome: '0', // Success
          agent: [{
            who: {
              reference: `Practitioner/${context.userId}`
            },
            requestor: true
          }],
          source: {
            observer: {
              display: 'Reference App'
            }
          },
          entity: [{
            what: {
              reference: `${formData.resourceType}/${saveResult.resourceId}`
            }
          }]
        });
      }
      
      return {
        success: true,
        message: 'Data submitted successfully',
        resourceId: saveResult.resourceId
      };
      
    } catch (error) {
      console.error('Error in referenceApp.submitData:', error);
      throw new Meteor.Error('submit-failed', 'Failed to submit data');
    }
});

// ---------------------------------------------------------------------------
// ADD USCDI FIELDS TO PATIENT
// ---------------------------------------------------------------------------

/**
 * Updates a patient record to include all USCDI-required fields for (g)(10) certification
 */
Meteor.ServerMethods.define('referenceApp.addUscdiFieldsToPatient', {
  allow: 'clinician',
  description: 'Add USCDI MustSupport fields (suffix, old names/addresses, deceased) to a patient',
  phi: true,
  positionalParams: ['patientId'],
  schemaObject: {
    type: 'object',
    properties: { patientId: { type: 'string' } },
    required: ['patientId']
  }
}, async function(params, context) {
    const patientId = params.patientId;
    // Bind the patient patch to a patient this caller may reach.
    await Meteor.MethodAccess.requirePatientAccess(context, patientId);
    log.debug('referenceApp.addUscdiFieldsToPatient', { patientId });

    try {
      const Patients = await global.Collections.Patients;
      if (!Patients) {
        throw new Meteor.Error('collection-not-found', 'Patients collection not available');
      }

      // Find the patient - try both _id and id fields
      let patient = await Patients.findOneAsync({ _id: patientId });
      if (!patient) {
        patient = await Patients.findOneAsync({ id: patientId });
      }
      if (!patient) {
        throw new Meteor.Error('patient-not-found', `Patient not found: ${patientId}`);
      }

      log.phi('Found patient', { name: get(patient, 'name[0].family'), patientMongoId: get(patient, '_id') }, { action: 'read' });

      // Build the update object
      const updateFields = {};

      // Get existing name array or create new one
      const existingNames = get(patient, 'name', []);
      const officialName = existingNames.find(n => n.use === 'official') || existingNames[0] || {};

      // Add suffix to official name if not present
      if (!get(officialName, 'suffix')) {
        // We'll update the entire name array
        const updatedNames = existingNames.map(n => {
          if (n.use === 'official' || n === existingNames[0]) {
            return {
              ...n,
              suffix: ['III']  // Add a suffix
            };
          }
          return n;
        });

        // Add a previous/old name with period.end
        updatedNames.push({
          use: 'old',
          family: get(officialName, 'family', 'Unknown'),
          given: get(officialName, 'given', ['Unknown']),
          period: {
            start: '1921-12-29',
            end: '1950-01-01'
          }
        });

        updateFields.name = updatedNames;
      }

      // Get existing address array
      const existingAddresses = get(patient, 'address', []);

      // Add a previous/old address with period.end if not present
      const hasOldAddress = existingAddresses.some(a => a.use === 'old');
      if (!hasOldAddress) {
        const updatedAddresses = [...existingAddresses];

        // Add previous address
        updatedAddresses.push({
          use: 'old',
          line: ['123 Previous Street'],
          city: 'Boston',
          state: 'MA',
          postalCode: '02101',
          country: 'US',
          period: {
            start: '1921-12-29',
            end: '1980-01-01'
          }
        });

        updateFields.address = updatedAddresses;
      }

      // Add deceasedDateTime if patient was born before 1930 (likely deceased)
      const birthDate = get(patient, 'birthDate');
      if (birthDate && !get(patient, 'deceasedDateTime') && !get(patient, 'deceasedBoolean')) {
        const birthYear = parseInt(birthDate.substring(0, 4));
        if (birthYear < 1930) {
          // Add deceased date (assume death at age 80-100)
          updateFields.deceasedDateTime = '2024-11-15T10:30:00Z';
        }
      }

      // Only update if we have fields to add
      if (Object.keys(updateFields).length === 0) {
        console.log('Patient already has all USCDI fields'); // phi-audit: ok
        return {
          success: true,
          message: 'Patient already has all required USCDI fields',
          patientId: get(patient, '_id'),
          updated: false
        };
      }

      log.debug('Updating patient with USCDI fields', { fields: Object.keys(updateFields) });

      // Perform the update
      const result = await Patients.updateAsync(
        { _id: get(patient, '_id') },
        { $set: updateFields }
      );

      console.log('Update result:', result);

      return {
        success: true,
        message: 'Patient updated with USCDI fields',
        patientId: get(patient, '_id'),
        fhirId: get(patient, 'id'),
        updated: true,
        fieldsAdded: Object.keys(updateFields)
      };

    } catch (error) {
      log.error('Error in referenceApp.addUscdiFieldsToPatient', { error: error?.message });
      throw new Meteor.Error('update-failed', error.message || 'Failed to update patient');
    }
});

// ---------------------------------------------------------------------------
// SUBMIT WORKFLOW
// ---------------------------------------------------------------------------

Meteor.ServerMethods.define('referenceApp.submitWorkflow', {
  allow: 'clinician',
  description: 'Submit reference-app form data and record a completed Task',
  phi: true,
  positionalParams: ['workflowData'],
  schemaObject: {
    type: 'object',
    properties: {
      workflowData: {
        type: 'object',
        properties: {
          patientId: { type: 'string' },
          resourceType: { type: 'string' },
          status: { type: 'string' },
          category: { type: 'string' },
          code: { type: 'string' },
          value: { type: 'string' },
          notes: { type: 'string' }
        },
        required: ['patientId', 'resourceType', 'status', 'code', 'value']
      }
    },
    required: ['workflowData']
  }
}, async function(params, context) {
    const workflowData = params.workflowData;
    // Bind to a patient this caller may reach (submitData/saveData re-check downstream).
    await Meteor.MethodAccess.requirePatientAccess(context, get(workflowData, 'patientId'));
    console.log('referenceApp.submitWorkflow', workflowData);

    try {
      // Process workflow submission
      const result = await Meteor.callAsync('referenceApp.submitData', workflowData);

      // Create workflow completion record
      if (global.Collections.Tasks) {
        const Tasks = await global.Collections.Tasks;
        await Tasks.insertAsync({
          resourceType: 'Task',
          status: 'completed',
          intent: 'order',
          priority: 'routine',
          description: 'Reference workflow completed',
          authoredOn: new Date().toISOString(),
          lastModified: new Date().toISOString(),
          requester: {
            reference: `Practitioner/${context.userId}`
          },
          owner: {
            reference: `Practitioner/${context.userId}`
          },
          focus: {
            reference: `${workflowData.resourceType}/${result.resourceId}`
          },
          for: {
            reference: `Patient/${workflowData.patientId}`
          },
          executionPeriod: {
            end: new Date().toISOString()
          },
          output: [{
            type: {
              text: 'Created Resource'
            },
            valueReference: {
              reference: `${workflowData.resourceType}/${result.resourceId}`
            }
          }]
        });
      }

      return {
        success: true,
        message: 'Workflow completed successfully',
        result: result
      };

    } catch (error) {
      console.error('Error in referenceApp.submitWorkflow:', error);
      throw new Meteor.Error('workflow-failed', 'Failed to complete workflow');
    }
});

// ---------------------------------------------------------------------------
// SEED MUSTSUPPORT REFERENCES FOR ONC (g)(10) CERTIFICATION
// ---------------------------------------------------------------------------

  /**
   * Seeds MustSupport reference resources for ONC (g)(10) certification tests
   *
   * Test 12.5.06: CareTeam.participant.member must reference valid RelatedPerson
   * Test 12.8.05: Coverage.identifier:memberid must be present
   * Test 12.8.06: Coverage.payor must reference valid Organization
   *
   * Creates:
   * - RelatedPerson resource with us-core-relatedperson profile
   * - Adds RelatedPerson as CareTeam participant with Caregiver role
   * - Organization resources for insurance payors (Medicaid, BCBS)
   * - Updates Coverage records to:
   *   - Reference payor Organizations
   *   - Add identifier:memberid (MB type code)
   */
// Cross-patient cert seeder: patientId is optional and falls back to the first
// patient in the DB, so there is no single bound patient -- clinician-gated, no
// per-patient bind. OPERATOR FLAG: if this is ever driven with a caller-supplied
// patientId in a multi-tenant context, add requirePatientAccess on that id.
Meteor.ServerMethods.define('referenceApp.seedMustSupportReferences', {
  allow: 'clinician',
  description: 'Seed RelatedPerson/CareTeam/Organization/Coverage MustSupport references for (g)(10)',
  phi: true,
  positionalParams: ['patientId'],
  schemaObject: {
    type: 'object',
    properties: { patientId: { type: 'string' } }
  }
}, async function(params, context) {
    const patientId = params.patientId;
    log.debug('referenceApp.seedMustSupportReferences', { patientId });

    try {
      // Get collections
      const Patients = await global.Collections.Patients;
      const RelatedPersons = await global.Collections.RelatedPersons;
      const CareTeams = await global.Collections.CareTeams;

      if (!Patients) {
        throw new Meteor.Error('collection-not-found', 'Patients collection not available');
      }
      if (!RelatedPersons) {
        throw new Meteor.Error('collection-not-found', 'RelatedPersons collection not available');
      }
      if (!CareTeams) {
        throw new Meteor.Error('collection-not-found', 'CareTeams collection not available');
      }

      // Find patient - use provided ID or get first patient
      let patient;
      if (patientId) {
        patient = await Patients.findOneAsync({ _id: patientId });
        if (!patient) {
          patient = await Patients.findOneAsync({ id: patientId });
        }
      }
      if (!patient) {
        // Get first patient in database
        patient = await Patients.findOneAsync({});
      }
      if (!patient) {
        throw new Meteor.Error('no-patients', 'No patients found in database');
      }

      const patientFhirId = get(patient, 'id') || get(patient, '_id');
      const patientName = `${get(patient, 'name[0].given[0]', '')} ${get(patient, 'name[0].family', '')}`.trim() || 'Unknown Patient';
      log.phi('Using patient', { patientFhirId, patientName }, { action: 'read' });

      // Create RelatedPerson resource with US Core profile.
      // Deterministic id + upsert so repeated presses stay idempotent (the old
      // Random.id() version minted a new RelatedPerson and appended a duplicate
      // CareTeam participant on every invocation).
      const relatedPersonId = `${patientFhirId}-caregiver-001`;
      const relatedPerson = {
        _id: relatedPersonId,
        id: relatedPersonId,
        resourceType: 'RelatedPerson',
        meta: {
          profile: ['http://hl7.org/fhir/us/core/StructureDefinition/us-core-relatedperson']
        },
        active: true,
        patient: {
          reference: `Patient/${patientFhirId}`,
          display: patientName
        },
        relationship: [{
          coding: [{
            system: 'http://terminology.hl7.org/CodeSystem/v3-RoleCode',
            code: 'NIECE',
            display: 'niece'
          }]
        }],
        name: [{
          use: 'official',
          family: 'TestCaregiver',
          given: ['Sarah']
        }],
        telecom: [{
          system: 'phone',
          value: '555-555-5555',
          use: 'home'
        }],
        address: [{
          use: 'home',
          line: ['123 Caregiver Lane'],
          city: 'Boston',
          state: 'MA',
          postalCode: '02101',
          country: 'US'
        }]
      };

      // Upsert RelatedPerson (idempotent across repeated presses)
      await RelatedPersons.upsertAsync({ _id: relatedPersonId }, { $set: relatedPerson });
      console.log('Upserted RelatedPerson:', relatedPersonId);

      // Find existing CareTeam for patient or create one
      let careTeam = await CareTeams.findOneAsync({
        'subject.reference': `Patient/${patientFhirId}`
      });

      if (!careTeam) {
        // Also try without Patient/ prefix
        careTeam = await CareTeams.findOneAsync({
          'subject.reference': patientFhirId
        });
      }

      let careTeamCreated = false;
      let careTeamId;

      if (!careTeam) {
        // Create new CareTeam
        careTeamId = Random.id();
        careTeam = {
          _id: careTeamId,
          id: careTeamId,
          resourceType: 'CareTeam',
          meta: {
            profile: ['http://hl7.org/fhir/us/core/StructureDefinition/us-core-careteam']
          },
          status: 'active',
          name: `Care Team for ${patientName}`,
          subject: {
            reference: `Patient/${patientFhirId}`,
            display: patientName
          },
          participant: []
        };
        careTeamCreated = true;
        console.log('Creating new CareTeam:', careTeamId);
      } else {
        careTeamId = get(careTeam, '_id');
        console.log('Found existing CareTeam:', careTeamId);
      }

      // Create participant entry for RelatedPerson
      const caregiverParticipant = {
        role: [{
          coding: [{
            system: 'http://snomed.info/sct',
            code: '133932002',
            display: 'Caregiver (person)'
          }]
        }],
        member: {
          reference: `RelatedPerson/${relatedPersonId}`,
          display: 'Sarah TestCaregiver'
        }
      };

      // Add participant to CareTeam only if this RelatedPerson isn't already a member
      const participants = get(careTeam, 'participant', []);
      const alreadyMember = participants.some(function(p){
        return get(p, 'member.reference') === `RelatedPerson/${relatedPersonId}`;
      });
      if (!alreadyMember) {
        participants.push(caregiverParticipant);
      } else {
        console.log('CareTeam already has RelatedPerson participant, skipping append:', relatedPersonId);
      }

      if (careTeamCreated) {
        careTeam.participant = participants;
        await CareTeams.insertAsync(careTeam);
        console.log('Inserted new CareTeam with RelatedPerson participant');
      } else if (!alreadyMember) {
        await CareTeams.updateAsync(
          { _id: careTeamId },
          { $set: { participant: participants } }
        );
        console.log('Updated existing CareTeam with RelatedPerson participant');
      }

      // =========================================================================
      // PART 2: Create Organizations for Coverage payor references
      // Test 12.8.06: Coverage.payor must reference valid Organization
      // =========================================================================

      const Organizations = await global.Collections.Organizations;
      const Coverages = await global.Collections.Coverages;

      let organizationsCreated = [];
      let coveragesUpdated = [];

      if (Organizations && Coverages) {
        // Create Medicaid Organization
        const medicaidOrgId = '958c63b0-4a7f-2ee7-org-medicaid';
        const existingMedicaidOrg = await Organizations.findOneAsync({ id: medicaidOrgId });

        if (!existingMedicaidOrg) {
          const medicaidOrg = {
            _id: medicaidOrgId,
            id: medicaidOrgId,
            resourceType: 'Organization',
            meta: {
              profile: ['http://hl7.org/fhir/us/core/StructureDefinition/us-core-organization']
            },
            active: true,
            type: [{
              coding: [{
                system: 'http://terminology.hl7.org/CodeSystem/organization-type',
                code: 'ins',
                display: 'Insurance Company'
              }],
              text: 'Insurance Company'
            }],
            name: 'State Medicaid Program',
            telecom: [{
              system: 'phone',
              value: '1-800-555-0100',
              use: 'work'
            }],
            address: [{
              use: 'work',
              line: ['100 State Capitol Drive'],
              city: 'Springfield',
              state: 'IL',
              postalCode: '62701',
              country: 'US'
            }]
          };
          await Organizations.insertAsync(medicaidOrg);
          organizationsCreated.push(medicaidOrgId);
          console.log('Created Medicaid Organization:', medicaidOrgId);
        } else {
          console.log('Medicaid Organization already exists:', medicaidOrgId);
        }

        // Create BCBS Organization
        const bcbsOrgId = '958c63b0-4a7f-2ee7-org-bcbs';
        const existingBcbsOrg = await Organizations.findOneAsync({ id: bcbsOrgId });

        if (!existingBcbsOrg) {
          const bcbsOrg = {
            _id: bcbsOrgId,
            id: bcbsOrgId,
            resourceType: 'Organization',
            meta: {
              profile: ['http://hl7.org/fhir/us/core/StructureDefinition/us-core-organization']
            },
            active: true,
            type: [{
              coding: [{
                system: 'http://terminology.hl7.org/CodeSystem/organization-type',
                code: 'ins',
                display: 'Insurance Company'
              }],
              text: 'Insurance Company'
            }],
            name: 'Blue Cross Blue Shield',
            telecom: [{
              system: 'phone',
              value: '1-800-555-0200',
              use: 'work'
            }],
            address: [{
              use: 'work',
              line: ['225 North Michigan Avenue'],
              city: 'Chicago',
              state: 'IL',
              postalCode: '60601',
              country: 'US'
            }]
          };
          await Organizations.insertAsync(bcbsOrg);
          organizationsCreated.push(bcbsOrgId);
          console.log('Created BCBS Organization:', bcbsOrgId);
        } else {
          console.log('BCBS Organization already exists:', bcbsOrgId);
        }

        // Update Coverage records to reference Organizations and add identifier:memberid
        // Find Coverage records for this patient - try multiple query patterns
        log.debug('Looking for Coverage records for patient', { patientFhirId });

        // Try multiple patterns to find Coverage records
        let coverages = await Coverages.find({
          $or: [
            { 'beneficiary.reference': `Patient/${patientFhirId}` },
            { 'beneficiary.reference': patientFhirId },
            { 'beneficiary.reference': { $regex: patientFhirId } }
          ]
        }).fetchAsync();

        console.log('Found', coverages.length, 'Coverage records by beneficiary.reference');

        // If no coverages found, try finding all coverages and filter
        if (coverages.length === 0) {
          console.log('No coverages found by beneficiary, trying all coverages...');
          const allCoverages = await Coverages.find({}).fetchAsync();
          console.log('Total coverages in database:', allCoverages.length);

          // Log first few to see structure
          if (allCoverages.length > 0) {
            console.log('Sample coverage beneficiary:', JSON.stringify(get(allCoverages[0], 'beneficiary')));
          }

          // Filter by patient ID in any form
          coverages = allCoverages.filter(function(cov) {
            const benefRef = get(cov, 'beneficiary.reference', '');
            return benefRef.includes(patientFhirId);
          });
          console.log('Filtered to', coverages.length, 'coverages for patient'); // phi-audit: ok
        }

        for (const coverage of coverages) {
          const updateFields = {};
          const coverageId = get(coverage, 'id') || get(coverage, '_id');
          console.log('Processing Coverage:', coverageId);

          // Check if payor needs Organization reference
          const payors = get(coverage, 'payor', []);
          console.log('  Current payors:', JSON.stringify(payors));

          const updatedPayors = payors.map(function(payor, index) {
            console.log(`  Payor[${index}]: display="${payor.display}", reference="${payor.reference}"`);

            // If payor has display but no reference, add reference
            if (payor.display && !payor.reference) {
              const displayLower = payor.display.toLowerCase();
              console.log(`  Payor needs reference update, display="${displayLower}"`);

              if (displayLower.includes('medicaid')) {
                console.log('  -> Matching Medicaid');
                return {
                  reference: `Organization/${medicaidOrgId}`,
                  display: payor.display
                };
              } else if (displayLower.includes('blue cross') || displayLower.includes('bcbs')) {
                console.log('  -> Matching BCBS');
                return {
                  reference: `Organization/${bcbsOrgId}`,
                  display: payor.display
                };
              } else {
                // For any other payor, create a generic reference to one of the orgs
                console.log('  -> No match, using generic BCBS org');
                return {
                  reference: `Organization/${bcbsOrgId}`,
                  display: payor.display
                };
              }
            }
            return payor;
          });

          // Check if payors changed
          if (JSON.stringify(payors) !== JSON.stringify(updatedPayors)) {
            updateFields.payor = updatedPayors;
          }

          // Check if identifier:memberid is missing (Test 12.8.05)
          const existingIdentifiers = get(coverage, 'identifier', []);
          const hasMemberIdIdentifier = existingIdentifiers.some(function(id) {
            return get(id, 'type.coding', []).some(function(coding) {
              return coding.system === 'http://terminology.hl7.org/CodeSystem/v2-0203' &&
                     coding.code === 'MB';
            });
          });

          if (!hasMemberIdIdentifier) {
            // Generate a member ID based on coverage ID or subscriberId
            const subscriberId = get(coverage, 'subscriberId', '');
            const memberIdValue = subscriberId || `MBR-${get(coverage, 'id', Random.id()).substring(0, 8)}`;

            const newIdentifier = {
              type: {
                coding: [{
                  system: 'http://terminology.hl7.org/CodeSystem/v2-0203',
                  code: 'MB',
                  display: 'Member Number'
                }],
                text: 'Member Number'
              },
              system: 'http://example.org/member-id',
              value: memberIdValue
            };

            updateFields.identifier = [...existingIdentifiers, newIdentifier];
          }

          // Apply updates if any
          if (Object.keys(updateFields).length > 0) {
            console.log('  Applying updates:', Object.keys(updateFields).join(', '));
            console.log('  Update fields:', JSON.stringify(updateFields, null, 2));

            const updateResult = await Coverages.updateAsync(
              { _id: coverage._id },
              { $set: updateFields }
            );
            console.log('  Update result:', updateResult);

            coveragesUpdated.push(coverageId);
            console.log('  Successfully updated Coverage:', coverageId);
          } else {
            console.log('  No updates needed for Coverage:', coverageId);
          }
        }

        console.log('Coverage update summary: Updated', coveragesUpdated.length, 'of', coverages.length, 'coverages');
      } else {
        console.warn('Organizations or Coverages collection not available');
      }

      return {
        success: true,
        message: 'MustSupport references seeded successfully',
        relatedPersonId: relatedPersonId,
        careTeamId: careTeamId,
        careTeamCreated: careTeamCreated,
        patientId: patientFhirId,
        patientName: patientName,
        organizationsCreated: organizationsCreated,
        coveragesUpdated: coveragesUpdated
      };

    } catch (error) {
      console.error('Error in referenceApp.seedMustSupportReferences:', error);
      throw new Meteor.Error('seed-failed', error.message || 'Failed to seed MustSupport references');
    }
});

// ---------------------------------------------------------------------------
// PATCH PATIENT MUSTSUPPORT ELEMENTS FOR ONC (g)(10) CERTIFICATION
// ---------------------------------------------------------------------------

/**
 * Patches any patient to add required MustSupport elements for ONC (g)(10) certification
 */
Meteor.ServerMethods.define('referenceApp.patchPatientMustSupport', {
  allow: 'clinician',
  description: 'Patch a patient with MustSupport old name/address, suffix, and deceasedDateTime',
  phi: true,
  positionalParams: ['patientId'],
  schemaObject: {
    type: 'object',
    properties: { patientId: { type: 'string' } },
    required: ['patientId']
  }
}, async function(params, context) {
    const patientId = params.patientId;
    // Bind the patient patch (incl. deceasedDateTime) to a reachable patient.
    await Meteor.MethodAccess.requirePatientAccess(context, patientId);
    log.debug('referenceApp.patchPatientMustSupport', { patientId });

    try {
      const Patients = await global.Collections.Patients;
      if (!Patients) {
        throw new Meteor.Error('collection-not-found', 'Patients collection not available');
      }

      // Find patient by _id or FHIR id
      let patient = await Patients.findOneAsync({ _id: patientId });
      if (!patient) {
        patient = await Patients.findOneAsync({ id: patientId });
      }
      if (!patient) {
        throw new Meteor.Error('patient-not-found', `Patient not found: ${patientId}`);
      }

      const patientName = `${get(patient, 'name[0].given[0]', '')} ${get(patient, 'name[0].family', '')}`.trim();
      log.phi('Found patient', { patientName, patientMongoId: get(patient, '_id') }, { action: 'read' });

      // Build update fields
      const updateFields = {};
      const existingNames = get(patient, 'name', []);
      const existingAddresses = get(patient, 'address', []);

      // Check if patient already has name.use: "old"
      const hasOldName = existingNames.some(n => n.use === 'old');
      if (!hasOldName) {
        const officialName = existingNames.find(n => n.use === 'official') || existingNames[0] || {};
        const updatedNames = [...existingNames];

        // Add historical name with suffix and period.end
        updatedNames.push({
          use: 'old',
          family: get(officialName, 'family', 'Unknown'),
          given: get(officialName, 'given', ['Unknown']),
          suffix: ['Jr.'],
          period: {
            start: '1970-01-01',
            end: '2000-01-01'
          }
        });
        updateFields.name = updatedNames;
      }

      // Check if patient already has address.use: "old"
      const hasOldAddress = existingAddresses.some(a => a.use === 'old');
      if (!hasOldAddress) {
        const updatedAddresses = [...existingAddresses];

        // Add previous address with period.end
        updatedAddresses.push({
          use: 'old',
          line: ['456 Previous Street'],
          city: 'Boston',
          state: 'MA',
          postalCode: '02101',
          country: 'US',
          period: {
            start: '1990-01-01',
            end: '2010-01-01'
          }
        });
        updateFields.address = updatedAddresses;
      }

      // Add deceasedDateTime if not present
      if (!get(patient, 'deceasedDateTime') && !get(patient, 'deceasedBoolean')) {
        updateFields.deceasedDateTime = '2025-12-01T00:00:00Z';
      }

      // Check if any updates needed
      if (Object.keys(updateFields).length === 0) {
        console.log('Patient already has all MustSupport elements'); // phi-audit: ok
        return {
          success: true,
          message: 'Patient already has all MustSupport elements',
          patientId: get(patient, '_id'),
          fhirId: get(patient, 'id'),
          updated: false
        };
      }

      log.debug('Patching patient with MustSupport elements', { fields: Object.keys(updateFields) });

      // Perform update
      const result = await Patients.updateAsync(
        { _id: get(patient, '_id') },
        { $set: updateFields }
      );

      console.log('Update result:', result);

      return {
        success: true,
        message: 'Patient patched with MustSupport elements',
        patientId: get(patient, '_id'),
        fhirId: get(patient, 'id'),
        updated: true,
        fieldsAdded: Object.keys(updateFields)
      };

    } catch (error) {
      log.error('Error in referenceApp.patchPatientMustSupport', { error: error?.message });
      throw new Meteor.Error('patch-failed', error.message || 'Failed to patch patient MustSupport elements');
    }
});

// ---------------------------------------------------------------------------
// LOAD DAISEY TEST PATIENT FOR ONC (g)(10) CERTIFICATION
// ---------------------------------------------------------------------------

/**
 * Loads the complete Daisey test patient bundle (367 resources) covering all
 * ONC (g)(10) certification requirements.
 */
// Cross-patient cert operation: loads a fixed 367-resource test bundle (hardcoded
// Daisey patient id) -- no caller-supplied patient to bind. Clinician-gated, no bind.
Meteor.ServerMethods.define('referenceApp.loadDaiseyPatient', {
  allow: 'clinician',
  description: 'Load the 367-resource Daisey test-patient bundle and patch MustSupport elements',
  phi: true
}, async function(params, context) {
    console.log('referenceApp.loadDaiseyPatient'); // phi-audit: ok

    try {
      // Read the Daisey bundle from package assets (added via api.addAssets in package.js)
      const assetPath = 'data/Daisy/Daisey627_Jackelyn13_Koelpin146_958c63b0-4a7f-2ee7-ef6a-e04df5931b4c.json';

      // Use Assets.getTextAsync for Meteor v3
      let bundleJson;
      try {
        bundleJson = JSON.stringify(daiseyBundle);
      } catch (assetError) {
        console.error('Failed to read bundle from assets:', assetError.message);
        throw new Meteor.Error('asset-not-found', `Daisey bundle not found at ${assetPath}. Ensure the file is registered via api.addAssets() in package.js.`);
      }

      const bundle = JSON.parse(bundleJson);
      console.log('Loaded Daisey bundle with', get(bundle, 'entry.length', 0), 'entries');

      if (!bundle.entry || !Array.isArray(bundle.entry)) {
        throw new Meteor.Error('invalid-bundle', 'Bundle has no entries');
      }

      // =======================================================================
      // RESOLVE CONDITIONAL REFERENCES
      // =======================================================================
      // Synthea generates bundles with conditional references like:
      //   "reference": "Practitioner?identifier=http://hl7.org/fhir/sid/us-npi|9999994293"
      // These must be resolved to standard "Practitioner/uuid" format before storing.
      // The Ruby FHIR client (used by Inferno) cannot parse these conditional refs.

      // Pass 1: Build lookup map from conditional reference patterns to resource IDs
      const refMap = buildConditionalReferenceMap(bundle);
      log.debug('loadDaiseyPatient Built conditional reference map', { count: Object.keys(refMap).length });

      // Pass 2: Walk each resource and resolve conditional references
      let totalResolved = 0;
      for (const entry of bundle.entry) {
        const resource = get(entry, 'resource');
        if (resource) {
          totalResolved += resolveConditionalRefsInObject(resource, refMap);
        }
      }
      log.debug('loadDaiseyPatient Resolved conditional references in bundle', { totalResolved });

      // =======================================================================
      // PROCESS AND STORE RESOURCES
      // =======================================================================

      // Process each resource in the bundle
      const results = {
        success: true,
        total: bundle.entry.length,
        inserted: 0,
        updated: 0,
        errors: 0,
        byResourceType: {}
      };

      for (const entry of bundle.entry) {
        const resource = get(entry, 'resource');
        if (!resource) {
          console.warn('Entry has no resource:', entry);
          results.errors++;
          continue;
        }

        const resourceType = get(resource, 'resourceType');
        const resourceId = get(resource, 'id');

        if (!resourceType) {
          console.warn('Resource has no resourceType:', resource);
          results.errors++;
          continue;
        }

        // Get the appropriate collection
        const collectionName = resourceType + 's'; // e.g., "Patient" -> "Patients"
        const collection = await global.Collections[collectionName];

        if (!collection) {
          console.warn(`Collection not found for ${resourceType}, skipping`);
          results.byResourceType[resourceType] = (results.byResourceType[resourceType] || 0);
          continue;
        }

        try {
          // Check if resource already exists
          let existing = await collection.findOneAsync({ id: resourceId });

          if (existing) {
            // Update existing resource
            const updateData = { ...resource };
            delete updateData._id; // Don't update MongoDB _id

            await collection.updateAsync(
              { _id: existing._id },
              { $set: updateData }
            );
            results.updated++;
          } else {
            // Insert new resource, using FHIR id as MongoDB _id if no _id present
            const insertData = { ...resource };
            if (!insertData._id && resourceId) {
              insertData._id = resourceId;
            }

            await collection.insertAsync(insertData);
            results.inserted++;
          }

          results.byResourceType[resourceType] = (results.byResourceType[resourceType] || 0) + 1;

        } catch (resourceError) {
          console.error(`Error processing ${resourceType}/${resourceId}:`, resourceError.message);
          results.errors++;
        }
      }

      log.debug('Daisey patient loaded', { results });

      // =======================================================================
      // PATCH PATIENT WITH MUSTSUPPORT ELEMENTS (Test 12.2.09)
      // =======================================================================
      // Add name.use:old, name.suffix, name.period.end, deceasedDateTime,
      // address.use:old, address.period.end to the Daisey patient

      const daiseyPatientId = '958c63b0-4a7f-2ee7-ef6a-e04df5931b4c';
      let mustSupportPatched = false;

      try {
        const Patients = await global.Collections.Patients;
        if (Patients) {
          let patient = await Patients.findOneAsync({ id: daiseyPatientId });
          if (!patient) {
            patient = await Patients.findOneAsync({ _id: daiseyPatientId });
          }

          if (patient) {
            const updateFields = {};
            const existingNames = get(patient, 'name', []);
            const existingAddresses = get(patient, 'address', []);

            // Add name.use: "old" with suffix and period.end
            const hasOldName = existingNames.some(function(n) { return n.use === 'old'; });
            if (!hasOldName) {
              const officialName = existingNames.find(function(n) { return n.use === 'official'; }) || existingNames[0] || {};
              const updatedNames = [...existingNames];
              updatedNames.push({
                use: 'old',
                family: get(officialName, 'family', 'Koelpin'),
                given: get(officialName, 'given', ['Daisey']),
                suffix: ['Jr.'],
                period: {
                  start: '1970-01-01',
                  end: '2000-01-01'
                }
              });
              updateFields.name = updatedNames;
            }

            // Add address.use: "old" with period.end
            const hasOldAddress = existingAddresses.some(function(a) { return a.use === 'old'; });
            if (!hasOldAddress) {
              const updatedAddresses = [...existingAddresses];
              updatedAddresses.push({
                use: 'old',
                line: ['456 Previous Street'],
                city: 'Boston',
                state: 'MA',
                postalCode: '02101',
                country: 'US',
                period: {
                  start: '1990-01-01',
                  end: '2010-01-01'
                }
              });
              updateFields.address = updatedAddresses;
            }

            // Add deceasedDateTime
            if (!get(patient, 'deceasedDateTime') && !get(patient, 'deceasedBoolean')) {
              updateFields.deceasedDateTime = '2025-12-01T00:00:00Z';
            }

            // Apply updates if needed
            if (Object.keys(updateFields).length > 0) {
              await Patients.updateAsync(
                { _id: get(patient, '_id') },
                { $set: updateFields }
              );
              mustSupportPatched = true;
              log.debug('loadDaiseyPatient Patched Daisey with MustSupport elements', { fields: Object.keys(updateFields) });
            } else {
              console.log('[loadDaiseyPatient] Daisey already has MustSupport elements'); // phi-audit: ok
            }
          }
        }
      } catch (patchError) {
        log.warn('loadDaiseyPatient Failed to patch MustSupport elements', { error: patchError?.message });
      }

      return {
        success: true,
        message: `Loaded Daisey test patient: ${results.inserted} inserted, ${results.updated} updated, ${results.errors} errors, ${totalResolved} conditional refs resolved${mustSupportPatched ? ', MustSupport patched' : ''}`,
        patientId: daiseyPatientId,
        patientName: 'Daisey627 Jackelyn13 Koelpin146',
        conditionalRefsResolved: totalResolved,
        refMapSize: Object.keys(refMap).length,
        mustSupportPatched: mustSupportPatched,
        ...results
      };

    } catch (error) {
      log.error('Error in referenceApp.loadDaiseyPatient', { error: error?.message });
      throw new Meteor.Error('load-failed', error.message || 'Failed to load Daisey test patient');
    }
});

// ---------------------------------------------------------------------------
// REMOVE DAISEY TEST PATIENT DATA
// ---------------------------------------------------------------------------

/**
 * Removes all Daisey test patient data from the database by resource ID.
 */
// Cross-patient cert operation: removes the fixed Daisey test bundle by its
// hardcoded resource ids -- no caller-supplied patient to bind. Clinician-gated, no bind.
Meteor.ServerMethods.define('referenceApp.removeDaiseyPatient', {
  allow: 'clinician',
  description: 'Remove all Daisey test-patient resources from the database',
  phi: true
}, async function(params, context) {
    console.log('referenceApp.removeDaiseyPatient'); // phi-audit: ok

    try {
      // Read the Daisey bundle from package assets
      const assetPath = 'data/Daisy/Daisey627_Jackelyn13_Koelpin146_958c63b0-4a7f-2ee7-ef6a-e04df5931b4c.json';

      let bundleJson;
      try {
        bundleJson = JSON.stringify(daiseyBundle);
      } catch (assetError) {
        console.error('Failed to read bundle from assets:', assetError.message);
        throw new Meteor.Error('asset-not-found', `Daisey bundle not found at ${assetPath}`);
      }

      const bundle = JSON.parse(bundleJson);
      log.debug('removeDaiseyPatient Loaded bundle', { count: get(bundle, 'entry.length', 0) });

      if (!bundle.entry || !Array.isArray(bundle.entry)) {
        throw new Meteor.Error('invalid-bundle', 'Bundle has no entries');
      }

      const results = {
        success: true,
        total: bundle.entry.length,
        removed: 0,
        notFound: 0,
        errors: 0,
        byResourceType: {}
      };

      // Process each resource in the bundle
      for (const entry of bundle.entry) {
        const resource = get(entry, 'resource');
        if (!resource) {
          results.errors++;
          continue;
        }

        const resourceType = get(resource, 'resourceType');
        const resourceId = get(resource, 'id');

        if (!resourceType || !resourceId) {
          results.errors++;
          continue;
        }

        // Get the appropriate collection
        const collectionName = resourceType + 's'; // e.g., "Patient" -> "Patients"
        const collection = await global.Collections[collectionName];

        if (!collection) {
          log.warn('removeDaiseyPatient Collection not found, skipping', { resourceType });
          continue;
        }

        try {
          // Try to find and remove by FHIR id first, then by _id
          let removeResult = await collection.removeAsync({ id: resourceId });

          if (removeResult === 0) {
            // Try by _id if id field didn't match
            removeResult = await collection.removeAsync({ _id: resourceId });
          }

          if (removeResult > 0) {
            results.removed++;
            results.byResourceType[resourceType] = (results.byResourceType[resourceType] || 0) + 1;
          } else {
            results.notFound++;
          }

        } catch (resourceError) {
          log.error('removeDaiseyPatient Error removing resource', { resourceType, resourceId, error: resourceError?.message });
          results.errors++;
        }
      }

      log.debug('removeDaiseyPatient Complete', { results });

      return {
        success: true,
        message: `Removed Daisey test patient: ${results.removed} removed, ${results.notFound} not found, ${results.errors} errors`,
        patientId: '958c63b0-4a7f-2ee7-ef6a-e04df5931b4c',
        ...results
      };

    } catch (error) {
      log.error('Error in referenceApp.removeDaiseyPatient', { error: error?.message });
      throw new Meteor.Error('remove-failed', error.message || 'Failed to remove Daisey test patient');
    }
});

/**
 * Returns the Daisey test patient bundle JSON for download.
 */
// Returns the fixed Daisey test-patient bundle JSON (a static cert asset, no
// caller-supplied patient) -- clinician-gated, no per-patient bind.
Meteor.ServerMethods.define('referenceApp.getDaiseyBundleJson', {
  allow: 'clinician',
  description: 'Return the raw Daisey test-patient bundle JSON for download',
  phi: true
}, async function(params, context) {
    console.log('referenceApp.getDaiseyBundleJson');

    try {
      const assetPath = 'data/Daisy/Daisey627_Jackelyn13_Koelpin146_958c63b0-4a7f-2ee7-ef6a-e04df5931b4c.json';
      const bundleJson = JSON.stringify(daiseyBundle);
      console.log('Returning Daisey bundle JSON for download');
      return bundleJson;
    } catch (error) {
      console.error('Error in referenceApp.getDaiseyBundleJson:', error);
      throw new Meteor.Error('download-failed', error.message || 'Failed to get Daisey bundle');
    }
});

// ---------------------------------------------------------------------------
// SEED MISSING REFERENCES FROM PARSED URLs
// ---------------------------------------------------------------------------

/**
 * Creates minimal stub resources for references that return 403 errors.
 */
// Cross-patient cert seeder: creates stub resources for an arbitrary list of
// referenced resource ids (Inferno 403 fixes). options.patientId is optional and
// only stamps a subject/patient ref on some stub types -- there is no single
// bound patient, so clinician-gated with no per-patient bind. OPERATOR FLAG:
// if ever driven with a caller-supplied patientId in a multi-tenant context,
// add requirePatientAccess on options.patientId.
Meteor.ServerMethods.define('referenceApp.seedMissingReferences', {
  allow: 'clinician',
  description: 'Create minimal US-Core stub resources for a list of missing references',
  phi: true,
  positionalParams: ['options'],
  schemaObject: {
    type: 'object',
    properties: {
      options: {
        type: 'object',
        properties: {
          references: {
            type: 'array',
            items: {
              type: 'object',
              properties: { resourceType: { type: 'string' }, id: { type: 'string' } },
              required: ['resourceType', 'id']
            }
          },
          patientId: { type: 'string' }
        },
        required: ['references']
      }
    },
    required: ['options']
  }
}, async function(params, context) {
    const options = params.options;
    console.log('referenceApp.seedMissingReferences', options);

    const { references, patientId } = options;
    const results = {
      created: 0,
      skipped: 0,
      errors: 0,
      details: []
    };

    // Map of resourceType to collection name
    const collectionMap = {
      'AllergyIntolerance': 'AllergyIntolerances',
      'CarePlan': 'CarePlans',
      'CareTeam': 'CareTeams',
      'Condition': 'Conditions',
      'Coverage': 'Coverages',
      'Device': 'Devices',
      'DiagnosticReport': 'DiagnosticReports',
      'DocumentReference': 'DocumentReferences',
      'Encounter': 'Encounters',
      'Goal': 'Goals',
      'Immunization': 'Immunizations',
      'Location': 'Locations',
      'Medication': 'Medications',
      'MedicationDispense': 'MedicationDispenses',
      'MedicationRequest': 'MedicationRequests',
      'Observation': 'Observations',
      'Organization': 'Organizations',
      'Patient': 'Patients',
      'Practitioner': 'Practitioners',
      'PractitionerRole': 'PractitionerRoles',
      'Procedure': 'Procedures',
      'Provenance': 'Provenances',
      'RelatedPerson': 'RelatedPersons',
      'ServiceRequest': 'ServiceRequests',
      'Specimen': 'Specimens'
    };

    // US Core profiles for each resource type
    const profileMap = {
      'AllergyIntolerance': 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-allergyintolerance',
      'CarePlan': 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-careplan',
      'CareTeam': 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-careteam',
      'Condition': 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-condition-problems-health-concerns',
      'Coverage': 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-coverage',
      'Device': 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-implantable-device',
      'DiagnosticReport': 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-diagnosticreport-lab',
      'DocumentReference': 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-documentreference',
      'Encounter': 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-encounter',
      'Goal': 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-goal',
      'Immunization': 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-immunization',
      'Location': 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-location',
      'Medication': 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-medication',
      'MedicationDispense': 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-medicationdispense',
      'MedicationRequest': 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-medicationrequest',
      'Observation': 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-observation-lab',
      'Organization': 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-organization',
      'Patient': 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-patient',
      'Practitioner': 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-practitioner',
      'PractitionerRole': 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-practitionerrole',
      'Procedure': 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-procedure',
      'Provenance': 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-provenance',
      'RelatedPerson': 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-relatedperson',
      'ServiceRequest': 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-servicerequest',
      'Specimen': 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-specimen'
    };

    for (const ref of references) {
      const { resourceType, id } = ref;

      try {
        // Get collection name
        const collectionName = collectionMap[resourceType];
        if (!collectionName) {
          console.warn(`Unknown resource type: ${resourceType}`);
          results.errors++;
          results.details.push({ resourceType, id, error: 'Unknown resource type' });
          continue;
        }

        // Get collection
        const collection = await global.Collections[collectionName];
        if (!collection) {
          console.warn(`Collection not available: ${collectionName}`);
          results.errors++;
          results.details.push({ resourceType, id, error: 'Collection not available' });
          continue;
        }

        // Check if resource already exists
        let existing = await collection.findOneAsync({ _id: id });
        if (!existing) {
          existing = await collection.findOneAsync({ id: id });
        }

        if (existing) {
          console.log(`Resource already exists: ${resourceType}/${id}`);
          results.skipped++;
          results.details.push({ resourceType, id, status: 'skipped', reason: 'already exists' });
          continue;
        }

        // Create minimal stub resource
        const stubResource = {
          _id: id,
          id: id,
          resourceType: resourceType,
          meta: {
            profile: profileMap[resourceType] ? [profileMap[resourceType]] : []
          }
        };

        // Add required fields based on resource type
        switch (resourceType) {
          case 'Patient':
            stubResource.name = [{ family: 'StubPatient', given: ['Test'] }];
            stubResource.gender = 'unknown';
            stubResource.birthDate = '1970-01-01';
            break;

          case 'Practitioner':
            stubResource.name = [{ family: 'StubPractitioner', given: ['Test'] }];
            break;

          case 'Organization':
            stubResource.active = true;
            stubResource.name = 'Stub Organization';
            break;

          case 'Location':
            stubResource.status = 'active';
            stubResource.name = 'Stub Location';
            stubResource.mode = 'instance';
            break;

          case 'RelatedPerson':
            stubResource.active = true;
            stubResource.name = [{ family: 'StubRelated', given: ['Person'] }];
            if (patientId) {
              stubResource.patient = { reference: `Patient/${patientId}` };
            }
            stubResource.relationship = [{
              coding: [{
                system: 'http://terminology.hl7.org/CodeSystem/v3-RoleCode',
                code: 'FRND',
                display: 'Friend'
              }]
            }];
            break;

          case 'Encounter':
            stubResource.status = 'finished';
            stubResource.class = {
              system: 'http://terminology.hl7.org/CodeSystem/v3-ActCode',
              code: 'AMB',
              display: 'ambulatory'
            };
            if (patientId) {
              stubResource.subject = { reference: `Patient/${patientId}` };
            }
            break;

          case 'Condition':
            stubResource.clinicalStatus = {
              coding: [{
                system: 'http://terminology.hl7.org/CodeSystem/condition-clinical',
                code: 'active'
              }]
            };
            stubResource.verificationStatus = {
              coding: [{
                system: 'http://terminology.hl7.org/CodeSystem/condition-ver-status',
                code: 'confirmed'
              }]
            };
            stubResource.category = [{
              coding: [{
                system: 'http://terminology.hl7.org/CodeSystem/condition-category',
                code: 'problem-list-item',
                display: 'Problem List Item'
              }]
            }];
            stubResource.code = {
              coding: [{
                system: 'http://snomed.info/sct',
                code: '404684003',
                display: 'Clinical finding (finding)'
              }],
              text: 'Stub Condition'
            };
            if (patientId) {
              stubResource.subject = { reference: `Patient/${patientId}` };
            }
            break;

          case 'Observation':
            stubResource.status = 'final';
            stubResource.category = [{
              coding: [{
                system: 'http://terminology.hl7.org/CodeSystem/observation-category',
                code: 'laboratory',
                display: 'Laboratory'
              }]
            }];
            stubResource.code = {
              coding: [{
                system: 'http://loinc.org',
                code: '00000-0',
                display: 'Stub Observation'
              }],
              text: 'Stub Observation'
            };
            if (patientId) {
              stubResource.subject = { reference: `Patient/${patientId}` };
            }
            stubResource.effectiveDateTime = new Date().toISOString();
            break;

          case 'Procedure':
            stubResource.status = 'completed';
            stubResource.code = {
              coding: [{
                system: 'http://snomed.info/sct',
                code: '71388002',
                display: 'Procedure (procedure)'
              }],
              text: 'Stub Procedure'
            };
            if (patientId) {
              stubResource.subject = { reference: `Patient/${patientId}` };
            }
            break;

          case 'Medication':
            stubResource.code = {
              coding: [{
                system: 'http://www.nlm.nih.gov/research/umls/rxnorm',
                code: '000000',
                display: 'Stub Medication'
              }],
              text: 'Stub Medication'
            };
            break;

          case 'MedicationRequest':
            stubResource.status = 'active';
            stubResource.intent = 'order';
            stubResource.medicationCodeableConcept = {
              coding: [{
                system: 'http://www.nlm.nih.gov/research/umls/rxnorm',
                code: '000000',
                display: 'Stub Medication'
              }],
              text: 'Stub Medication'
            };
            if (patientId) {
              stubResource.subject = { reference: `Patient/${patientId}` };
            }
            break;

          case 'Coverage':
            stubResource.status = 'active';
            if (patientId) {
              stubResource.beneficiary = { reference: `Patient/${patientId}` };
            }
            stubResource.payor = [{ display: 'Stub Payor' }];
            break;

          case 'CareTeam':
            stubResource.status = 'active';
            if (patientId) {
              stubResource.subject = { reference: `Patient/${patientId}` };
            }
            stubResource.participant = [];
            break;

          case 'CarePlan':
            stubResource.status = 'active';
            stubResource.intent = 'plan';
            if (patientId) {
              stubResource.subject = { reference: `Patient/${patientId}` };
            }
            stubResource.category = [{
              coding: [{
                system: 'http://hl7.org/fhir/us/core/CodeSystem/careplan-category',
                code: 'assess-plan'
              }]
            }];
            break;

          case 'Goal':
            stubResource.lifecycleStatus = 'active';
            stubResource.description = { text: 'Stub Goal' };
            if (patientId) {
              stubResource.subject = { reference: `Patient/${patientId}` };
            }
            break;

          case 'Immunization':
            stubResource.status = 'completed';
            stubResource.vaccineCode = {
              coding: [{
                system: 'http://hl7.org/fhir/sid/cvx',
                code: '00',
                display: 'Stub Vaccine'
              }],
              text: 'Stub Vaccine'
            };
            if (patientId) {
              stubResource.patient = { reference: `Patient/${patientId}` };
            }
            stubResource.occurrenceDateTime = new Date().toISOString();
            break;

          case 'AllergyIntolerance':
            stubResource.clinicalStatus = {
              coding: [{
                system: 'http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical',
                code: 'active'
              }]
            };
            stubResource.verificationStatus = {
              coding: [{
                system: 'http://terminology.hl7.org/CodeSystem/allergyintolerance-verification',
                code: 'confirmed'
              }]
            };
            stubResource.code = {
              coding: [{
                system: 'http://snomed.info/sct',
                code: '418689008',
                display: 'Allergy to substance (finding)'
              }],
              text: 'Stub Allergy'
            };
            if (patientId) {
              stubResource.patient = { reference: `Patient/${patientId}` };
            }
            break;

          case 'Device':
            stubResource.type = {
              coding: [{
                system: 'http://snomed.info/sct',
                code: '49062001',
                display: 'Device (physical object)'
              }],
              text: 'Stub Device'
            };
            if (patientId) {
              stubResource.patient = { reference: `Patient/${patientId}` };
            }
            break;

          case 'DiagnosticReport':
            stubResource.status = 'final';
            stubResource.category = [{
              coding: [{
                system: 'http://terminology.hl7.org/CodeSystem/v2-0074',
                code: 'LAB',
                display: 'Laboratory'
              }]
            }];
            stubResource.code = {
              coding: [{
                system: 'http://loinc.org',
                code: '00000-0',
                display: 'Stub Report'
              }],
              text: 'Stub Diagnostic Report'
            };
            if (patientId) {
              stubResource.subject = { reference: `Patient/${patientId}` };
            }
            stubResource.effectiveDateTime = new Date().toISOString();
            break;

          case 'DocumentReference':
            stubResource.status = 'current';
            stubResource.type = {
              coding: [{
                system: 'http://loinc.org',
                code: '00000-0',
                display: 'Stub Document'
              }],
              text: 'Stub Document'
            };
            stubResource.category = [{
              coding: [{
                system: 'http://hl7.org/fhir/us/core/CodeSystem/us-core-documentreference-category',
                code: 'clinical-note',
                display: 'Clinical Note'
              }]
            }];
            if (patientId) {
              stubResource.subject = { reference: `Patient/${patientId}` };
            }
            stubResource.content = [{
              attachment: {
                contentType: 'text/plain',
                data: 'U3R1YiBkb2N1bWVudA=='  // "Stub document" base64 encoded
              }
            }];
            break;

          case 'ServiceRequest':
            stubResource.status = 'active';
            stubResource.intent = 'order';
            stubResource.code = {
              coding: [{
                system: 'http://snomed.info/sct',
                code: '000000000',
                display: 'Stub Service'
              }],
              text: 'Stub Service Request'
            };
            if (patientId) {
              stubResource.subject = { reference: `Patient/${patientId}` };
            }
            break;

          case 'Specimen':
            stubResource.type = {
              coding: [{
                system: 'http://snomed.info/sct',
                code: '119297000',
                display: 'Blood specimen'
              }],
              text: 'Stub Specimen'
            };
            if (patientId) {
              stubResource.subject = { reference: `Patient/${patientId}` };
            }
            break;

          case 'MedicationDispense':
            stubResource.status = 'completed';
            stubResource.medicationCodeableConcept = {
              coding: [{
                system: 'http://www.nlm.nih.gov/research/umls/rxnorm',
                code: '000000',
                display: 'Stub Medication'
              }],
              text: 'Stub Medication'
            };
            if (patientId) {
              stubResource.subject = { reference: `Patient/${patientId}` };
            }
            break;

          case 'PractitionerRole':
            stubResource.active = true;
            stubResource.code = [{
              coding: [{
                system: 'http://nucc.org/provider-taxonomy',
                code: '208D00000X',
                display: 'General Practice'
              }]
            }];
            break;

          case 'Provenance':
            stubResource.target = [{ display: 'Stub Target' }];
            stubResource.recorded = new Date().toISOString();
            stubResource.agent = [{
              type: {
                coding: [{
                  system: 'http://terminology.hl7.org/CodeSystem/provenance-participant-type',
                  code: 'author',
                  display: 'Author'
                }]
              },
              who: { display: 'Stub Agent' }
            }];
            break;

          default:
            // Generic stub - just has id and resourceType
            console.log(`Creating generic stub for: ${resourceType}/${id}`);
        }

        // Insert the stub resource
        await collection.insertAsync(stubResource);
        console.log(`Created stub resource: ${resourceType}/${id}`);
        results.created++;
        results.details.push({ resourceType, id, status: 'created' });

      } catch (error) {
        console.error(`Error creating stub for ${resourceType}/${id}:`, error.message);
        results.errors++;
        results.details.push({ resourceType, id, error: error.message });
      }
    }

    console.log('Seed missing references complete:', results);
    return results;
});

// ---------------------------------------------------------------------------
// CREATE BULK EXPORT GROUP
// ---------------------------------------------------------------------------

/**
 * Creates or updates a Group resource for bulk data export testing (test 8.2.06).
 * NOTE: pre-migration this method had NO auth guard, but it mutates data (creates
 * a Group of every patient). requireAuth now applies (default true) — behavior
 * change flagged in the commit message.
 */
// Cross-patient by definition: builds a Group of EVERY patient for bulk-export
// cert testing -- no single patient to bind. Clinician-gated, no per-patient bind.
Meteor.ServerMethods.define('referenceApp.createBulkExportGroup', {
  allow: 'clinician',
  description: 'Create or update an Inferno bulk-export Group containing every patient',
  phi: true,
  positionalParams: ['groupId'],
  schemaObject: {
    type: 'object',
    properties: { groupId: { type: 'string' } }
  }
}, async function(params, context) {
    const groupId = params.groupId || 'inferno-test-group';
    console.log('referenceApp.createBulkExportGroup', groupId);

    try {
      // Get collections
      const Patients = await global.Collections.Patients;
      const Groups = await global.Collections.Groups;

      if (!Patients) {
        throw new Meteor.Error('collection-not-found', 'Patients collection not available');
      }
      if (!Groups) {
        throw new Meteor.Error('collection-not-found', 'Groups collection not available');
      }

      // Get all patients
      const patients = await Patients.find({}).fetchAsync();
      console.log(`[createBulkExportGroup] Found ${patients.length} patients`); // phi-audit: ok

      if (patients.length === 0) {
        throw new Meteor.Error('no-patients', 'No patients found in database. Load test data first.');
      }

      // Build Group.member array with Patient references
      const members = patients.map(function(patient) {
        const patientId = patient.id || patient._id;
        const familyName = get(patient, 'name[0].family', 'Unknown');
        return {
          entity: {
            reference: `Patient/${patientId}`,
            display: familyName
          }
        };
      });

      // Check if group already exists
      let existingGroup = await Groups.findOneAsync({ id: groupId });
      if (!existingGroup) {
        existingGroup = await Groups.findOneAsync({ _id: groupId });
      }

      const groupResource = {
        resourceType: 'Group',
        id: groupId,
        meta: {
          lastUpdated: new Date().toISOString(),
          profile: ['http://hl7.org/fhir/StructureDefinition/Group']
        },
        type: 'person',
        actual: true,
        name: 'Inferno Bulk Export Test Group',
        quantity: members.length,
        member: members
      };

      if (existingGroup) {
        // Update existing group
        await Groups.updateAsync(
          { _id: existingGroup._id },
          { $set: groupResource }
        );
        log.debug('createBulkExportGroup Updated Group', { groupId, memberCount: members.length });
      } else {
        // Create new group
        groupResource._id = groupId;
        await Groups.insertAsync(groupResource);
        log.debug('createBulkExportGroup Created Group', { groupId, memberCount: members.length });
      }

      // Build the patient IDs list for Inferno config
      const patientIds = patients.map(function(patient) {
        return patient.id || patient._id;
      });

      return {
        success: true,
        groupId: groupId,
        patientCount: members.length,
        patientIds: patientIds,
        action: existingGroup ? 'updated' : 'created'
      };

    } catch (error) {
      console.error('Error in referenceApp.createBulkExportGroup:', error);
      throw new Meteor.Error('create-group-failed', error.message || 'Failed to create bulk export group');
    }
});

// ---------------------------------------------------------------------------
// Inferno OAuth client verification
// ---------------------------------------------------------------------------
//
// A client registered through /oauth/registration by anyone but an
// administrator is stored with verified:false (server/OAuthEndpoints.js). It
// can run user-approved launches, but the client_credentials grant (Bulk Data
// backend services) and client Basic auth are refused until an administrator
// verifies it. The certification page registers three clients and holds only
// their client_ids, so these two methods work by client_id.

const INFERNO_CLIENT_IDS_SCHEMA = {
  type: 'object',
  properties: {
    clientIds: { type: 'array', items: { type: 'string' }, maxItems: 10 }
  },
  required: ['clientIds']
};

function distinctClientIds(clientIds) {
  return (Array.isArray(clientIds) ? clientIds : []).filter(function(clientId, index, list) {
    return typeof clientId === 'string' && clientId.length > 0 && list.indexOf(clientId) === index;
  });
}

Meteor.ServerMethods.define('referenceApp.getInfernoClientStatus', {
  allow: 'clinician',
  description: 'Report whether each named OAuth client exists and has been verified by an administrator',
  phi: false,
  schemaObject: INFERNO_CLIENT_IDS_SCHEMA
}, async function(params, context) {
  const clientIds = distinctClientIds(params.clientIds);
  const statuses = [];
  for (const clientId of clientIds) {
    // Status fields only: never the secret hash, tokens or keys.
    const record = await OAuthClients.findOneAsync(
      { client_id: clientId },
      { fields: { client_id: 1, client_name: 1, verified: 1, token_endpoint_auth_method: 1 } }
    );
    if (record) {
      statuses.push({
        client_id: clientId,
        found: true,
        verified: record.verified === true,
        client_name: get(record, 'client_name', ''),
        token_endpoint_auth_method: get(record, 'token_endpoint_auth_method', '')
      });
    } else {
      statuses.push({ client_id: clientId, found: false, verified: false });
    }
  }
  return { clients: statuses };
});

Meteor.ServerMethods.define('referenceApp.validateInfernoClients', {
  allow: 'admin',
  description: 'Mark the named OAuth clients as verified so they may use client_credentials (Bulk Data)',
  phi: false,
  schemaObject: INFERNO_CLIENT_IDS_SCHEMA
}, async function(params, context) {
  const clientIds = distinctClientIds(params.clientIds);
  const validated = [];
  const notFound = [];
  for (const clientId of clientIds) {
    const updated = await OAuthClients.updateAsync({ client_id: clientId }, { $set: { verified: true } });
    if (updated > 0) {
      validated.push(clientId);
    } else {
      notFound.push(clientId);
    }
  }
  log.info('Inferno OAuth clients validated', { validated: validated, notFound: notFound, by: context.userId });
  return { validated: validated, notFound: notFound };
});
