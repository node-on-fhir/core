// /imports/api/AuditEvents/AuditEvents.js

import { Meteor } from 'meteor/meteor';
import { Mongo } from 'meteor/mongo';
import { get } from 'lodash';
import { Random } from 'meteor/random';

// Import the existing collection from the schema file
import { AuditEvents } from '../../lib/schemas/SimpleSchemas/AuditEvents';

// Re-export for other modules
export { AuditEvents };

import auditEventRulesModule from '../../../server/lib/auditEventRules.js';
const { resolveActor, normalizeAction, sanitizeAdditionalData, sanitizeEntities } = auditEventRulesModule;

// The audit trail records who touched which patient's data. Reading a stored
// event, and writing one by hand, is for administrators, the same rule the
// publications below apply. (auditEvents.log stays open: it is the sink.)
async function assertAuditAdministrator(userId, what) {
  const access = Meteor.PublicationAccess;
  const caller = access ? await access.resolvePublicationCaller(userId) : null;
  if (!caller || !caller.isAdministrator) {
    (Meteor.Logger ? Meteor.Logger.for('AuditEvents') : console).warn('Refused: audit events are for administrators', { what: what });
    throw new Meteor.Error('not-authorized', 'Only an administrator may ' + what + ' audit events');
  }
}

Meteor.ServerMethods.define('auditEvents.insert', {
  description: 'Create a new AuditEvent resource',
  schemaObject: { type: 'object' }   // arbitrary FHIR AuditEvent shape
}, async function(params, context){
  await assertAuditAdministrator(context.userId, 'create');
  const auditEventData = params;

  const cleanAuditEvent = {
    resourceType: 'AuditEvent',
    id: Random.id(),
    type: get(auditEventData, 'type', {
      system: 'http://hl7.org/fhir/audit-event-type',
      code: 'rest',
      display: 'RESTful Operation'
    }),
    subtype: get(auditEventData, 'subtype', []),
    action: get(auditEventData, 'action', 'R'),
    recorded: get(auditEventData, 'recorded', new Date().toISOString()),
    outcome: get(auditEventData, 'outcome', '0'),
    outcomeDesc: get(auditEventData, 'outcomeDesc', ''),
    agent: get(auditEventData, 'agent', [{
      who: {
        reference: `User/${context.userId}`,
        display: context.userId
      },
      requestor: true
    }]),
    source: get(auditEventData, 'source', {
      observer: {
        display: 'Honeycomb FHIR Server'
      }
    }),
    entity: get(auditEventData, 'entity', [])
  };

  cleanAuditEvent._id = cleanAuditEvent.id;

  context.log.info('Inserting audit event', { _id: cleanAuditEvent._id });
  const result = await AuditEvents.insertAsync(cleanAuditEvent);
  return result;
});

Meteor.ServerMethods.define('auditEvents.update', {
  description: 'Update an existing AuditEvent resource unless the audit trail is immutable',
  positionalParams: ['auditEventId', 'auditEventData'],
  schemaObject: {
    type: 'object',
    properties: {
      auditEventId: { type: 'string' },
      auditEventData: { type: 'object' }
    },
    required: ['auditEventId', 'auditEventData']
  }
}, async function(params, context){
  await assertAuditAdministrator(context.userId, 'edit');
  const auditEventId = params.auditEventId;
  const auditEventData = params.auditEventData;

  if (get(Meteor, 'settings.private.hipaa.audit.immutable', false)) {
    throw new Meteor.Error('feature-disabled',
      'AuditEvents are immutable (settings.private.hipaa.audit.immutable)');
  }

  const existing = await AuditEvents.findOneAsync({ _id: auditEventId });
  if (!existing) {
    throw new Meteor.Error('not-found', 'AuditEvent not found');
  }

  const updates = {
    type: get(auditEventData, 'type', existing.type),
    subtype: get(auditEventData, 'subtype', existing.subtype),
    action: get(auditEventData, 'action', existing.action),
    recorded: get(auditEventData, 'recorded', existing.recorded),
    outcome: get(auditEventData, 'outcome', existing.outcome),
    outcomeDesc: get(auditEventData, 'outcomeDesc', existing.outcomeDesc),
    agent: get(auditEventData, 'agent', existing.agent),
    source: get(auditEventData, 'source', existing.source),
    entity: get(auditEventData, 'entity', existing.entity)
  };

  context.log.info('Updating audit event', { auditEventId: auditEventId });
  const result = await AuditEvents.updateAsync(
    { _id: auditEventId },
    { $set: updates }
  );
  return result;
});

Meteor.ServerMethods.define('auditEvents.remove', {
  description: 'Delete an AuditEvent resource unless the audit trail is immutable',
  positionalParams: ['auditEventId'],
  schemaObject: {
    type: 'object',
    properties: {
      auditEventId: { type: 'string' }
    },
    required: ['auditEventId']
  }
}, async function(params, context){
  await assertAuditAdministrator(context.userId, 'remove');
  if (get(Meteor, 'settings.private.hipaa.audit.immutable', false)) {
    throw new Meteor.Error('feature-disabled',
      'AuditEvents are immutable (settings.private.hipaa.audit.immutable)');
  }

  context.log.info('Removing audit event', { auditEventId: params.auditEventId });
  const result = await AuditEvents.removeAsync({ _id: params.auditEventId });
  return result;
});

Meteor.ServerMethods.define('auditEvents.findOne', {
  description: 'Fetch a single AuditEvent resource by id',
  positionalParams: ['auditEventId'],
  schemaObject: {
    type: 'object',
    properties: {
      auditEventId: { type: 'string' }
    },
    required: ['auditEventId']
  }
  // Administrators only (security sweep 2026-12-22, M-6).
}, async function(params, context){
  await assertAuditAdministrator(context.userId, 'read');
  const auditEvent = await AuditEvents.findOneAsync({ _id: params.auditEventId });
  return auditEvent;
});

Meteor.ServerMethods.define('auditEvents.log', {
  description: 'Record an audit event describing a system or user action',
  // Public by design: the audit sink must accept events from unauthenticated
  // contexts (login attempts, anonymous access) and from server-side
  // orchestration. Security sweep 2026-12-22 (M-6): a caller cannot say who
  // acted or set server-owned fields (server/lib/auditEventRules.js), and
  // calls are limited per user, or per address when signed out.
  requireAuth: false,
  rateLimit: { calls: 120, intervalMs: 60000 },
  positionalParams: ['eventType', 'userId', 'recordId', 'message', 'additionalData'],
  schemaObject: {
    type: 'object',
    properties: {
      eventType: { type: 'string' }
    },
    required: ['eventType']
  }
}, async function(params, context){
  const eventType = params.eventType;
  const recordId = typeof params.recordId === 'string' ? params.recordId : null;
  const message = typeof params.message === 'string' ? params.message : null;
  const additionalData = get(params, 'additionalData', {});

  // Basic validation
  if (!eventType) {
    throw new Meteor.Error('missing-event-type', 'Event type is required');
  }

  // The actor is the signed-in caller. Only server code may name someone else.
  const actor = resolveActor({
    transport: context.transport,
    inProcess: context.inProcess === true,
    contextUserId: context.userId,
    claimedUserId: params.userId
  });
  const userId = actor.userId;
  if (actor.claimIgnored) {
    context.log.warn('Ignored the user id sent with an audit event; using the caller', { eventType: eventType, signedIn: Boolean(userId) });
  }

  // Build the audit event
  const auditEvent = {
    resourceType: 'AuditEvent',
    type: {
      system: 'http://hl7.org/fhir/audit-event-type',
      code: eventType,
      display: eventType
    },
    recorded: new Date().toISOString(),
    outcome: '0', // Success
    agent: [{
      who: userId ? {
        reference: `User/${userId}`,
        display: userId
      } : {
        display: actor.trusted ? 'System' : 'Anonymous'
      },
      requestor: true
    }],
    source: {
      observer: {
        display: 'Honeycomb FHIR Server'
      },
      type: [{
        system: 'http://hl7.org/fhir/security-source-type',
        code: '4',
        display: 'Application Server'
      }]
    }
  };

  // A caller that is not server code is recorded with its network address.
  if (!actor.trusted && context.ip) {
    auditEvent.agent[0].network = { address: String(context.ip), type: '2' };
  }

  // Add entity if recordId provided
  if (recordId) {
    auditEvent.entity = [{
      what: {
        reference: recordId
      },
      type: {
        system: 'http://hl7.org/fhir/audit-entity-type',
        code: '2',
        display: 'System Object'
      }
    }];
  }

  // Add any additional data
  if (message) {
    auditEvent.outcomeDesc = message;
  }

  // Extra data: a caller-supplied entity list and action, plus the allowed
  // extra fields. Server-owned fields (agent, source, recorded, type, ids) are
  // never taken from the caller.
  if (additionalData && typeof additionalData === 'object') {
    const entities = sanitizeEntities(additionalData.entity);
    if (entities && !auditEvent.entity) {
      auditEvent.entity = entities;
    }

    const action = normalizeAction(additionalData.action);
    if (action) {
      auditEvent.action = action;
    }

    const extra = sanitizeAdditionalData(additionalData);
    if (extra.dropped.length > 0) {
      context.log.warn('Dropped fields from an audit event', { eventType: eventType, dropped: extra.dropped, tooLarge: extra.tooLarge });
    }
    Object.assign(auditEvent, extra.fields);
  } else {
    context.log.debug('Audit event carries no additional data', { eventType: eventType });
  }

  // Insert the audit event
  try {
    const result = await AuditEvents.insertAsync(auditEvent);
    return result;
  } catch (error) {
    context.log.error('Error logging audit event', { message: error.message });
    throw new Meteor.Error('audit-log-failed',
      'Failed to log audit event: ' + (error.reason || error.message || 'unknown error'),
      error.details);
  }
});

Meteor.ServerMethods.define('auditEvents.logAccess', {
  description: 'Record an access audit event for a resource, attributed to the calling user',
  // Public by design (pre-migration behavior): access events must be
  // recordable for anonymous users as well as authenticated ones.
  requireAuth: false,
  rateLimit: { calls: 120, intervalMs: 60000 },
  positionalParams: ['resourceType', 'resourceId', 'action'],
  schemaObject: {
    type: 'object',
    properties: {
      resourceType: { type: 'string' },
      resourceId: { type: 'string' },
      action: { type: 'string' }
    },
    required: ['resourceType', 'resourceId']
  }
}, async function(params, context){
  const resourceType = params.resourceType;
  const resourceId = params.resourceId;
  const action = get(params, 'action', 'read');

  const userId = context.userId;
  const eventType = `${resourceType}-${action}`;
  const message = `User ${userId || 'anonymous'} performed ${action} on ${resourceType}/${resourceId}`;

  return await Meteor.ServerMethods.invoke('auditEvents.log', {
    eventType: eventType,
    userId: userId,
    recordId: `${resourceType}/${resourceId}`,
    message: message
  }, { userId: userId });
});

// Publications
if (Meteor.isServer) {
  // Security sweep 2026-12-22 (C-2): the audit trail records who touched
  // which patient's data, so it goes to administrators only. These two
  // publications used to send it to anyone signed in, and 'auditEvents' passed
  // the subscriber's own selector and options to Mongo.
  const AUDIT_EVENT_FILTERS = ['action', 'outcome', 'type.code', 'agent.who.reference', 'entity.what.reference', 'source.observer.reference'];
  const NEWEST_RECORDED_FIRST = { recorded: -1 };

  async function auditTrailReader(userId) {
    const access = Meteor.PublicationAccess;
    if (!access) {
      return null;
    }
    const caller = await access.resolvePublicationCaller(userId);
    return (caller && caller.isAdministrator) ? access : null;
  }

  // A few named equality filters (AUDIT_EVENT_FILTERS) and a limit of at most 100.
  Meteor.publish('auditEvents', async function(query, options) {
    const access = await auditTrailReader(this.userId);
    if (!access) {
      return this.ready();
    }
    return AuditEvents.find(access.rules.pickEqualityFilters(query, AUDIT_EVENT_FILTERS), {
      limit: access.rules.clampLimit(options && options.limit, 100, 100),
      sort: NEWEST_RECORDED_FIRST
    });
  });

  Meteor.publish('auditEvents.recent', async function(limit) {
    const access = await auditTrailReader(this.userId);
    if (!access) {
      return this.ready();
    }
    return AuditEvents.find({}, {
      limit: access.rules.clampLimit(limit, 50, 1000),
      sort: NEWEST_RECORDED_FIRST
    });
  });
}
