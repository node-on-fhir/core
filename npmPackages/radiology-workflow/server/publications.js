// npmPackages/radiology-workflow/server/publications.js

import { Meteor } from 'meteor/meteor';
import { check, Match } from 'meteor/check';
import { get } from 'lodash';

import { ImagingStudies } from '/imports/lib/schemas/SimpleSchemas/ImagingStudies';
import { DiagnosticReports } from '/imports/lib/schemas/SimpleSchemas/DiagnosticReports';
import { DocumentReferences } from '/imports/lib/schemas/SimpleSchemas/DocumentReferences';
import { ServiceRequests } from '/imports/lib/schemas/SimpleSchemas/ServiceRequests';

// =============================================================================
// RADIOLOGY WORKFLOW PUBLICATIONS
// =============================================================================
// These publications provide DDP access to radiology-related FHIR collections.
// Each requires a clinician or administrator account.
// =============================================================================

const log = (Meteor.Logger ? Meteor.Logger.for('radiology-publications') : console);

// The filter keys the radiology pages subscribe with. A client query is
// rebuilt from these with plain string values; nothing else it sends reaches
// Mongo (CareCommons security assessment 2026-12-23: the publications used to
// pass the subscriber's own query and sort straight to find()).
const FILTER_KEYS = ['_id', 'status', 'subject.reference', 'category.coding.code', 'encounter.reference', 'basedOn.reference', 'imagingStudy.reference'];

function filterFromClient(query) {
  const filter = {};
  FILTER_KEYS.forEach(function(key) {
    const value = get(query, [key]);
    if (typeof value === 'string' && value.length > 0 && value.length <= 256) {
      filter[key] = value;
    }
  });
  return filter;
}

// Publish one radiology collection to a clinician or administrator, limited to
// the patients that caller may reach (every patient while
// settings.private.accessControl.practitionerFullAccess is on).
async function publishForStaff(subscription, name, collection, query, options, sort) {
  if (!subscription.userId) {
    log.debug(name + ': no userId, publishing nothing');
    return subscription.ready();
  }
  const access = Meteor.MethodAccess;
  if (!access) {
    log.error(name + ': access control is not available on this server, publishing nothing');
    return subscription.ready();
  }
  const caller = await access.resolveCaller(subscription.userId);
  if (!caller || !(caller.isClinician || caller.isAdministrator)) {
    log.debug(name + ': caller is not a clinician or administrator, publishing nothing');
    return subscription.ready();
  }
  const selector = access.patientScopedSelector(caller, undefined, filterFromClient(query));
  return collection.find(selector, access.findOptions(get(options, 'limit'), undefined, sort));
}

// -----------------------------------------------------------------------------
// radiology.ImagingStudies
// -----------------------------------------------------------------------------

Meteor.publish('radiology.ImagingStudies', async function(query = {}, options = {}) {
  check(query, Match.Maybe(Object));
  check(options, Match.Maybe(Object));

  return await publishForStaff(this, 'radiology.ImagingStudies', ImagingStudies, query, options, { started: -1 });
});

// -----------------------------------------------------------------------------
// radiology.DiagnosticReports
// -----------------------------------------------------------------------------

Meteor.publish('radiology.DiagnosticReports', async function(query = {}, options = {}) {
  check(query, Match.Maybe(Object));
  check(options, Match.Maybe(Object));

  return await publishForStaff(this, 'radiology.DiagnosticReports', DiagnosticReports, query, options, { issued: -1 });
});

// -----------------------------------------------------------------------------
// radiology.DocumentReferences
// -----------------------------------------------------------------------------

Meteor.publish('radiology.DocumentReferences', async function(query = {}, options = {}) {
  check(query, Match.Maybe(Object));
  check(options, Match.Maybe(Object));

  return await publishForStaff(this, 'radiology.DocumentReferences', DocumentReferences, query, options, { date: -1 });
});

// -----------------------------------------------------------------------------
// radiology.ServiceRequests
// -----------------------------------------------------------------------------

Meteor.publish('radiology.ServiceRequests', async function(query = {}, options = {}) {
  check(query, Match.Maybe(Object));
  check(options, Match.Maybe(Object));

  return await publishForStaff(this, 'radiology.ServiceRequests', ServiceRequests, query, options, { authoredOn: -1 });
});

console.log('[radiology-workflow] Publications registered');
