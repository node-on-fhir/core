// server/publications/communications.js
//
// Communication publications. Each one sends a patient account only messages
// about its own patient set or ones it sent or received; clinicians and
// administrators receive any (server/lib/communicationAccessRules.js, through
// server/publications/publicationAccess.js). They used to send any message to
// anyone signed in (security sweep 2026-12-22, C-2).

import { Meteor } from 'meteor/meteor';
import { check, Match } from 'meteor/check';
import moment from 'moment';
import { Communications } from '../../imports/lib/schemas/SimpleSchemas/Communications';
import { resolvePublicationCaller, communicationScopedSelector, findOptions } from './publicationAccess.js';

const log = (Meteor.Logger ? Meteor.Logger.for('communications') : console);
const NEWEST_SENT_FIRST = { sent: -1 };
const MAX_ALERT_HOURS = 24 * 90;

// The communications the caller may see (with limit)
Meteor.publish('communications', async function(limit) {
  const caller = await resolvePublicationCaller(this.userId);
  if (!caller) {
    return this.ready();
  }
  return Communications.find(communicationScopedSelector(caller), findOptions(limit, 100, NEWEST_SENT_FIRST));
});

// Communications by subject
Meteor.publish('communications.bySubject', async function(subjectReference, limit) {
  check(subjectReference, String);
  const caller = await resolvePublicationCaller(this.userId);
  if (!caller) {
    return this.ready();
  }
  return Communications.find(
    communicationScopedSelector(caller, { 'subject.reference': subjectReference }),
    findOptions(limit, 100, NEWEST_SENT_FIRST)
  );
});

// Communications by sender
Meteor.publish('communications.bySender', async function(senderReference, limit) {
  check(senderReference, String);
  const caller = await resolvePublicationCaller(this.userId);
  if (!caller) {
    return this.ready();
  }
  return Communications.find(
    communicationScopedSelector(caller, { 'sender.reference': senderReference }),
    findOptions(limit, 100, NEWEST_SENT_FIRST)
  );
});

// Communications by recipient.
// With no recipientReference, uses the caller's linked practitioner; a
// clinician with no linked practitioner sees the intervention approvals
// addressed to the Chief Medical Officer.
Meteor.publish('communications.byRecipient', async function(recipientReference, limit) {
  check(recipientReference, Match.Maybe(String));
  const caller = await resolvePublicationCaller(this.userId);
  if (!caller) {
    return this.ready();
  }

  const chiefMedicalOfficerApprovals = {
    'recipient.0.reference': 'Practitioner/chief-medical-officer',
    'category.0.coding.0.code': 'intervention-approval'
  };

  let reference = recipientReference;
  if (!reference && caller.practitionerId) {
    reference = `Practitioner/${caller.practitionerId}`;
  }

  let filter;
  if (reference) {
    filter = { $or: [{ 'recipient.0.reference': reference }, chiefMedicalOfficerApprovals] };
  } else if (caller.isClinician || caller.isAdministrator) {
    // The role comes from the account's roles; the browser-writable
    // profile.isPractitioner flag is no longer read here.
    filter = chiefMedicalOfficerApprovals;
  } else {
    log.debug('communications.byRecipient: no recipient and no linked practitioner');
    return this.ready();
  }

  return Communications.find(communicationScopedSelector(caller, filter), findOptions(limit, 100, { received: -1 }));
});

// Communications for a conversation
Meteor.publish('communications.conversation', async function(conversationId) {
  check(conversationId, String);
  const caller = await resolvePublicationCaller(this.userId);
  if (!caller) {
    return this.ready();
  }
  return Communications.find(
    communicationScopedSelector(caller, { 'partOf.identifier.value': conversationId }),
    findOptions(undefined, undefined, { received: 1 })
  );
});

// Communications by status
Meteor.publish('communications.byStatus', async function(status, limit) {
  check(status, String);
  const caller = await resolvePublicationCaller(this.userId);
  if (!caller) {
    return this.ready();
  }
  return Communications.find(communicationScopedSelector(caller, { status: status }), findOptions(limit, 100, NEWEST_SENT_FIRST));
});

// A single communication by ID, when the caller may see it
Meteor.publish('communication', async function(communicationId) {
  check(communicationId, String);
  const caller = await resolvePublicationCaller(this.userId);
  if (!caller) {
    return this.ready();
  }
  return Communications.find(communicationScopedSelector(caller, { _id: communicationId }), findOptions(1, 1));
});

// Recent communications (last 24 hours)
Meteor.publish('communications.recent', async function(limit) {
  const caller = await resolvePublicationCaller(this.userId);
  if (!caller) {
    return this.ready();
  }
  const twentyFourHoursAgo = moment().subtract(24, 'hours').toDate();
  const filter = {
    $or: [
      { sent: { $gte: twentyFourHoursAgo } },
      { received: { $gte: twentyFourHoursAgo } }
    ]
  };
  return Communications.find(communicationScopedSelector(caller, filter), findOptions(limit, 50, NEWEST_SENT_FIRST));
});

// Recent alert communications
Meteor.publish('communications.recentAlerts', async function(recipientReference, hoursBack) {
  check(recipientReference, Match.Maybe(String));
  const caller = await resolvePublicationCaller(this.userId);
  if (!caller) {
    return this.ready();
  }

  const requestedHours = Number(hoursBack);
  const hours = (Number.isFinite(requestedHours) && requestedHours > 0) ? Math.min(requestedHours, MAX_ALERT_HOURS) : 24;
  const cutoffDate = moment().subtract(hours, 'hours').toDate();

  const conditions = [
    {
      $or: [
        { sent: { $gte: cutoffDate } },
        { received: { $gte: cutoffDate } }
      ]
    },
    {
      $or: [
        { 'category.0.coding.0.code': 'alert' },
        { 'category.0.text': { $regex: 'alert', $options: 'i' } },
        { 'priority': 'urgent' },
        { 'priority': 'asap' },
        { 'priority': 'stat' }
      ]
    }
  ];
  // If recipient reference provided, filter by recipient
  if (recipientReference) {
    conditions.push({ 'recipient.0.reference': recipientReference });
  }

  return Communications.find(communicationScopedSelector(caller, { $and: conditions }), findOptions(50, 50, NEWEST_SENT_FIRST));
});
