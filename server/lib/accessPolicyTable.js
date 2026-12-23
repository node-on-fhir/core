// server/lib/accessPolicyTable.js
//
// The one table the default access-policy pack is generated from
// (scripts/generate-default-access-policy.cjs writes
// server/lib/defaultAccessPolicyConsents.json from it; a unit test fails if
// the two differ).
//
// Breadth comes from the grants that used to be written out in
// server/lib/FhirAuth.js: which roles reach which resource types.
// Depth comes from the hand-written consents in
// private/AccessControlListDefaults: the actions, and the highest
// confidentiality label each grant covers. A role's ceiling is its clearance
// in server/lib/PermissionModel.js unless a hand-written consent set a
// tighter one for a particular resource type.
//
// Confidentiality labels here protect directory entries (a shelter, a
// clinic, a base) as much as clinical records. Raising a ceiling in this
// table widens who can see restricted records: treat it as a product
// decision, not an edit.
//
// CommonJS, no dependencies: used by Meteor, the generator and node --test.

const DEFAULT_PACK_NAME = 'default';

const PUBLIC_DIRECTORY = ['Practitioner', 'PractitionerRole', 'Organization', 'Location', 'HealthcareService', 'Endpoint'];

const PATIENT_ACCESS = [
  'Patient', 'AllergyIntolerance', 'CarePlan', 'CareTeam', 'Condition', 'Coverage',
  'Device', 'DiagnosticReport', 'DocumentReference', 'Encounter', 'Goal',
  'Immunization', 'ImagingStudy', 'Location', 'Medication', 'MedicationDispense', 'MedicationRequest',
  'Observation', 'Organization', 'Practitioner', 'PractitionerRole', 'Procedure',
  'Provenance', 'RelatedPerson', 'ServiceRequest', 'Media', 'Specimen'
];

const ALL_FHIR = [
  'Patient', 'Practitioner', 'Organization', 'Observation', 'Condition',
  'Procedure', 'Medication', 'MedicationRequest', 'MedicationStatement',
  'AllergyIntolerance', 'Immunization', 'DiagnosticReport', 'DocumentReference',
  'SearchParameter', 'Bundle', 'CareTeam', 'CarePlan', 'CodeSystem',
  'Communication', 'CommunicationRequest', 'Composition', 'Consent',
  'Encounter', 'Endpoint', 'Goal', 'Group', 'HealthcareService', 'ImagingStudy',
  'InsurancePlan', 'List', 'Location', 'MeasureReport', 'Measure',
  'NutritionOrder', 'OrganizationAffiliation', 'PractitionerRole',
  'Provenance', 'Questionnaire', 'QuestionnaireResponse', 'RelatedPerson',
  'RiskAssessment', 'ServiceRequest', 'StructureDefinition', 'Subscription',
  'Task', 'ValueSet', 'VerificationResult',
  'Binary', 'Coverage', 'Device', 'Media', 'MedicationDispense', 'Specimen'
];

const NOAUTH_RESOURCES = [
  'Patient', 'Practitioner', 'Organization', 'Observation', 'Condition',
  'Procedure', 'Medication', 'MedicationRequest', 'AllergyIntolerance',
  'Immunization', 'DiagnosticReport', 'DocumentReference', 'SearchParameter',
  'Bundle', 'CareTeam', 'CodeSystem', 'Communication', 'CommunicationRequest',
  'Endpoint', 'HealthcareService', 'InsurancePlan', 'Location', 'OrganizationAffiliation',
  'PractitionerRole', 'Provenance', 'Subscription', 'Task', 'StructureDefinition',
  'ValueSet', 'VerificationResult'
];

const DEV_USER_RESOURCES = [
  'Patient', 'Practitioner', 'Organization', 'Observation', 'Condition',
  'Procedure', 'Medication', 'MedicationRequest', 'AllergyIntolerance',
  'Immunization', 'DiagnosticReport', 'DocumentReference'
];

// role: the display string the access list keys on. code: its v3 RoleClass
// code for the Consent's coding. ceiling: the highest label the row's grants
// cover; the role's clearance in server/lib/PermissionModel.js, or tighter
// where a hand-written consent says so for every resource the row lists (the
// system row: clearance V, ceiling N from ConsentSystemPatient).
const ROLES = [
  { role: 'citizen', code: 'CIT', slug: 'citizen', ceiling: 'U', resources: PUBLIC_DIRECTORY.concat(['Patient']) },
  { role: 'patient', code: 'PAT', slug: 'patient', ceiling: 'N', resources: PATIENT_ACCESS },
  { role: 'healthcare practitioner', code: 'PROV', slug: 'practitioner', ceiling: 'R', resources: ALL_FHIR },
  { role: 'healthcare provider', code: 'PROV', slug: 'provider', ceiling: 'R', resources: ALL_FHIR },
  { role: 'SYSTEM', code: 'SYSTEM', slug: 'SYSTEM', ceiling: 'V', resources: ALL_FHIR },
  { role: 'system', code: 'SYSTEM', slug: 'system', ceiling: 'N', resources: ['Patient'] }
];

// Where a hand-written consent says something more specific than the role's
// row: its id is kept, and its ceiling and actions are used.
const HAND_WRITTEN = {
  'citizen|Organization': { id: 'ConsentAnonOrg', ceiling: 'U', actions: ['access'] },
  'citizen|Patient': { id: 'ConsentAnonPatient', ceiling: 'U', actions: ['access'] },
  // The consent lists unrestricted and normal; a citizen's clearance is
  // unrestricted, so the ceiling stays there.
  'citizen|Practitioner': { id: 'ConsentAnonPractitioner', ceiling: 'U', actions: ['access'] },
  'healthcare provider|Organization': { id: 'ConsentClinicianOrg', ceiling: 'R', actions: ['access', 'correct'] },
  'healthcare provider|Patient': { id: 'ConsentClinicianPatient', ceiling: 'N', actions: ['access', 'correct'] },
  'patient|Patient': { id: 'ConsentPatientOwner', ceiling: 'N', actions: ['access'] },
  'system|Patient': { id: 'ConsentSystemPatient', ceiling: 'N', actions: ['access', 'correct'] }
};

const LABEL_DISPLAY = { U: 'unrestricted', L: 'low', M: 'moderate', N: 'normal', R: 'restricted', V: 'very restricted' };
const ACTION_DISPLAY = { access: 'Access', correct: 'Correct' };

function consentFor(id, role, code, resource, actions, ceiling) {
  return {
    resourceType: 'Consent',
    id: id,
    meta: { tag: [{ system: 'urn:honeycomb:access-policy', code: DEFAULT_PACK_NAME }] },
    status: 'active',
    scope: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/consentscope', code: 'patient-privacy', display: 'Privacy Consent' }] },
    category: [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v3-ActCode', code: 'IDSCL', display: 'information disclosure' }] }],
    provision: {
      type: 'deny',
      provision: [{
        type: 'permit',
        actor: [{ role: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v3-RoleClass', code: code, display: role }] } }],
        action: [{ coding: actions.map(function(action) {
          return { system: 'http://terminology.hl7.org/CodeSystem/consentaction', code: action, display: ACTION_DISPLAY[action] || action };
        }) }],
        securityLabel: [{ system: 'http://terminology.hl7.org/CodeSystem/v3-Confidentiality', code: ceiling, display: LABEL_DISPLAY[ceiling] }],
        class: [{ code: resource, display: resource }]
      }]
    }
  };
}

function buildDefaultConsents() {
  const consents = [];
  ROLES.forEach(function(row) {
    row.resources.forEach(function(resource) {
      const special = HAND_WRITTEN[row.role + '|' + resource];
      consents.push(consentFor(
        special ? special.id : 'AccessPolicy-' + row.slug + '-' + resource,
        row.role, row.code, resource,
        special ? special.actions : ['access'],
        special ? special.ceiling : row.ceiling
      ));
    });
  });
  return consents;
}

// The two grants that depend on how the server was started, not on policy.
function conditionalConsents(runtime) {
  const consents = [];
  if (runtime && runtime.noAuth === true) {
    NOAUTH_RESOURCES.forEach(function(resource) {
      consents.push(consentFor('AccessPolicy-noauth-' + resource, 'noauth', 'NOAUTH', resource, ['access'], 'V'));
    });
  }
  if (runtime && runtime.devAutoLogin === true) {
    DEV_USER_RESOURCES.forEach(function(resource) {
      consents.push(consentFor('AccessPolicy-devuser-' + resource, 'user', 'USER', resource, ['access'], 'N'));
    });
  }
  return consents;
}

module.exports = { DEFAULT_PACK_NAME, ROLES, HAND_WRITTEN, buildDefaultConsents, conditionalConsents };
