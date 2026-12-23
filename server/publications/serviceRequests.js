// server/publications/serviceRequests.js
//
// ServiceRequest publications. Each one sends a patient account only the
// requests about its own patient set; clinicians and administrators receive
// any patient's (server/publications/publicationAccess.js). They used to send
// any request to anyone signed in (security sweep 2026-12-22, C-2).

import { Meteor } from 'meteor/meteor';
import { check, Match } from 'meteor/check';
import { ServiceRequests } from '../../imports/lib/schemas/SimpleSchemas/ServiceRequests';
import { resolvePublicationCaller, patientScopedSelector, findOptions } from './publicationAccess.js';

const log = (Meteor.Logger ? Meteor.Logger.for('serviceRequests') : console);
const NEWEST_FIRST = { authoredOn: -1 };

// The service requests the caller may see (with limit)
Meteor.publish('serviceRequests', async function(limit) {
  const caller = await resolvePublicationCaller(this.userId);
  if (!caller) {
    return this.ready();
  }
  return ServiceRequests.find(patientScopedSelector(caller), findOptions(limit, 100, NEWEST_FIRST));
});

// Active interventions (non-approval ServiceRequests) the caller may see
Meteor.publish('serviceRequests.activeInterventions', async function(practitionerId, limit) {
  check(practitionerId, Match.Maybe(String));
  const caller = await resolvePublicationCaller(this.userId);
  if (!caller) {
    return this.ready();
  }
  // These are the initial intervention requests, NOT approval requests
  const filter = {
    status: { $in: ['active', 'on-hold'] },
    $or: [
      { 'category.0.coding.0.code': { $ne: 'intervention-approval' } },
      { 'category': { $exists: false } }
    ]
  };
  log.debug('Publishing active interventions', { fullAccess: caller.fullAccess });
  return ServiceRequests.find(patientScopedSelector(caller, null, filter), findOptions(limit, 20, NEWEST_FIRST));
});

// The service requests of one patient, when the caller may see that patient
Meteor.publish('serviceRequests.byPatient', async function(patientId, limit) {
  const caller = await resolvePublicationCaller(this.userId);
  if (!caller || typeof patientId !== 'string' || patientId.length === 0) {
    return this.ready();
  }
  return ServiceRequests.find(patientScopedSelector(caller, patientId), findOptions(limit, 100, NEWEST_FIRST));
});

// Service requests by status, among those the caller may see
Meteor.publish('serviceRequests.byStatus', async function(status, limit) {
  check(status, String);
  const caller = await resolvePublicationCaller(this.userId);
  if (!caller) {
    return this.ready();
  }
  return ServiceRequests.find(patientScopedSelector(caller, null, { status: status }), findOptions(limit, 100, NEWEST_FIRST));
});

// A single service request by ID, when the caller may see it
Meteor.publish('serviceRequest', async function(serviceRequestId) {
  check(serviceRequestId, String);
  const caller = await resolvePublicationCaller(this.userId);
  if (!caller) {
    return this.ready();
  }
  return ServiceRequests.find(patientScopedSelector(caller, null, { _id: serviceRequestId }), findOptions(1, 1));
});

// Intervention approval requests, optionally for one approver, among those
// the caller may see
Meteor.publish('serviceRequests.approvalRequests', async function(approverId, limit) {
  check(approverId, Match.Maybe(String));
  const caller = await resolvePublicationCaller(this.userId);
  if (!caller) {
    return this.ready();
  }
  const filter = {
    'category.0.coding.0.code': 'intervention-approval',
    status: { $in: ['active', 'on-hold'] }
  };
  // If approver ID provided, filter by performer (the approver)
  if (approverId) {
    filter['performer.reference'] = `Practitioner/${approverId}`;
  }
  return ServiceRequests.find(patientScopedSelector(caller, null, filter), findOptions(limit, 100, NEWEST_FIRST));
});
