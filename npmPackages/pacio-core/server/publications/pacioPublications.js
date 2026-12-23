// /packages/pacio-core/server/publications/pacioPublications.js
//
// Every publication here resolves the subscriber on the server and publishes
// only records about patients that subscriber may see (Meteor.MethodAccess
// patientScopedSelector: an administrator, and a clinician while
// practitionerFullAccess is on, see any patient; anyone else only their own
// patient set). Nothing a client sends is used as a Mongo selector or as find
// options: a subscription may pass plain-string ids / filter values and a
// numeric limit, and the selector is built here.
// (CareCommons security assessment 2026-12-23, NF-4.)

import { Meteor } from 'meteor/meteor';
import { check, Match } from 'meteor/check';
import { get } from 'lodash';
import { 
  PatientSyncStatus, 
  AdvanceDirectiveTemplates,
  GoalAchievements 
} from '../../lib/collections/PacioCollections';
import { Beds } from '../../lib/collections/BedsCollection';
import { mergeAdiSelector } from '../../lib/constants/AdiConstants';
import { createAdiAccessAuditEvent } from '../methods/adiProvenance';
import { publicationAccess, isClinicalStaff } from '../methodAccess.js';

const log = (Meteor.Logger ? Meteor.Logger.for('pacioPublications') : console);

// PACIO-local collections key the patient by a bare `patientId` field.
const PATIENT_ID_FIELD = { paths: ['patientId'] };

const TOC_COMPOSITION_TYPE_CODES = [
  'transition-of-care',
  'continuity-of-care-document',
  '18776-5',
  '34133-9',
  '18761-7',
  // Physician Discharge summary — seen in imported PACIO ToC bundles
  '11490-0'
];
const MEDICATION_LIST_CODES = ['medications', '10160-0', '29549-3'];

// Who is subscribing: { access, caller }, or null when nobody is signed in or
// the access helper is missing (the publication then publishes nothing).
async function resolveSubscriber(publication, publicationName) {
  if (!publication.userId) {
    return null;
  }
  const access = publicationAccess(publicationName);
  if (!access) {
    return null;
  }
  const caller = await access.resolveCaller(publication.userId);
  if (!caller) {
    log.debug('No caller resolved; publishing nothing', { publication: publicationName });
    return null;
  }
  return { access: access, caller: caller };
}

function collectionNamed(name) {
  return get(Meteor, ['Collections', name]) || get(global, ['Collections', name]) || null;
}

// Publish advance directives
Meteor.publish('pacio.advanceDirectives', async function(patientId, directiveId) {
  check(patientId, Match.Maybe(String));
  check(directiveId, Match.Maybe(String));

  const subscriber = await resolveSubscriber(this, 'pacio.advanceDirectives');
  if (!subscriber) {
    return this.ready();
  }

  // Advance directives live in the shared DocumentReferences collection,
  // distinguished by ADI profile / directive type codes
  const DocumentReferences = collectionNamed('DocumentReferences');
  if (!DocumentReferences) {
    return this.ready();
  }

  // A directive asked for by id is still limited to the caller's patients.
  const filter = directiveId ? { _id: directiveId } : {};
  const selector = subscriber.access.patientScopedSelector(
    subscriber.caller,
    directiveId ? undefined : (patientId || undefined),
    mergeAdiSelector(filter)
  );

  // Record who queried for ADI documents (fire-and-forget; audit failure
  // must never break the publication)
  try {
    createAdiAccessAuditEvent({
      subtype: 'search-type',
      userId: this.userId,
      documentReferenceId: directiveId,
      patientReference: patientId ? `Patient/${patientId}` : undefined
    }).catch(function(error) {
      console.error('[pacio.advanceDirectives] Access audit failed:', error);
    });
  } catch (error) {
    console.error('[pacio.advanceDirectives] Access audit failed:', error);
  }

  return DocumentReferences.find(selector, subscriber.access.findOptions(undefined, undefined, { date: -1 }));
});

// Publish compositions.
// First argument: a patient id (string), or a small filter object of plain
// strings: { patientId, status, typeCode }. It is never used as a selector.
// Second argument: { limit: Number } only.
Meteor.publish('pacio.compositions', async function(queryOrPatientId, options) {
  check(queryOrPatientId, Match.Maybe(Match.OneOf(String, {
    patientId: Match.Maybe(String),
    status: Match.Maybe(String),
    typeCode: Match.Maybe(String)
  })));
  check(options, Match.Maybe({ limit: Match.Maybe(Match.Integer) }));

  const subscriber = await resolveSubscriber(this, 'pacio.compositions');
  if (!subscriber) {
    return this.ready();
  }

  const Compositions = collectionNamed('Compositions');
  if (!Compositions) {
    return this.ready();
  }

  let patientId;
  const filter = {};
  if (typeof queryOrPatientId === 'string') {
    patientId = queryOrPatientId || undefined;
  } else if (queryOrPatientId) {
    patientId = queryOrPatientId.patientId || undefined;
    if (queryOrPatientId.status) {
      filter.status = queryOrPatientId.status;
    }
    if (queryOrPatientId.typeCode) {
      filter['type.coding.code'] = queryOrPatientId.typeCode;
    }
  }

  return Compositions.find(
    subscriber.access.patientScopedSelector(subscriber.caller, patientId, filter),
    subscriber.access.findOptions(get(options, 'limit'), 1000, { date: -1 })
  );
});

// Publish transition of care documents
Meteor.publish('pacio.transitionOfCare', async function(patientId, compositionId) {
  check(patientId, Match.Maybe(String));
  check(compositionId, Match.Maybe(String));

  const subscriber = await resolveSubscriber(this, 'pacio.transitionOfCare');
  if (!subscriber) {
    return this.ready();
  }

  const Compositions = collectionNamed('Compositions');
  if (!Compositions) {
    return this.ready();
  }

  const filter = { 'type.coding.code': { $in: TOC_COMPOSITION_TYPE_CODES } };
  if (compositionId) {
    filter._id = compositionId;
  }

  return Compositions.find(
    subscriber.access.patientScopedSelector(subscriber.caller, compositionId ? undefined : (patientId || undefined), filter),
    subscriber.access.findOptions(undefined, undefined, { date: -1 })
  );
});

// Publish medication lists
Meteor.publish('pacio.medicationLists', async function(patientId) {
  check(patientId, Match.Maybe(String));

  const subscriber = await resolveSubscriber(this, 'pacio.medicationLists');
  if (!subscriber) {
    return this.ready();
  }

  const Lists = collectionNamed('Lists');
  if (!Lists) {
    return this.ready();
  }

  return Lists.find(
    subscriber.access.patientScopedSelector(subscriber.caller, patientId || undefined, {
      'code.coding.code': { $in: MEDICATION_LIST_CODES }
    }),
    subscriber.access.findOptions(undefined, undefined, { date: -1 })
  );
});

// Publish enhanced goals with achievements
Meteor.publish('pacio.goalsWithAchievements', async function(patientId) {
  // Maybe: clients subscribe with Session.get('selectedPatientId'), which is
  // undefined until a patient is selected — a strict String check throws
  // "Match failed" into the server logs on every such render.
  check(patientId, Match.Maybe(String));

  if (!patientId) {
    return this.ready();
  }
  const subscriber = await resolveSubscriber(this, 'pacio.goalsWithAchievements');
  if (!subscriber) {
    return this.ready();
  }

  const Goals = collectionNamed('Goals');
  if (!Goals) {
    return this.ready();
  }

  const access = subscriber.access;
  return [
    Goals.find(access.patientScopedSelector(subscriber.caller, patientId), access.findOptions()),
    GoalAchievements.find(access.patientScopedSelector(subscriber.caller, patientId, {}, PATIENT_ID_FIELD), access.findOptions())
  ];
});

// One patient-scoped collection, optionally narrowed to one patient.
function publishPatientScoped(publicationName, collectionName, sort) {
  Meteor.publish(publicationName, async function(patientId) {
    check(patientId, Match.Maybe(String));

    const subscriber = await resolveSubscriber(this, publicationName);
    if (!subscriber) {
      return this.ready();
    }

    const collection = collectionNamed(collectionName);
    if (!collection) {
      return this.ready();
    }

    return collection.find(
      subscriber.access.patientScopedSelector(subscriber.caller, patientId || undefined),
      subscriber.access.findOptions(undefined, undefined, sort)
    );
  });
}

// Publish nutrition orders
publishPatientScoped('pacio.nutritionOrders', 'NutritionOrders', { dateTime: -1 });

// Publish service requests
publishPatientScoped('pacio.serviceRequests', 'ServiceRequests', { authoredOn: -1 });

// Publish document references
publishPatientScoped('pacio.documentReferences', 'DocumentReferences', { date: -1 });

// Publish related persons (emergency contacts / healthcare agents)
publishPatientScoped('pacio.relatedPersons', 'RelatedPersons', undefined);

// Publish consents (advance-directive care preferences)
publishPatientScoped('pacio.consents', 'Consents', { dateTime: -1 });

// Publish patients. Who sees which Patient records:
//   - an administrator, and a clinician while practitionerFullAccess is on:
//     any patient (optionally one by id, or a name / identifier search);
//   - a clinician while practitionerFullAccess is off: their own patient set,
//     the patients assigned to them (generalPractitioner) and records marked
//     unrestricted;
//   - anyone else: their own patient set only.
Meteor.publish('pacio.patients', async function(patientId, searchText) {
  check(patientId, Match.Maybe(String));
  check(searchText, Match.Maybe(String));

  const subscriber = await resolveSubscriber(this, 'pacio.patients');
  if (!subscriber) {
    return this.ready();
  }
  const access = subscriber.access;
  const caller = subscriber.caller;

  // Search text is matched as literal text, never as a pattern.
  let searchFilter = {};
  const trimmedSearch = typeof searchText === 'string' ? searchText.trim().slice(0, 100) : '';
  if (trimmedSearch.length > 0) {
    const searchRegex = new RegExp(access.escapeRegExp(trimmedSearch), 'i');
    searchFilter = {
      $or: [
        { 'name.text': searchRegex },
        { 'name.family': searchRegex },
        { 'name.given': searchRegex },
        { 'identifier.value': searchRegex }
      ]
    };
  }

  let selector;
  if (!caller.fullAccess && caller.isClinician) {
    // Assigned patients only.
    const reachable = [{ 'meta.security.display': 'unrestricted' }];
    const practitionerId = get(caller, 'practitionerId');
    if (typeof practitionerId === 'string' && practitionerId.length > 0) {
      reachable.push({ 'generalPractitioner.reference': `Practitioner/${practitionerId}` });
      reachable.push({ 'generalPractitioner.reference': { $regex: access.escapeRegExp(practitionerId) } });
    }
    const ownPatientIds = (caller.memberPatientIds || []).filter(function(id) { return typeof id === 'string' && id.length > 0; });
    if (ownPatientIds.length > 0) {
      reachable.push({ _id: { $in: ownPatientIds } });
      reachable.push({ id: { $in: ownPatientIds } });
    }
    const parts = [{ $or: reachable }];
    if (patientId) {
      // Membership in a one-element list on each field, ANDed with the
      // caller's reach above (same shape as the core's Patient-collection scope).
      parts.push({ $or: [{ _id: { $in: [patientId] } }, { id: { $in: [patientId] } }] });
    }
    if (Object.keys(searchFilter).length > 0) {
      parts.push(searchFilter);
    }
    selector = parts.length === 1 ? parts[0] : { $and: parts };
    log.debug('pacio.patients - clinician, assigned patients only');
  } else {
    selector = access.patientScopedSelector(caller, patientId || undefined, searchFilter, { patientCollection: true });
    log.debug('pacio.patients - scoped to caller', { fullAccess: caller.fullAccess === true });
  }

  const Patients = collectionNamed('Patients');
  if (!Patients) {
    console.warn('pacio.patients - Patients collection not found'); // phi-audit: ok
    return this.ready();
  }

  // Limit results for performance.
  // No sort: MongoDB parallel-array indexing issues with the FHIR name structure.
  return Patients.find(selector, access.findOptions(undefined, trimmedSearch ? 50 : 100));
});

// Publish patient sync status
Meteor.publish('pacio.patientSyncStatus', async function(patientId) {
  check(patientId, Match.Maybe(String));

  if (!patientId) {
    return this.ready();
  }
  const subscriber = await resolveSubscriber(this, 'pacio.patientSyncStatus');
  if (!subscriber) {
    return this.ready();
  }

  return PatientSyncStatus.find(
    subscriber.access.patientScopedSelector(subscriber.caller, patientId, {}, PATIENT_ID_FIELD),
    subscriber.access.findOptions()
  );
});

// Publish advance directive templates (blank forms; no patient data)
Meteor.publish('pacio.advanceDirectiveTemplates', function() {
  if (!this.userId) {
    return this.ready();
  }
  
  return AdvanceDirectiveTemplates.find({ isActive: true });
});

// Publish beds. A bed record carries the occupant's name, MRN and age, so the
// bed board is for clinicians and administrators; anyone else sees only a bed
// occupied by a patient in their own record set.
Meteor.publish('pacio.beds', async function(query = {}) {
  check(query, Match.Optional({
    status: Match.Optional(String),
    facilityId: Match.Optional(String),
    bedType: Match.Optional(String),
    ward: Match.Optional(String)
  }));

  const subscriber = await resolveSubscriber(this, 'pacio.beds');
  if (!subscriber) {
    return this.ready();
  }

  // Rebuilt field by field from the checked plain strings.
  const filter = {};
  ['status', 'facilityId', 'bedType', 'ward'].forEach(function(field) {
    const value = get(query, field);
    if (typeof value === 'string' && value.length > 0) {
      filter[field] = value;
    }
  });

  if (isClinicalStaff(subscriber.caller)) {
    return Beds.find(filter, subscriber.access.findOptions());
  }
  return Beds.find(
    subscriber.access.patientScopedSelector(subscriber.caller, undefined, filter, PATIENT_ID_FIELD),
    subscriber.access.findOptions()
  );
});

// Publish all PACIO resources for a patient
Meteor.publish('pacio.patientResources', async function(patientId) {
  // Maybe(String): clients subscribe with null before a patient is selected
  check(patientId, Match.Maybe(String));

  if (!patientId) {
    return this.ready();
  }
  const subscriber = await resolveSubscriber(this, 'pacio.patientResources');
  if (!subscriber) {
    return this.ready();
  }
  const access = subscriber.access;
  const caller = subscriber.caller;

  // The patient must be one this caller may see; a signed-in account is not enough.
  if (!access.canAccessPatient(caller, patientId)) {
    log.warn('pacio.patientResources refused: patient outside the caller\'s set', { userId: this.userId });
    return this.ready();
  }

  function scoped(filter) {
    return access.patientScopedSelector(caller, patientId, filter || {});
  }

  const Patients = collectionNamed('Patients');
  const Compositions = collectionNamed('Compositions');
  const Lists = collectionNamed('Lists');
  const Goals = collectionNamed('Goals');
  const NutritionOrders = collectionNamed('NutritionOrders');
  const ServiceRequests = collectionNamed('ServiceRequests');
  const DocumentReferences = collectionNamed('DocumentReferences');

  const publications = [];

  // Patient record itself
  if (Patients) {
    publications.push(Patients.find(
      access.patientScopedSelector(caller, patientId, {}, { patientCollection: true }),
      access.findOptions(undefined, 5)
    ));
  }

  // Advance Directives are DocumentReferences — covered by the
  // DocumentReferences cursor below (no separate collection)

  // Transition of Care documents
  if (Compositions) {
    publications.push(Compositions.find(scoped({
      'type.coding.code': { $in: ['transition-of-care', '18776-5', '34133-9', '18761-7', '11490-0'] }
    }), access.findOptions()));
  }

  // Medication Lists
  if (Lists) {
    publications.push(Lists.find(scoped({
      'code.coding.code': { $in: MEDICATION_LIST_CODES }
    }), access.findOptions()));
  }

  // Goals with achievements
  if (Goals) {
    publications.push(Goals.find(scoped(), access.findOptions()));
  }
  publications.push(GoalAchievements.find(
    access.patientScopedSelector(caller, patientId, {}, PATIENT_ID_FIELD),
    access.findOptions()
  ));

  // Nutrition Orders
  if (NutritionOrders) {
    publications.push(NutritionOrders.find(scoped(), access.findOptions()));
  }

  // Service Requests
  if (ServiceRequests) {
    publications.push(ServiceRequests.find(scoped(), access.findOptions()));
  }

  // Document References
  if (DocumentReferences) {
    publications.push(DocumentReferences.find(scoped(), access.findOptions()));
  }

  // Sync Status
  publications.push(PatientSyncStatus.find(
    access.patientScopedSelector(caller, patientId, {}, PATIENT_ID_FIELD),
    access.findOptions()
  ));

  return publications;
});

// Publish TOC DocumentReferences (filtered by TOC profile)
Meteor.publish('pacio.tocDocumentReferences', async function(patientId) {
  check(patientId, Match.Maybe(String));

  const subscriber = await resolveSubscriber(this, 'pacio.tocDocumentReferences');
  if (!subscriber) {
    return this.ready();
  }

  const DocumentReferences = collectionNamed('DocumentReferences');
  if (!DocumentReferences) {
    return this.ready();
  }

  return DocumentReferences.find(
    subscriber.access.patientScopedSelector(subscriber.caller, patientId || undefined, {
      'meta.profile': 'http://hl7.org/fhir/us/pacio-toc/StructureDefinition/TOC-DocumentReference'
    }),
    subscriber.access.findOptions(undefined, undefined, { date: -1 })
  );
});

// Publish PFE QuestionnaireResponses (filtered by PFE profile)
Meteor.publish('pacio.pfeAssessments', async function(patientId) {
  check(patientId, Match.Maybe(String));

  const subscriber = await resolveSubscriber(this, 'pacio.pfeAssessments');
  if (!subscriber) {
    return this.ready();
  }

  const QuestionnaireResponses = collectionNamed('QuestionnaireResponses');
  if (!QuestionnaireResponses) {
    return this.ready();
  }

  return QuestionnaireResponses.find(
    subscriber.access.patientScopedSelector(subscriber.caller, patientId || undefined, {
      'meta.profile': 'http://hl7.org/fhir/us/pacio-pfe/StructureDefinition/pfe-questionnaire-response'
    }),
    subscriber.access.findOptions(undefined, undefined, { authored: -1 })
  );
});

// Publish recent updates across all PACIO resources (each limited to the
// patients the caller may see)
Meteor.publish('pacio.recentUpdates', async function(limit = 10) {
  check(limit, Match.Integer);

  const subscriber = await resolveSubscriber(this, 'pacio.recentUpdates');
  if (!subscriber) {
    return this.ready();
  }
  const access = subscriber.access;
  const caller = subscriber.caller;

  // This would ideally use a unified activity log
  // For now, return recent items from each collection
  const perCollection = Math.max(1, Math.floor(Math.min(Math.max(limit, 1), 100) / 4));

  function scoped(filter) {
    return access.patientScopedSelector(caller, undefined, filter || {});
  }

  const DocumentReferences = collectionNamed('DocumentReferences');
  const Compositions = collectionNamed('Compositions');
  const Goals = collectionNamed('Goals');
  const NutritionOrders = collectionNamed('NutritionOrders');

  const cursors = [];

  if (DocumentReferences) {
    // Advance directives (ADI DocumentReferences)
    cursors.push(DocumentReferences.find(scoped(mergeAdiSelector({})), access.findOptions(perCollection, perCollection, { 'meta.lastUpdated': -1 })));
  } else {
    console.warn('[pacio.recentUpdates] DocumentReferences collection not available');
  }

  if (Compositions) {
    cursors.push(Compositions.find(scoped({
      'type.coding.code': { $in: ['transition-of-care', '18776-5'] }
    }), access.findOptions(perCollection, perCollection, { date: -1 })));
  } else {
    console.warn('[pacio.recentUpdates] Compositions collection not available');
  }

  if (Goals) {
    cursors.push(Goals.find(scoped(), access.findOptions(perCollection, perCollection, { startDate: -1 })));
  } else {
    console.warn('[pacio.recentUpdates] Goals collection not available');
  }

  if (NutritionOrders) {
    cursors.push(NutritionOrders.find(scoped(), access.findOptions(perCollection, perCollection, { dateTime: -1 })));
  } else {
    console.warn('[pacio.recentUpdates] NutritionOrders collection not available');
  }

  return cursors;
});
