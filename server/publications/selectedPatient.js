// server/publications/selectedPatient.js
//
// Patient-scoped publications. Unlike autopublish.* (which requires
// autopublishSubscriptions=true and passes the full query from the client),
// these publications are ALWAYS registered and accept only a patientId
// string. The server builds the query via FhirUtilities.addPatientFilterToQuery().
//
// Role-based resolution:
//   - PHR / patient role  → forces user.patientId (ignores client param)
//   - Practitioner / admin → uses client-supplied patientId

import { Meteor } from 'meteor/meteor';
import ServerMethods from '/imports/lib/ServerMethods.js';
import { get } from 'lodash';
import { resolvePublicationCaller, findOptionsFromClient } from './publicationAccess.js';

import { FhirUtilities } from '/imports/lib/FhirUtilities';
import { resolvePatientSet } from '/imports/lib/resolvePatientSet.js';

const log = (Meteor.Logger ? Meteor.Logger.for('selectedPatient') : console);

// ── Collection imports (same set as autopublish.js) ──────────────────────

import { ActivityDefinitions } from '/imports/lib/schemas/SimpleSchemas/ActivityDefinitions';
import { AllergyIntolerances } from '/imports/lib/schemas/SimpleSchemas/AllergyIntolerances';
import { Appointments } from '/imports/lib/schemas/SimpleSchemas/Appointments';
import { AuditEvents } from '/imports/lib/schemas/SimpleSchemas/AuditEvents';
import { BodyStructures } from '/imports/lib/schemas/SimpleSchemas/BodyStructures';
import { Bundles } from '/imports/lib/schemas/SimpleSchemas/Bundles';
import { ClinicalImpressions } from '/imports/lib/schemas/SimpleSchemas/ClinicalImpressions';
import { CarePlans } from '/imports/lib/schemas/SimpleSchemas/CarePlans';
import { CareTeams } from '/imports/lib/schemas/SimpleSchemas/CareTeams';
import { Communications } from '/imports/lib/schemas/SimpleSchemas/Communications';
import { Compositions } from '/imports/lib/schemas/SimpleSchemas/Compositions';
import { Conditions } from '/imports/lib/schemas/SimpleSchemas/Conditions';
import { Consents } from '/imports/lib/schemas/SimpleSchemas/Consents';
import { Devices } from '/imports/lib/schemas/SimpleSchemas/Devices';
import { DiagnosticReports } from '/imports/lib/schemas/SimpleSchemas/DiagnosticReports';
import { DocumentReferences } from '/imports/lib/schemas/SimpleSchemas/DocumentReferences';
import { Encounters } from '/imports/lib/schemas/SimpleSchemas/Encounters';
import { ExplanationOfBenefits } from '/imports/lib/schemas/SimpleSchemas/ExplanationOfBenefits';
import { Goals } from '/imports/lib/schemas/SimpleSchemas/Goals';
import { Groups } from '/imports/lib/schemas/SimpleSchemas/Groups';
import { Immunizations } from '/imports/lib/schemas/SimpleSchemas/Immunizations';
import { ImagingStudies } from '/imports/lib/schemas/SimpleSchemas/ImagingStudies';
import { Lists } from '/imports/lib/schemas/SimpleSchemas/Lists';
import { Locations } from '/imports/lib/schemas/SimpleSchemas/Locations';
import { Medications } from '/imports/lib/schemas/SimpleSchemas/Medications';
import { MedicationAdministrations } from '/imports/lib/schemas/SimpleSchemas/MedicationAdministrations';
import { MedicationRequests } from '/imports/lib/schemas/SimpleSchemas/MedicationRequests';
import { MedicationStatements } from '/imports/lib/schemas/SimpleSchemas/MedicationStatements';
import { Measures } from '/imports/lib/schemas/SimpleSchemas/Measures';
import { MeasureReports } from '/imports/lib/schemas/SimpleSchemas/MeasureReports';
import { Medias } from '/imports/lib/schemas/SimpleSchemas/Medias';
import { MessageHeaders } from '/imports/lib/schemas/SimpleSchemas/MessageHeaders';
import { NutritionIntakes } from '/imports/lib/schemas/SimpleSchemas/NutritionIntakes';
import { NutritionOrders } from '/imports/lib/schemas/SimpleSchemas/NutritionOrders';
import { Observations } from '/imports/lib/schemas/SimpleSchemas/Observations';
import { Organizations } from '/imports/lib/schemas/SimpleSchemas/Organizations';
import { PlanDefinitions } from '/imports/lib/schemas/SimpleSchemas/PlanDefinitions';
import { Practitioners } from '/imports/lib/schemas/SimpleSchemas/Practitioners';
import { PractitionerRoles } from '/imports/lib/schemas/SimpleSchemas/PractitionerRoles';
import { Procedures } from '/imports/lib/schemas/SimpleSchemas/Procedures';
import { Questionnaires } from '/imports/lib/schemas/SimpleSchemas/Questionnaires';
import { QuestionnaireResponses } from '/imports/lib/schemas/SimpleSchemas/QuestionnaireResponses';
import { ResearchStudies } from '/imports/lib/schemas/SimpleSchemas/ResearchStudies';
import { ResearchSubjects } from '/imports/lib/schemas/SimpleSchemas/ResearchSubjects';
import { RiskAssessments } from '/imports/lib/schemas/SimpleSchemas/RiskAssessments';
import { Schedules } from '/imports/lib/schemas/SimpleSchemas/Schedules';
import { ServiceRequests } from '/imports/lib/schemas/SimpleSchemas/ServiceRequests';
import { MolecularSequences } from '/imports/lib/schemas/SimpleSchemas/MolecularSequences';
import { Specimens } from '/imports/lib/schemas/SimpleSchemas/Specimens';
import { SupplyDeliveries } from '/imports/lib/schemas/SimpleSchemas/SupplyDeliveries';
import { SupplyRequests } from '/imports/lib/schemas/SimpleSchemas/SupplyRequests';
import { Tasks } from '/imports/lib/schemas/SimpleSchemas/Tasks';
import { FamilyMemberHistories } from '/imports/lib/schemas/SimpleSchemas/FamilyMemberHistories';

// ── Collections map ──────────────────────────────────────────────────────

const collectionsMap = {
  'ActivityDefinitions': ActivityDefinitions,
  'AllergyIntolerances': AllergyIntolerances,
  'Appointments': Appointments,
  'AuditEvents': AuditEvents,
  'BodyStructures': BodyStructures,
  'Bundles': Bundles,
  'CarePlans': CarePlans,
  'CareTeams': CareTeams,
  'ClinicalImpressions': ClinicalImpressions,
  'Communications': Communications,
  'Compositions': Compositions,
  'Conditions': Conditions,
  'Consents': Consents,
  'Devices': Devices,
  'DiagnosticReports': DiagnosticReports,
  'DocumentReferences': DocumentReferences,
  'Encounters': Encounters,
  'ExplanationOfBenefits': ExplanationOfBenefits,
  'FamilyMemberHistories': FamilyMemberHistories,
  'Goals': Goals,
  'Groups': Groups,
  'Immunizations': Immunizations,
  'ImagingStudies': ImagingStudies,
  'Lists': Lists,
  'Locations': Locations,
  'Medications': Medications,
  'MedicationAdministrations': MedicationAdministrations,
  'MedicationRequests': MedicationRequests,
  'MedicationStatements': MedicationStatements,
  'Measures': Measures,
  'MeasureReports': MeasureReports,
  'Medias': Medias,
  'MessageHeaders': MessageHeaders,
  'NutritionIntakes': NutritionIntakes,
  'NutritionOrders': NutritionOrders,
  'Observations': Observations,
  'Organizations': Organizations,
  'PlanDefinitions': PlanDefinitions,
  'Practitioners': Practitioners,
  'PractitionerRoles': PractitionerRoles,
  'Procedures': Procedures,
  'Questionnaires': Questionnaires,
  'QuestionnaireResponses': QuestionnaireResponses,
  'ResearchStudies': ResearchStudies,
  'ResearchSubjects': ResearchSubjects,
  'RiskAssessments': RiskAssessments,
  'Schedules': Schedules,
  'ServiceRequests': ServiceRequests,
  'MolecularSequences': MolecularSequences,
  'Specimens': Specimens,
  'SupplyDeliveries': SupplyDeliveries,
  'SupplyRequests': SupplyRequests,
  'Tasks': Tasks
};

// Resources that use non-standard patient reference paths.
// FhirUtilities.addPatientFilterToQuery already covers patient.reference
// and subject.reference, but some resources need additional transforms.
const SPECIAL_REFERENCE_RESOURCES = {
  'Appointments': 'participant.actor.reference',
  'Schedules': 'actor.0.reference'
};

// Patient-scoped resources that REQUIRE a patient to be selected before
// publishing.  Without a patient filter these collections can contain
// thousands of records (e.g. 4.5 K Observations) and sending them all
// to the client is both a data-leak and a performance problem.
//
// Resources NOT in this set (Patients, Practitioners, Organizations,
// Locations, Medications, Questionnaires, ValueSets, etc.) are
// patient-agnostic and safe to browse without patient context.
const PATIENT_SCOPED_RESOURCES = new Set([
  'AllergyIntolerances',
  'Appointments',
  'BodyStructures',
  'CarePlans',
  'CareTeams',
  'ClinicalImpressions',
  'Communications',
  'Compositions',
  'Conditions',
  'Consents',
  'DiagnosticReports',
  'DocumentReferences',
  'Encounters',
  'ExplanationOfBenefits',
  'FamilyMemberHistories',
  'Goals',
  'Immunizations',
  'ImagingStudies',
  'MedicationAdministrations',
  'MedicationRequests',
  'MedicationStatements',
  'MeasureReports',
  'NutritionIntakes',
  'NutritionOrders',
  'Observations',
  'Procedures',
  'QuestionnaireResponses',
  'RiskAssessments',
  'Schedules',
  'ServiceRequests',
  'MolecularSequences',
  'Specimens',
  'SupplyDeliveries',
  'SupplyRequests',
  'Tasks'
]);

// ── Helper: role precedence (same as patients.js and FhirAuth.js) ────────

function getAuthorizedRole(userRoles) {
  if (!Array.isArray(userRoles)) return 'patient';

  // Normalize: check for practitioner/provider roles in various formats
  const practitionerVariants = ['healthcare practitioner', 'healthcare-practitioner', 'practitioner'];
  const providerVariants = ['healthcare provider', 'healthcare-provider'];

  for (const role of userRoles) {
    if (practitionerVariants.includes(role)) {
      return 'healthcare practitioner';
    }
  }
  for (const role of userRoles) {
    if (providerVariants.includes(role)) {
      return 'healthcare provider';
    }
  }
  if (userRoles.includes('patient')) {
    return 'patient';
  }
  return 'patient'; // default if no authorized role found
}

// Log dedup: only warn once per user per server restart
const _warnedNoPatientIdSelected = new Set();

// ── Helper: resolve the link-aware patient SET for a user (design v2 §A) ──
//
// This is the first read-path consumer of resolvePatientSet (PR2). It returns
// BOTH the single focused id (for callers/queries that want one patient — e.g.
// backward-compatible resolvePatientId) AND the full memberPatientIds array
// (for the publication's data queries, which fan out across all set members).
//
// Behaviour, by role:
//   patient-role — the focus is `clientPatientId` IFF it is a member of the
//     account's permitted set; otherwise we fall back to primaryPatientId
//     (log.debug the fallback — never deny, never leak a foreign id). For an
//     account with NO links, the set is just its own patientId, so behaviour is
//     byte-for-byte identical to the pre-PR2 code (focus == user.patientId,
//     memberPatientIds == [user.patientId]).
//   clinician (practitioner / provider) — UNCHANGED. We do NOT route clinicians
//     through set membership: the focus is the trusted `clientPatientId` exactly
//     as before, and memberPatientIds carries just that focus id so their data
//     queries emit the identical single-id filter they always have.
//
// Returns:
//   { focusPatientId, memberPatientIds, role }
//   focusPatientId   — single id (or null) — backward-compatible focus
//   memberPatientIds — array of ids for downstream reference filters (fan-out);
//                      [] when there is no resolvable patient
//   role             — authorizedRole
async function resolvePatientSetForUser(userId, clientPatientId) {
  const empty = { focusPatientId: null, memberPatientIds: [], role: 'patient' };
  if (!userId) return empty;

  const user = await Meteor.users.findOneAsync({ _id: userId });
  if (!user) return empty;

  // Same precedence as patients.js and FhirAuth.js (getAuthorizedRole).
  const authorizedRole = getAuthorizedRole(get(user, 'roles', []));

  // A caller with full access (an administrator, or a clinician while
  // practitionerFullAccess is on) may look at any patient, so the
  // client-supplied id is used as given. Everyone else, a clinician with
  // practitionerFullAccess off included, is held to their own patient set
  // below (security sweep 2026-12-22, C-2).
  const caller = await resolvePublicationCaller(userId);
  if (caller && caller.fullAccess) {
    if (clientPatientId) {
      return {
        focusPatientId: clientPatientId,
        memberPatientIds: [clientPatientId],
        role: authorizedRole
      };
    }
    return { focusPatientId: null, memberPatientIds: [], role: authorizedRole };
  }

  // Patient-role: resolve the link-aware set (design v2 §A). For an account with
  // no links this yields memberPatientIds == [its own patientId].
  const set = await resolvePatientSet(userId);
  const memberPatientIds = get(set, 'memberPatientIds', []) || [];
  const primaryPatientId = get(set, 'primaryPatientId', null);

  // Patient user without any resolvable patient — cannot publish (same as before).
  if (memberPatientIds.length === 0 && !primaryPatientId) {
    if (!_warnedNoPatientIdSelected.has(userId)) {
      log.warn('Patient-role user has no patientId', { userId });
      _warnedNoPatientIdSelected.add(userId);
    }
    return { focusPatientId: null, memberPatientIds: [], role: authorizedRole };
  }

  // Focus selection: honor clientPatientId only if it is IN the set; otherwise
  // fall back to the primary (never deny, never leak the foreign id).
  let focusPatientId = primaryPatientId;
  if (clientPatientId) {
    if (memberPatientIds.indexOf(clientPatientId) !== -1) {
      focusPatientId = clientPatientId;
    } else {
      log.debug('Selected patient not in permitted set — falling back to primary', {
        userId,
        memberCount: memberPatientIds.length
      });
    }
  }

  return {
    focusPatientId: focusPatientId || primaryPatientId || null,
    memberPatientIds: memberPatientIds,
    role: authorizedRole
  };
}

// ── Helper: resolve patientId based on user role (backward-compatible) ────
//
// Returns the single focused id (or null). Kept for callers that need exactly
// one patient (e.g. the diagnostic method). Delegates to resolvePatientSetForUser.

async function resolvePatientId(userId, clientPatientId) {
  const set = await resolvePatientSetForUser(userId, clientPatientId);
  return set.focusPatientId;
}

// ── Build patient query with special-case transforms ─────────────────────

function buildPatientQuery(collectionName, resolvedPatientId) {
  const query = FhirUtilities.addPatientFilterToQuery(resolvedPatientId);

  // Special-case: Appointments use participant.actor.reference
  if (collectionName === 'Appointments' && query.$or) {
    const extraConditions = [];
    query.$or.forEach(function(condition) {
      if (condition['patient.reference']) {
        extraConditions.push({ 'participant.actor.reference': condition['patient.reference'] });
      } else if (condition['subject.reference']) {
        extraConditions.push({ 'participant.actor.reference': condition['subject.reference'] });
      }
    });
    if (extraConditions.length > 0) {
      query.$or = query.$or.concat(extraConditions);
    }
  }

  // Special-case: Schedules use actor.0.reference
  if (collectionName === 'Schedules' && query.$or) {
    const extraConditions = [];
    query.$or.forEach(function(condition) {
      if (condition['patient.reference']) {
        extraConditions.push({ 'actor.0.reference': condition['patient.reference'] });
      } else if (condition['subject.reference']) {
        extraConditions.push({ 'actor.0.reference': condition['subject.reference'] });
      }
    });
    if (extraConditions.length > 0) {
      query.$or = query.$or.concat(extraConditions);
    }
  }

  return query;
}

// ── Register publications ────────────────────────────────────────────────

const subscriptionLimit = get(Meteor, 'settings.public.defaults.subscriptionLimit', 1000);

log.info('Registering patient-scoped publications', { collectionCount: Object.keys(collectionsMap).length }); // phi-audit: ok

Object.keys(collectionsMap).forEach(function(collectionName) {
  const collection = collectionsMap[collectionName];

  if (collection && collection._collection) {
    const publicationName = `selectedPatient.${collectionName}`;

    Meteor.publish(publicationName, async function(clientPatientId, options) {
      try {
        // Auth check
        if (!this.userId) {
          return this.ready();
        }

        // The patient id must be a plain string (or absent): an operator
        // object here would otherwise end up inside the query.
        if (clientPatientId !== undefined && clientPatientId !== null && typeof clientPatientId !== 'string') {
          log.warn('Refused a non-string patient id', { collectionName });
          return this.ready();
        }

        // The audit trail goes to administrators only, whichever patient is
        // selected.
        if (collectionName === 'AuditEvents') {
          const auditCaller = await resolvePublicationCaller(this.userId);
          if (!auditCaller || !auditCaller.isAdministrator) {
            log.debug('AuditEvents are published to administrators only');
            return this.ready();
          }
        }

        // Rebuild the options from what the client sent: a limit between 1
        // and the subscription limit (0 used to mean "no limit") and a plain
        // sort. Field projections and anything else are not passed through.
        options = findOptionsFromClient(options, { '_id': -1 });

        // Resolve the link-aware patient SET (role-based). Patient-role users
        // get a fan-out across ALL their linked set members; clinicians get the
        // single trusted client id (see resolvePatientSetForUser).
        const patientSet = await resolvePatientSetForUser(this.userId, clientPatientId);
        const resolvedPatientId = patientSet.focusPatientId;
        // Fan the data query across every member id. For an unlinked single-
        // Patient account this is [its own id] → byte-equivalent to the old
        // single-id filter.
        const memberPatientIds = patientSet.memberPatientIds.length > 0
          ? patientSet.memberPatientIds
          : (resolvedPatientId ? [resolvedPatientId] : []);
        if (!resolvedPatientId) {
          // Patient-scoped resources (Observations, Conditions, etc.) must NOT
          // be published without a patient filter — doing so leaks potentially
          // thousands of records to every connected clinician client.
          if (PATIENT_SCOPED_RESOURCES.has(collectionName)) {
            log.debug('No patient selected — skipping patient-scoped resource', { collectionName });
            return this.ready();
          }

          // Patient-agnostic resources (Patients, Practitioners, Locations,
          // Medications, etc.) are safe to browse without patient context.
          const BROWSE_ALL_ROLES = ['sysadmin', 'healthcare provider', 'healthcare practitioner', 'practitioner', 'healthcare-provider', 'healthcare-practitioner'];
          const user = await Meteor.users.findOneAsync({ _id: this.userId });
          const userRoles = get(user, 'roles', []);
          const canBrowseAll = Array.isArray(userRoles) && userRoles.some(function(r) { return BROWSE_ALL_ROLES.includes(r); });

          if (canBrowseAll) {
            log.debug('Clinician/admin browsing patient-agnostic resource (no patient selected)', { collectionName });
            return collection.find({}, options);
          }
          return this.ready();
        }

        // Build patient-scoped query — fan across all set members (an unlinked
        // account resolves to a single-member array, preserving legacy output).
        const query = buildPatientQuery(collectionName, memberPatientIds);
        log.debug('Publishing for patient', { collectionName, resolvedPatientId, memberCount: memberPatientIds.length, limit: options.limit });
        return collection.find(query, options);
      } catch (error) {
        log.error('Publication error', { collectionName, error: error.message || error });
        return this.ready();
      }
    });
  }
});

log.info('All patient-scoped publications registered'); // phi-audit: ok

// ── Diagnostic method ───────────────────────────────────────────────────
// Call from browser console: Meteor.call('debug.checkPatientPublication', 'Procedures', patientId, console.log)

ServerMethods.define('debug.checkPatientPublication', {
  allow: 'admin',
  description: 'Diagnose a selectedPatient publication by reporting the resolved patient filter, match count, and a sample record reference',
  phi: true,   // resolves patient context and returns a sample patient-record reference
  positionalParams: ['collectionName', 'clientPatientId'],
  schemaObject: {
    type: 'object',
    properties: {
      collectionName: { type: 'string' },
      clientPatientId: { type: 'string' }
    },
    required: ['collectionName']
  }
}, async function(params, context) {
  const collectionName = params.collectionName;
  const collection = collectionsMap[collectionName];
  if (!collection) {
    return { error: 'Collection not found in collectionsMap: ' + collectionName };
  }

  const hasInternalCollection = !!collection._collection;
  const resolvedPatientId = await resolvePatientId(context.userId, params.clientPatientId);
  // With no patient the caller may look at, report that and stop: an empty
  // query here used to count the whole collection and return a sample of it.
  if (!resolvedPatientId) {
    return {
      collectionName: collectionName,
      hasInternalCollection: hasInternalCollection,
      resolvedPatientId: null,
      query: null,
      matchCount: 0,
      sampleId: null,
      sampleSubjectRef: null
    };
  }
  if (collectionName === 'AuditEvents') {
    const auditCaller = await resolvePublicationCaller(context.userId);
    if (!auditCaller || !auditCaller.isAdministrator) {
      throw new Meteor.Error('not-authorized', 'AuditEvents are available to administrators only');
    }
  }
  const query = buildPatientQuery(collectionName, resolvedPatientId);
  const count = await collection.find(query).countAsync();
  const sample = await collection.findOneAsync(query);

  return {
    collectionName: collectionName,
    hasInternalCollection: hasInternalCollection,
    resolvedPatientId: resolvedPatientId,
    query: JSON.stringify(query),
    matchCount: count,
    sampleId: sample ? sample._id : null,
    sampleSubjectRef: sample ? get(sample, 'subject.reference', 'N/A') : null
  };
});
