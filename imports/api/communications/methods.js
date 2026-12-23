// imports/api/communications/methods.js
//
// Server methods for Communication records. Every method here goes through
// the ServerMethods pipeline (sign-in required by default) and then applies
// the read/write rules in server/lib/communicationAccessRules.js: a patient
// account reaches only messages about its own patient records or ones it sent
// or received; clinicians and administrators reach any.
//
// Security sweep 2026-12-22, finding C-1: communications.insert / update /
// removeById / get / search used to be ValidatedMethods registered straight
// onto DDP with no sign-in or ownership check, and search passed the client's
// selector and options to Mongo.

import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';
import moment from 'moment';
import { Communications } from '../../lib/schemas/SimpleSchemas/Communications';
import { resolvePatientSet } from '../../lib/resolvePatientSet.js';
import communicationAccessRules from '/server/lib/communicationAccessRules.js';

const {
  hasFullAccess,
  mayReadCommunication,
  mayWriteCommunication,
  scopeQuery,
  pickWritableFields,
  isValidStatus,
  buildSearchFilter,
  clampLimit
} = communicationAccessRules;

const SEARCH_LIMIT = 100;
const CONVERSATION_LIMIT = 500;
const ALERT_LIMIT = 50;
const MAX_ALERT_HOURS = 24 * 90;

// Who is calling, for the access rules: roles from the user document, the
// account's patient set, and the practitioner-full-access setting.
async function resolveCaller(userId) {
  const user = await Meteor.users.findOneAsync({ _id: userId }, { fields: { roles: 1, practitionerId: 1 } });
  if (!user) {
    throw new Meteor.Error('not-authorized', 'You must be signed in');
  }
  const patientSet = await resolvePatientSet(userId);
  return {
    userId: userId,
    roles: get(user, 'roles', []),
    practitionerId: get(user, 'practitionerId'),
    memberPatientIds: get(patientSet, 'memberPatientIds', []),
    practitionerFullAccess: get(Meteor, 'settings.private.accessControl.practitionerFullAccess', true)
  };
}

// One answer for "no such record" and "not yours", so a caller cannot use
// these methods to learn which ids exist.
function notFound() {
  return new Meteor.Error('communication-not-found', 'Communication not found');
}

// sent / received arrive as strings from the form; store them as Dates. A
// value that does not parse is dropped rather than stored.
function convertDate(value) {
  if (value instanceof Date) {
    return isNaN(value.getTime()) ? undefined : value;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = moment(value);
    return parsed.isValid() ? parsed.toDate() : undefined;
  }
  return undefined;
}

function convertCommunicationDates(document) {
  ['sent', 'received'].forEach(function(field) {
    if (Object.prototype.hasOwnProperty.call(document, field)) {
      const converted = convertDate(document[field]);
      if (converted === undefined) {
        delete document[field];
      } else {
        document[field] = converted;
      }
    }
  });
  return document;
}

// An intervention-approval message goes to the Chief Medical Officer named in
// server settings, whatever recipient the client sent.
function chiefMedicalOfficer() {
  return get(Meteor.settings, 'private.pacio.chiefMedicalOfficer', {
    reference: 'Practitioner/chief-medical-officer',
    display: 'Chief Medical Officer'
  });
}

function isInterventionApproval(document) {
  return get(document, 'category[0].coding[0].code') === 'intervention-approval';
}

// Build the record to store from what the client sent: writable Communication
// elements only, dates converted, resourceType and the test flag set here.
function buildNewCommunication(input) {
  const document = convertCommunicationDates(pickWritableFields(input));
  if (!isValidStatus(document.status)) {
    throw new Meteor.Error('validation-failed', 'Communication status is missing or not a valid status');
  }
  document.resourceType = 'Communication';
  document.test = process.env.NODE_ENV === 'test';
  return document;
}

async function fetchScoped(filter, options, caller) {
  return await Communications.find(scopeQuery(filter, caller), options).fetchAsync();
}

if (Meteor.isServer) {
  Meteor.ServerMethods.define('communications.insert', {
    // Internally bound by communicationAccessRules (mayWriteCommunication),
    // which permits a patient account to file messages about its own record —
    // so 'authenticated', not 'clinician', preserves that.
    allow: 'authenticated',
    description: 'Create a Communication. A patient account may only file messages about its own patient record.',
    phi: true,
    schemaObject: {
      type: 'object',
      properties: {
        document: { type: 'object' }
      },
      required: ['document']
    }
  }, async function(params, context){
    const caller = await resolveCaller(context.userId);
    const document = buildNewCommunication(params.document);

    if (isInterventionApproval(document) && get(document, 'recipient[0].reference') === 'Practitioner/chief-medical-officer') {
      document.recipient = [chiefMedicalOfficer()];
    }

    if (!mayWriteCommunication(document, caller)) {
      context.log.warn('communications.insert refused', { userId: context.userId });
      throw new Meteor.Error('not-authorized', 'You may only create messages about your own patient record');
    }

    const result = await Communications.insertAsync(document);
    context.log.info('Communication created', { _id: result });
    return result;
  });

  Meteor.ServerMethods.define('communications.update', {
    allow: 'authenticated',   // bound internally by mayWriteCommunication (patient self-access preserved)
    description: 'Update fields of a Communication the caller may write.',
    phi: true,
    schemaObject: {
      type: 'object',
      properties: {
        _id: { type: 'string' },
        update: { type: 'object' }
      },
      required: ['_id', 'update']
    }
  }, async function(params, context){
    const caller = await resolveCaller(context.userId);
    const existing = await Communications.findOneAsync({ _id: params._id });
    if (!existing || !mayWriteCommunication(existing, caller)) {
      throw notFound();
    }

    const changes = convertCommunicationDates(pickWritableFields(params.update));
    if (Object.prototype.hasOwnProperty.call(changes, 'status') && !isValidStatus(changes.status)) {
      throw new Meteor.Error('validation-failed', 'Communication status is not a valid status');
    }
    if (Object.keys(changes).length === 0) {
      context.log.debug('communications.update: nothing to change', { _id: params._id });
      return 0;
    }

    // The record as it would be after the change must still be one the caller
    // may write: a message cannot be edited onto another patient's chart.
    const resulting = Object.assign({}, existing, changes);
    if (!mayWriteCommunication(resulting, caller)) {
      context.log.warn('communications.update refused: change would move the record out of reach', { userId: context.userId, _id: params._id });
      throw new Meteor.Error('not-authorized', 'You may only file messages about your own patient record');
    }

    return await Communications.updateAsync({ _id: params._id }, { $set: changes });
  });

  Meteor.ServerMethods.define('communications.removeById', {
    allow: 'authenticated',   // bound internally by mayWriteCommunication (patient self-access preserved)
    description: 'Delete a Communication the caller may write.',
    phi: true,
    schemaObject: {
      type: 'object',
      properties: {
        _id: { type: 'string' }
      },
      required: ['_id']
    }
  }, async function(params, context){
    const caller = await resolveCaller(context.userId);
    const existing = await Communications.findOneAsync({ _id: params._id });
    if (!existing || !mayWriteCommunication(existing, caller)) {
      throw notFound();
    }

    const result = await Communications.removeAsync({ _id: params._id });
    context.log.info('Communication removed', { _id: params._id });
    return result;
  });

  Meteor.ServerMethods.define('communications.get', {
    allow: 'authenticated',   // bound internally by mayReadCommunication (patient self-access preserved)
    description: 'Fetch one Communication the caller may read.',
    phi: true,
    schemaObject: {
      type: 'object',
      properties: {
        _id: { type: 'string' }
      },
      required: ['_id']
    }
  }, async function(params, context){
    const caller = await resolveCaller(context.userId);
    const communication = await Communications.findOneAsync({ _id: params._id });
    if (!communication || !mayReadCommunication(communication, caller)) {
      throw notFound();
    }
    return communication;
  });

  Meteor.ServerMethods.define('communications.search', {
    allow: 'authenticated',   // bound internally by scopeQuery/buildSearchFilter (patient self-access preserved)
    description: 'Search the Communications the caller may read by status, category, subject, sender or recipient (newest first, at most 100).',
    phi: true,
    schemaObject: {
      type: 'object',
      properties: {
        status: { type: 'string' },
        category: { type: 'string' },
        subject: { type: 'string' },
        sender: { type: 'string' },
        recipient: { type: 'string' },
        limit: { type: 'number' }
      }
    }
  }, async function(params, context){
    const caller = await resolveCaller(context.userId);
    return await fetchScoped(buildSearchFilter(params), {
      sort: { sent: -1 },
      limit: clampLimit(get(params, 'limit'), SEARCH_LIMIT, SEARCH_LIMIT)
    }, caller);
  });

  Meteor.ServerMethods.define('communications.createInterventionApproval', {
    allow: 'authenticated',   // bound internally by mayWriteCommunication (patient self-access preserved)
    description: 'Create an intervention-approval Communication addressed to the Chief Medical Officer',
    aliases: ['createInterventionApprovalCommunication'],
    phi: true,
    schemaObject: { type: 'object' }   // a FHIR Communication; only its writable elements are stored
  }, async function(params, context){
    const caller = await resolveCaller(context.userId);
    const document = buildNewCommunication(params);

    if (isInterventionApproval(document)) {
      document.recipient = [chiefMedicalOfficer()];
    } else {
      context.log.debug('communications.createInterventionApproval: not an intervention-approval category, recipient left as sent');
    }

    if (!mayWriteCommunication(document, caller)) {
      context.log.warn('communications.createInterventionApproval refused', { userId: context.userId });
      throw new Meteor.Error('not-authorized', 'You may only create messages about your own patient record');
    }

    const result = await Communications.insertAsync(document);
    context.log.info('Communication created', { _id: result });
    return result;
  });

  Meteor.ServerMethods.define('communications.testChiefMedicalOfficerSettings', {
    allow: 'clinician',   // internal hasFullAccess(caller) gate already limits to clinicians/admins
    description: 'Return the configured Chief Medical Officer reference from server settings (clinicians and administrators)'
  }, async function(params, context){
    const caller = await resolveCaller(context.userId);
    if (!hasFullAccess(caller)) {
      throw new Meteor.Error('not-authorized', 'Only clinicians and administrators may read this setting');
    }
    return get(Meteor.settings, 'private.pacio.chiefMedicalOfficer');
  });

  Meteor.ServerMethods.define('communications.countByStatus', {
    allow: 'authenticated',   // bound internally by scopeQuery (patient self-access preserved)
    description: 'Count the Communications the caller may read, optionally filtered by status',
    positionalParams: ['status'],
    schemaObject: {
      type: 'object',
      properties: {
        status: { type: 'string' }
      }
    }
  }, async function(params, context){
    const caller = await resolveCaller(context.userId);
    const filter = params.status ? { status: params.status } : {};
    return await Communications.find(scopeQuery(filter, caller)).countAsync();
  });

  Meteor.ServerMethods.define('communications.findBySender', {
    allow: 'authenticated',   // bound internally by scopeQuery (patient self-access preserved)
    description: 'Find the Communications the caller may read that were sent by a given sender reference',
    phi: true,
    positionalParams: ['senderReference'],
    schemaObject: {
      type: 'object',
      properties: {
        senderReference: { type: 'string' }
      },
      required: ['senderReference']
    }
  }, async function(params, context){
    const caller = await resolveCaller(context.userId);
    return await fetchScoped({ 'sender.reference': params.senderReference }, { sort: { sent: -1 }, limit: SEARCH_LIMIT }, caller);
  });

  Meteor.ServerMethods.define('communications.findByRecipient', {
    allow: 'authenticated',   // bound internally by scopeQuery (patient self-access preserved)
    description: 'Find the Communications the caller may read that were received by a given recipient reference',
    phi: true,
    positionalParams: ['recipientReference'],
    schemaObject: {
      type: 'object',
      properties: {
        recipientReference: { type: 'string' }
      },
      required: ['recipientReference']
    }
  }, async function(params, context){
    const caller = await resolveCaller(context.userId);
    return await fetchScoped({ 'recipient.reference': params.recipientReference }, { sort: { received: -1 }, limit: SEARCH_LIMIT }, caller);
  });

  Meteor.ServerMethods.define('communications.findBySubject', {
    allow: 'authenticated',   // bound internally by scopeQuery (patient self-access preserved)
    description: 'Find the Communications the caller may read about a given subject reference',
    phi: true,
    positionalParams: ['subjectReference'],
    schemaObject: {
      type: 'object',
      properties: {
        subjectReference: { type: 'string' }
      },
      required: ['subjectReference']
    }
  }, async function(params, context){
    const caller = await resolveCaller(context.userId);
    return await fetchScoped({ 'subject.reference': params.subjectReference }, { sort: { sent: -1 }, limit: SEARCH_LIMIT }, caller);
  });

  Meteor.ServerMethods.define('communications.findConversation', {
    allow: 'authenticated',   // bound internally by scopeQuery (patient self-access preserved)
    description: 'Fetch the Communications the caller may read that belong to a conversation, sorted by receipt time',
    phi: true,
    positionalParams: ['conversationId', 'sortOrder'],
    schemaObject: {
      type: 'object',
      properties: {
        conversationId: { type: 'string' },
        sortOrder: { type: 'number' }
      },
      required: ['conversationId']
    }
  }, async function(params, context){
    const caller = await resolveCaller(context.userId);
    const sortOrder = get(params, 'sortOrder') === 1 ? 1 : -1;
    return await fetchScoped({ 'partOf.identifier.value': params.conversationId }, {
      sort: { received: sortOrder },
      limit: CONVERSATION_LIMIT
    }, caller);
  });

  Meteor.ServerMethods.define('communications.getRecentAlerts', {
    allow: 'authenticated',   // bound internally by scopeQuery (patient self-access preserved)
    description: 'Find recent alert or urgent Communications the caller may read, within a lookback window',
    phi: true,
    positionalParams: ['recipientReference', 'hoursBack'],
    schemaObject: {
      type: 'object',
      properties: {
        recipientReference: { type: ['string', 'null'] },
        hoursBack: { type: 'number' }
      }
    }
  }, async function(params, context){
    const caller = await resolveCaller(context.userId);
    const requestedHours = Number(get(params, 'hoursBack', 24));
    const hoursBack = (Number.isFinite(requestedHours) && requestedHours > 0) ? Math.min(requestedHours, MAX_ALERT_HOURS) : 24;
    const cutoffDate = moment().subtract(hoursBack, 'hours').toDate();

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
    if (typeof params.recipientReference === 'string' && params.recipientReference.length > 0) {
      conditions.push({ 'recipient.reference': params.recipientReference });
    }

    const recentAlerts = await fetchScoped({ $and: conditions }, { sort: { sent: -1 }, limit: ALERT_LIMIT }, caller);
    context.log.debug('Recent alerts found', { count: recentAlerts.length });
    return recentAlerts;
  });
}
