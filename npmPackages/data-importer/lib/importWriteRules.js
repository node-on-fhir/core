// npmPackages/data-importer/lib/importWriteRules.js
//
// Pure rules for what an import may write and where a relay may send
// (CareCommons security assessment 2026-12-23, NF-6):
//
//   - a document headed for a Mongo `$set` may not carry an operator key or a
//     dotted top-level key (either would change what the update does);
//   - a relay destination must be http(s) and may never be a cloud metadata
//     address, in any deployment. Loopback and private targets are allowed
//     here: developers relay to servers on their own machine. A production
//     deployment additionally goes through the host's safeFetch.
//
// Dependency-free CommonJS so `node --test` can load it from a bare checkout
// (see lib/importWriteRules.test.mjs).

// The first key that makes a document unsafe to hand to `$set`, or null.
// Top level: a key starting with `$` or containing `.`. Nested: a key starting
// with `$` at any depth.
function findUnsafeKey(value, depth) {
  const level = typeof depth === 'number' ? depth : 0;
  if (level > 40) {
    return '(nested too deeply)';
  }
  if (value === null || typeof value !== 'object' || value instanceof Date) {
    return null;
  }
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) {
      const found = findUnsafeKey(value[index], level + 1);
      if (found) {
        return found;
      }
    }
    return null;
  }
  const keys = Object.keys(value);
  for (let index = 0; index < keys.length; index++) {
    const key = keys[index];
    if (key.charAt(0) === '$') {
      return key;
    }
    if (level === 0 && key.indexOf('.') !== -1) {
      return key;
    }
    const found = findUnsafeKey(value[key], level + 1);
    if (found) {
      return found;
    }
  }
  return null;
}

const METADATA_HOSTNAMES = [
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  'instance-data',
  'instance-data.ec2.internal'
];

// IPv6 metadata endpoints, compared after expansion to 8 groups.
const METADATA_IPV6 = [
  'fd00:ec2:0:0:0:0:0:254'
];

function expandIpv6(address) {
  let text = String(address).toLowerCase().replace(/^\[|\]$/g, '');
  const zone = text.indexOf('%');
  if (zone !== -1) {
    text = text.slice(0, zone);
  }
  if (text.indexOf(':') === -1) {
    return null;
  }
  // A dotted IPv4 tail (::ffff:169.254.169.254) becomes two hex groups.
  const tail = text.match(/(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (tail) {
    const high = ((Number(tail[1]) << 8) | Number(tail[2])).toString(16);
    const low = ((Number(tail[3]) << 8) | Number(tail[4])).toString(16);
    text = text.slice(0, text.length - tail[0].length) + high + ':' + low;
  }
  const halves = text.split('::');
  if (halves.length > 2) {
    return null;
  }
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 0) {
    return null;
  }
  const groups = head.concat(new Array(halves.length === 2 ? missing : 0).fill('0'), rest);
  return groups.map(function(group) {
    return (parseInt(group, 16) || 0).toString(16);
  });
}

function isLinkLocalIpv4(a, b) {
  return a === 169 && b === 254;
}

// Whether a hostname or IP address is a cloud metadata endpoint. The whole
// IPv4 link-local block (169.254.0.0/16) is treated as one: 169.254.169.254
// (AWS, GCP, Azure, OpenStack), 169.254.170.2 (ECS task credentials) and the
// rest have no use as a FHIR relay target.
function isMetadataAddress(host) {
  if (typeof host !== 'string' || host.length === 0) {
    return false;
  }
  const name = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (METADATA_HOSTNAMES.indexOf(name) !== -1) {
    return true;
  }
  const dotted = name.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (dotted) {
    const a = Number(dotted[1]);
    const b = Number(dotted[2]);
    if (isLinkLocalIpv4(a, b)) {
      return true;
    }
    // Alibaba Cloud metadata service
    return name === '100.100.100.200';
  }
  const groups = expandIpv6(name);
  if (groups) {
    if (METADATA_IPV6.indexOf(groups.join(':')) !== -1) {
      return true;
    }
    // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible (::a.b.c.d) forms
    const leadingZero = groups.slice(0, 5).every(function(group) { return group === '0'; });
    if (leadingZero && (groups[5] === 'ffff' || groups[5] === '0')) {
      const high = parseInt(groups[6], 16);
      const low = parseInt(groups[7], 16);
      const a = high >> 8;
      const b = high & 255;
      if (isLinkLocalIpv4(a, b)) {
        return true;
      }
      if (a === 100 && b === 100 && (low >> 8) === 100 && (low & 255) === 200) {
        return true;
      }
    }
    // fe80::/10 link-local
    const first = parseInt(groups[0], 16);
    if ((first & 0xffc0) === 0xfe80) {
      return true;
    }
  }
  return false;
}

// Whether a relay may be sent to `rawUrl`, judged from the URL alone.
// Returns { ok, reason, hostname, origin }.
function checkRelayTarget(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.length > 2048) {
    return { ok: false, reason: 'the relay endpoint must be a URL' };
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch (parseError) {
    return { ok: false, reason: 'the relay endpoint is not a valid URL' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'the relay endpoint must use http or https' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'the relay endpoint may not carry credentials' };
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (isMetadataAddress(hostname)) {
    return { ok: false, reason: 'the relay endpoint is a cloud metadata address', hostname: hostname };
  }
  return { ok: true, hostname: hostname, origin: parsed.protocol + '//' + parsed.host };
}

// FHIR resource type names (R4, plus the R4B / R5 names this app stores). The
// importer picks a collection from the uploaded resourceType, and the host's
// collection registry also holds collections that are not FHIR resources at
// all. A non-clinician's import may write FHIR resource types only.
const FHIR_RESOURCE_TYPES = [
  'Account', 'ActivityDefinition', 'AdverseEvent', 'AllergyIntolerance', 'Appointment', 'AppointmentResponse',
  'AuditEvent', 'Basic', 'Binary', 'BiologicallyDerivedProduct', 'BodyStructure', 'Bundle', 'CapabilityStatement',
  'CarePlan', 'CareTeam', 'CatalogEntry', 'ChargeItem', 'ChargeItemDefinition', 'Claim', 'ClaimResponse',
  'ClinicalImpression', 'CodeSystem', 'Communication', 'CommunicationRequest', 'CompartmentDefinition',
  'Composition', 'ConceptMap', 'Condition', 'Consent', 'Contract', 'Coverage', 'CoverageEligibilityRequest',
  'CoverageEligibilityResponse', 'DetectedIssue', 'Device', 'DeviceDefinition', 'DeviceMetric',
  'DeviceRequest', 'DeviceUseStatement', 'DiagnosticReport', 'DocumentManifest', 'DocumentReference',
  'EffectEvidenceSynthesis', 'Encounter', 'Endpoint', 'EnrollmentRequest', 'EnrollmentResponse',
  'EpisodeOfCare', 'EventDefinition', 'Evidence', 'EvidenceVariable', 'ExampleScenario', 'ExplanationOfBenefit',
  'FamilyMemberHistory', 'Flag', 'Goal', 'GraphDefinition', 'Group', 'GuidanceResponse', 'HealthcareService',
  'ImagingStudy', 'Immunization', 'ImmunizationEvaluation', 'ImmunizationRecommendation', 'ImplementationGuide',
  'InsurancePlan', 'Invoice', 'Library', 'Linkage', 'List', 'Location', 'Measure', 'MeasureReport',
  'Media', 'Medication', 'MedicationAdministration', 'MedicationDispense', 'MedicationKnowledge',
  'MedicationRequest', 'MedicationStatement', 'MedicinalProduct', 'MedicinalProductAuthorization',
  'MedicinalProductContraindication', 'MedicinalProductIndication', 'MedicinalProductIngredient',
  'MedicinalProductInteraction', 'MedicinalProductManufactured', 'MedicinalProductPackaged',
  'MedicinalProductPharmaceutical', 'MedicinalProductUndesirableEffect', 'MessageDefinition',
  'MessageHeader', 'MolecularSequence', 'NamingSystem', 'NutritionOrder', 'Observation', 'ObservationDefinition',
  'OperationDefinition', 'OperationOutcome', 'Organization', 'OrganizationAffiliation', 'Parameters',
  'Patient', 'PaymentNotice', 'PaymentReconciliation', 'Person', 'PlanDefinition', 'Practitioner',
  'PractitionerRole', 'Procedure', 'Provenance', 'Questionnaire', 'QuestionnaireResponse', 'RelatedPerson',
  'RequestGroup', 'ResearchDefinition', 'ResearchElementDefinition', 'ResearchStudy', 'ResearchSubject',
  'RiskAssessment', 'RiskEvidenceSynthesis', 'Schedule', 'SearchParameter', 'ServiceRequest',
  'Slot', 'Specimen', 'SpecimenDefinition', 'StructureDefinition', 'StructureMap', 'Subscription',
  'Substance', 'SubstanceNucleicAcid', 'SubstancePolymer', 'SubstanceProtein', 'SubstanceReferenceInformation',
  'SubstanceSourceMaterial', 'SubstanceSpecification', 'SupplyDelivery', 'SupplyRequest', 'Task',
  'TerminologyCapabilities', 'TestReport', 'TestScript', 'ValueSet', 'VerificationResult', 'VisionPrescription',
  'ActorDefinition', 'AdministrableProductDefinition', 'ArtifactAssessment', 'BiologicallyDerivedProductDispense',
  'Citation', 'ClinicalUseDefinition', 'ConditionDefinition', 'DeviceAssociation', 'DeviceDispense',
  'DeviceUsage', 'EncounterHistory', 'EvidenceReport', 'FormularyItem', 'GenomicStudy', 'ImagingSelection',
  'Ingredient', 'InventoryItem', 'InventoryReport', 'ManufacturedItemDefinition', 'MedicinalProductDefinition',
  'NutritionIntake', 'NutritionProduct', 'PackagedProductDefinition', 'Permission', 'RegulatedAuthorization',
  'Requirements', 'RequestOrchestration', 'SubscriptionStatus', 'SubscriptionTopic', 'SubstanceDefinition',
  'TestPlan', 'Transport'
];

function isFhirResourceType(resourceType) {
  return typeof resourceType === 'string' && FHIR_RESOURCE_TYPES.indexOf(resourceType) !== -1;
}

// Names that map onto the server's own collections (OAuth client
// registrations, the import-run registry that says who created which Patient,
// connected-source credentials, server state). Only an administrator's import
// may write these; clinicians keep every other type, FHIR or app-defined.
const SERVER_COLLECTION_TYPES = ['OAuthClient', 'ImportRun', 'ConnectedSource', 'ServerStat', 'ServerConfiguration', 'User'];

function isServerCollectionType(resourceType) {
  return SERVER_COLLECTION_TYPES.indexOf(resourceType) !== -1;
}

// Resource types a non-clinician's import may not write at all: the audit
// trail is the server's own record.
const SERVER_OWNED_RESOURCE_TYPES = ['AuditEvent'];

function isServerOwnedResourceType(resourceType) {
  return SERVER_OWNED_RESOURCE_TYPES.indexOf(resourceType) !== -1;
}

module.exports = {
  FHIR_RESOURCE_TYPES,
  isFhirResourceType,
  isServerCollectionType,
  isServerOwnedResourceType,
  findUnsafeKey,
  isMetadataAddress,
  checkRelayTarget
};
