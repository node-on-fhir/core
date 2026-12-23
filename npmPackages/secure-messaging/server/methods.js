// packages/secure-messaging/server/methods.js

import { Meteor } from 'meteor/meteor';
import { check, Match } from 'meteor/check';
import { get, has } from 'lodash';
import { Random } from 'meteor/random';

// rpc-migration: Meteor.methods -> Meteor.ServerMethods.define (npmPackages
// exemplar — GLOBAL Meteor.ServerMethods). Names already dotted-canonical
// (secureMessaging.*), no renames/aliases. send/getInbox/markAsRead/getThread
// had `this.userId` guards -> requireAuth (default true) and phi: true (message
// content / inbox). verifyDirectAddress was guard-less (validates a Direct
// address + cert, no patient data) and checkSmtpRelay was guard-less (settings
// check returning a boolean, never leaks the relay) -> requireAuth: false, no PHI.
//
// CareCommons security assessment 2026-12-23, NF-13: markAsRead updated
// whatever Communication id the caller sent, and getThread had no caller
// binding at all. Both now act only on messages the caller is a party to, the
// same binding getInbox uses (partySelector below). Every method declares its
// access class; verifyDirectAddress and checkSmtpRelay now require sign-in
// (every route that calls them does).

function methodAccess() {
  const access = Meteor.MethodAccess;
  if (!access) {
    throw new Meteor.Error('not-authorized', 'Access control is not available on this server.');
  }
  return access;
}

// "This caller is a party to the message": they sent it, they are a named
// recipient, or it is filed under their own messages. Built only from the
// signed-in user's id.
function partySelector(userId) {
  if (typeof userId !== 'string' || userId.length === 0) {
    throw new Meteor.Error('not-authorized', 'You must be signed in.');
  }
  return {
    $or: [
      { 'sender.reference': `Practitioner/${userId}` },
      { 'recipient.reference': `Practitioner/${userId}` },
      { 'subject.reference': `Patient/${userId}` }
    ]
  };
}

function communicationsCollection() {
  const Communications = get(global, 'Collections.Communications');
  return (Communications && typeof Communications.find === 'function') ? Communications : null;
}

/**
 * Send a secure message (Direct or Patient Portal)
 */
Meteor.ServerMethods.define('secureMessaging.send', {
  description: 'Send a secure Direct or patient-portal message as a FHIR Communication resource',
  phi: true,
  allow: 'authenticated',
  positionalParams: ['messageData'],
  schemaObject: {
    type: 'object',
    properties: {
      messageData: {
        type: 'object',
        properties: {
          to: { type: 'string' },
          subject: { type: 'string' },
          body: { type: 'string' },
          type: { type: 'string', enum: ['direct', 'patient'] },
          encrypted: { type: 'boolean' },
          requestMDN: { type: 'boolean' },
          attachments: { type: 'array', items: { type: 'string' } },
          threadId: { type: 'string' }
        },
        required: ['to', 'subject', 'body', 'type']
      }
    },
    required: ['messageData']
  }
}, async function(params, context){
    const messageData = params.messageData || {};
    context.log.info('secureMessaging.send');

    // The message is stored: every field copied into it must be plain text.
    ['to', 'subject', 'body'].forEach(function(field) {
      if (typeof messageData[field] !== 'string' || messageData[field].length === 0) {
        throw new Meteor.Error('invalid-params', field + ' must be a non-empty string.');
      }
    });
    if (messageData.to.length > 320 || messageData.subject.length > 1000 || messageData.body.length > 1000000) {
      throw new Meteor.Error('invalid-params', 'The message is too long.');
    }
    if (!['direct', 'patient'].includes(messageData.type)) {
      throw new Meteor.Error('invalid-params', 'type must be "direct" or "patient".');
    }
    const attachments = messageData.attachments === undefined || messageData.attachments === null ? [] : messageData.attachments;
    if (!Array.isArray(attachments) || attachments.length > 20 || attachments.some(function(attachment) {
      return typeof attachment !== 'string' || attachment.length === 0 || attachment.length > 2000;
    })) {
      throw new Meteor.Error('invalid-params', 'attachments must be a list of at most 20 URLs.');
    }

    // Create FHIR Communication resource
    const communication = {
      resourceType: 'Communication',
      id: Random.id(),
      meta: {
        versionId: '1',
        lastUpdated: new Date().toISOString()
      },
      status: 'in-progress',
      category: [{
        coding: [{
          system: 'http://terminology.hl7.org/CodeSystem/communication-category',
          code: messageData.type === 'direct' ? 'notification' : 'instruction',
          display: messageData.type === 'direct' ? 'Direct Message' : 'Patient Portal Message'
        }]
      }],
      priority: 'routine',
      subject: {
        reference: `Patient/${context.userId}`,
        display: 'Current User'
      },
      topic: {
        text: messageData.subject
      },
      sent: new Date().toISOString(),
      recipient: [{
        display: messageData.to
      }],
      sender: {
        reference: `Practitioner/${context.userId}`
      },
      payload: [{
        contentString: messageData.body
      }]
    };
    
    // Add Direct-specific extensions
    if (messageData.type === 'direct') {
      communication.extension = communication.extension || [];
      communication.extension.push({
        url: 'http://hl7.org/fhir/StructureDefinition/communication-encrypted',
        valueBoolean: messageData.encrypted || true
      });
      
      if (messageData.requestMDN) {
        communication.extension.push({
          url: 'http://hl7.org/fhir/StructureDefinition/communication-mdn-requested',
          valueBoolean: true
        });
      }
    }
    
    // Handle attachments
    if (attachments.length > 0) {
      for (let attachment of attachments) {
        communication.payload.push({
          contentAttachment: {
            url: attachment,
            title: attachment.split('/').pop()
          }
        });
      }
    }
    
    // Store in Communications collection if available
    let communicationId;
    if (global.Collections?.Communications) {
      const Communications = await global.Collections.Communications;
      if (Communications && typeof Communications.insertAsync === 'function') {
        communicationId = await Communications.insertAsync(communication);
        context.log.debug('Created Communication', { communicationId });
      }
    } else {
      // Fallback if collection not available
      communicationId = communication.id;
    }
    
    // Create audit event for compliance
    await logMessageSend({
      userId: context.userId,
      messageId: communicationId,
      type: messageData.type,
      recipient: messageData.to,
      encrypted: messageData.encrypted,
      timestamp: new Date()
    });
    
    // If Direct message, initiate Direct protocol send
    if (messageData.type === 'direct') {
      Meteor.defer(() => {
        sendDirectMessage(communication, messageData);
      });
    }
    
    return {
      success: true,
      messageId: communicationId,
      status: 'sent'
    };
});

/**
 * Get message inbox
 */
Meteor.ServerMethods.define('secureMessaging.getInbox', {
  description: 'Return the current user\'s secure-messaging inbox (FHIR Communications), filtered by type/status',
  phi: true,
  allow: 'authenticated',
  positionalParams: ['options'],
  schemaObject: {
    type: 'object',
    properties: {
      options: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: ['all', 'direct', 'patient'] },
          status: { type: 'string', enum: ['all', 'unread', 'read', 'delivered'] },
          limit: { type: 'number' },
          offset: { type: 'number' }
        }
      }
    }
  }
}, async function(params, context){
    const options = params.options || {};
    context.log.info('secureMessaging.getInbox');

    const query = partySelector(context.userId);

    if (options.type === 'direct' || options.type === 'patient') {
      query['category.coding.code'] = options.type === 'direct' ? 'notification' : 'instruction';
    }

    // A status filter is a plain string or nothing; never a client object.
    if (typeof options.status === 'string' && options.status !== 'all' && /^[a-z-]{1,32}$/.test(options.status)) {
      query.status = options.status;
    }

    // Paging is clamped on the server; client numbers never reach Mongo as given.
    const limit = Number.isInteger(options.limit) && options.limit > 0 ? Math.min(options.limit, 200) : 50;
    const skip = Number.isInteger(options.offset) && options.offset > 0 ? Math.min(options.offset, 100000) : 0;
    
    if (global.Collections?.Communications) {
      const Communications = global.Collections.Communications;
      // Meteor v3: find() returns a cursor synchronously; fetchAsync() is the
      // async read. (The previous `findAsync` guard matched nothing — Meteor
      // collections have no findAsync — so this method always returned [].)
      if (Communications && typeof Communications.find === 'function') {
        const messages = await Communications.find(query, {
          sort: { sent: -1 },
          limit: limit,
          skip: skip
        }).fetchAsync();

        return messages;
      }
    }
    
    // Return sample data if collection not available
    return [];
});

/**
 * Mark message as read
 */
Meteor.ServerMethods.define('secureMessaging.markAsRead', {
  description: 'Mark a secure message as read and emit a Direct MDN when applicable',
  phi: true,
  allow: 'authenticated',
  positionalParams: ['messageId'],
  schemaObject: {
    type: 'object',
    properties: { messageId: { type: 'string' } },
    required: ['messageId']
  }
}, async function(params, context){
    const messageId = params.messageId;
    context.log.info('secureMessaging.markAsRead');

    methodAccess().assertPlainId(messageId, 'messageId');

    const Communications = communicationsCollection();
    if (!Communications) {
      context.log.warn('secureMessaging.markAsRead: Communications collection not available');
      throw new Meteor.Error('collection-not-found', 'Communications collection not available');
    }

    // Only a party to the message may mark it: the primary key AND the same
    // caller binding the inbox uses. Someone else's message is "not found".
    const ownMessage = { $and: [{ _id: messageId }, partySelector(context.userId)] };
    const message = await Communications.findOneAsync(ownMessage);
    if (!message) {
      throw new Meteor.Error('not-found', 'Message not found.');
    }

    await Communications.updateAsync(ownMessage, {
      $set: {
        status: 'completed',
        'extension': [{
          url: 'http://hl7.org/fhir/StructureDefinition/communication-read-timestamp',
          valueDateTime: new Date().toISOString()
        }]
      }
    });

    // Create read receipt if Direct message
    if (message?.category?.[0]?.coding?.[0]?.code === 'notification') {
      await sendMDN(message, 'displayed');
    }

    return { success: true };
});

/**
 * Verify Direct address certificate
 */
Meteor.ServerMethods.define('secureMessaging.verifyDirectAddress', {
  description: 'Validate a Direct address format and verify its X.509 certificate',
  // Validates a supplied Direct address format (the certificate check is a
  // demonstration stub); no patient data. Signed-in users only.
  allow: 'authenticated',
  phi: false,
  positionalParams: ['directAddress'],
  schemaObject: {
    type: 'object',
    properties: { directAddress: { type: 'string' } },
    required: ['directAddress']
  }
}, async function(params, context){
    const directAddress = params.directAddress;
    context.log.info('secureMessaging.verifyDirectAddress');

    if (typeof directAddress !== 'string' || directAddress.length > 320) {
      throw new Meteor.Error('invalid-address', 'Invalid Direct address format');
    }

    // Validate Direct address format
    const directPattern = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.direct\.[a-zA-Z]{2,}$/;
    if (!directPattern.test(directAddress)) {
      throw new Meteor.Error('invalid-address', 'Invalid Direct address format');
    }
    
    // In production, this would query certificate authorities
    // For demo, we'll simulate certificate verification
    const verified = await verifyX509Certificate(directAddress);
    
    return {
      address: directAddress,
      verified: verified,
      certificate: verified ? {
        subject: directAddress,
        issuer: 'Demo Certificate Authority',
        validFrom: new Date().toISOString(),
        validTo: new Date(Date.now() + 365*24*60*60*1000).toISOString(),
        algorithm: 'RSA-SHA256'
      } : null
    };
});

/**
 * Get message thread
 */
Meteor.ServerMethods.define('secureMessaging.getThread', {
  description: 'Return the messages (FHIR Communications) in a thread that the caller is a party to',
  phi: true,
  allow: 'authenticated',
  positionalParams: ['threadId'],
  schemaObject: {
    type: 'object',
    properties: { threadId: { type: 'string' } },
    required: ['threadId']
  }
}, async function(params, context){
    const threadId = params.threadId;
    context.log.info('secureMessaging.getThread');

    methodAccess().assertPlainId(threadId, 'threadId');

    const Communications = communicationsCollection();
    if (!Communications) {
      context.log.warn('secureMessaging.getThread: Communications collection not available');
      return [];
    }

    // Thread members the caller sent, received, or that are filed under their
    // own messages; never the rest of someone else's thread.
    return await Communications.find({
      $and: [
        { 'partOf.reference': `Communication/${threadId}` },
        partySelector(context.userId)
      ]
    }, {
      sort: { sent: 1 },
      limit: 200
    }).fetchAsync();
});

/**
 * Check whether the SMTP relay is configured (settings-gated check method).
 * Reads settings.private.email.smtp server-side only — never leaks the relay
 * to the client; returns just a boolean. Mirrors the relay logic in
 * imports/accounts/server/email-config.js.
 */
Meteor.ServerMethods.define('secureMessaging.checkSmtpRelay', {
  description: 'Report whether an SMTP relay is configured without leaking the relay settings',
  // Settings-gated check: returns only a boolean, never the relay settings.
  // Signed-in users only (the only caller is the signed-in messaging page).
  allow: 'authenticated'
}, async function(){
    const smtp = get(Meteor, 'settings.private.email.smtp', {});
    const host = get(smtp, 'host', '');
    const username = get(smtp, 'username', '');
    const password = get(smtp, 'password', '');
    const configured = !!process.env.MAIL_URL ||
      (!!host && !!username && username !== 'YOUR_SMTP_USERNAME' && !!password);
    return { configured: configured };
});

// Helper function to send Direct message via Direct protocol
async function sendDirectMessage(communication, messageData) {
  try {
    // In production, this would:
    // 1. Look up recipient's certificate from DNS/LDAP
    // 2. Encrypt message with S/MIME
    // 3. Send via SMTP with TLS
    // 4. Request MDN if configured
    
    console.log('Sending Direct message (simulated)'); // phi-audit: ok
    
    // Simulate Direct protocol send
    const result = {
      messageId: communication.id,
      status: 'sent',
      timestamp: new Date().toISOString(),
      encrypted: true,
      mdnRequested: messageData.requestMDN
    };
    
    return result;
  } catch (error) {
    console.error('Direct message send failed:', error);
    throw error;
  }
}

// Helper function to send Message Disposition Notification
async function sendMDN(message, disposition) {
  // Create MDN according to RFC 3798
  const mdn = {
    resourceType: 'Communication',
    id: Random.id(),
    meta: {
      profile: ['http://hl7.org/fhir/StructureDefinition/communication-mdn']
    },
    status: 'completed',
    category: [{
      coding: [{
        system: 'http://terminology.hl7.org/CodeSystem/communication-category',
        code: 'notification',
        display: 'Message Disposition Notification'
      }]
    }],
    inResponseTo: [{
      reference: `Communication/${message.id}`
    }],
    sent: new Date().toISOString(),
    payload: [{
      contentString: `MDN for message ${message.id}: ${disposition}`
    }],
    extension: [{
      url: 'http://hl7.org/fhir/StructureDefinition/mdn-disposition',
      valueCode: disposition // 'displayed', 'processed', 'failed', 'deleted'
    }]
  };
  
  console.log('MDN prepared (simulated send)'); // phi-audit: ok
  return mdn;
}

// Helper function to verify X.509 certificate
async function verifyX509Certificate(directAddress) {
  // In production, this would:
  // 1. Query DNS for CERT record
  // 2. Validate certificate chain
  // 3. Check revocation status (CRL/OCSP)
  // 4. Verify certificate matches address
  
  // For demo, return true for .direct.org addresses
  return directAddress.endsWith('.direct.org');
}

// Helper function to create audit events
async function logMessageSend(auditData) {
  const auditEvent = {
    resourceType: 'AuditEvent',
    type: {
      system: 'http://terminology.hl7.org/CodeSystem/audit-event-type',
      code: 'rest',
      display: 'Secure Messaging'
    },
    subtype: [{
      system: 'http://hl7.org/fhir/restful-interaction',
      code: auditData.type === 'direct' ? 'direct-send' : 'message-send',
      display: auditData.type === 'direct' ? 'Direct Message Sent' : 'Secure Message Sent'
    }],
    action: 'C', // Create
    recorded: auditData.timestamp.toISOString(),
    outcome: '0', // Success
    agent: [{
      who: {
        reference: `Practitioner/${auditData.userId}`
      },
      requestor: true
    }],
    source: {
      site: 'Honeycomb Secure Messaging',
      type: [{
        system: 'http://terminology.hl7.org/CodeSystem/security-source-type',
        code: '4',
        display: 'Application Server'
      }]
    },
    entity: [{
      what: {
        reference: `Communication/${auditData.messageId}`
      },
      type: {
        system: 'http://terminology.hl7.org/CodeSystem/audit-entity-type',
        code: '2',
        display: 'System Object'
      },
      detail: [{
        type: 'encrypted',
        valueString: String(auditData.encrypted)
      }, {
        type: 'recipient',
        valueString: auditData.recipient
      }]
    }]
  };
  
  if (global.Collections?.AuditEvents) {
    const AuditEvents = await global.Collections.AuditEvents;
    if (AuditEvents && typeof AuditEvents.insertAsync === 'function') {
      await AuditEvents.insertAsync(auditEvent);
      console.log('Logged message send audit event');
    }
  }
  
  return auditEvent;
}