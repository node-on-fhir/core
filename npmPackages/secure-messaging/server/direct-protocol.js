// packages/secure-messaging/server/direct-protocol.js
//
// Inbound Direct webhook routes (/direct/receive, /direct/mdn).
//
// CareCommons security assessment 2026-12-23 (L-cluster): both routes answered
// anyone, and the sender "verification" was a substring test on the From
// header. Now (rules in lib/directInbound.js):
//
//   - the routes answer 404 unless Meteor.settings.private.secureMessaging
//     .direct.enabled is true (default off);
//   - every request must present the deployment's inbound secret
//     (settings.private.secureMessaging.direct.inboundSecret, at least 16
//     characters) as `Authorization: Bearer <secret>`; with the feature on and
//     no secret configured the routes answer 503;
//   - a sender is accepted only when the domain of its parsed address is, or
//     is under, a domain listed in settings.private.secureMessaging.direct
//     .trustedDomains (no built-in list, so nothing is trusted by default).
//
// What this is NOT: Direct trust. A production Direct integration receives
// mail through a HISP / Security-and-Trust Agent, which validates the S/MIME
// signature and certificate chain against a trust bundle (for example the
// DirectTrust accredited bundle), checks revocation, decrypts with the
// organisation's private key, and then hands the message to the EHR edge over
// one of the ONC edge protocols (XDR / SOAP over mutually authenticated TLS,
// or SMTP with STARTTLS and SASL), or over a vendor webhook authenticated with
// mutual TLS, an HMAC-signed payload, or an OAuth 2.0 client-credentials
// token. The shared secret here stands in for that channel authentication;
// the S/MIME parsing, decryption and certificate checks below are still
// demonstration code.

import { Meteor } from 'meteor/meteor';
import { WebApp } from 'meteor/webapp';
import { Random } from 'meteor/random';
import { get } from 'lodash';
import crypto from 'crypto';
import {
  decideInbound, isTrustedSender, parseRawMessage, parseDispositionNotification
} from '../lib/directInbound.js';

const log = (Meteor.Logger ? Meteor.Logger.for('secure-messaging') : console);

const MAX_BODY_BYTES = 10 * 1024 * 1024;
const MESSAGE_ID_EXTENSION = 'http://hl7.org/fhir/StructureDefinition/direct-message-id';

function respond(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

// Whether the request presented the configured inbound secret. Compared as
// digests so the comparison takes the same time whatever was sent.
function presentedSecretMatches(req, configuredSecret) {
  if (typeof configuredSecret !== 'string' || configuredSecret.length === 0) {
    return false;
  }
  const header = String(get(req, 'headers.authorization', ''));
  if (!header.startsWith('Bearer ')) {
    return false;
  }
  const presented = crypto.createHash('sha256').update(header.slice(7).trim()).digest();
  const expected = crypto.createHash('sha256').update(configuredSecret).digest();
  return crypto.timingSafeEqual(presented, expected);
}

// Settings gate + channel authentication for both routes. Answers the request
// itself and returns null when it is refused.
function admitInbound(req, res, route) {
  if (req.method !== 'POST') {
    respond(res, 405, { error: 'Method not allowed' });
    return null;
  }
  const directSettings = get(Meteor, 'settings.private.secureMessaging.direct', {});
  const decision = decideInbound(directSettings, presentedSecretMatches(req, get(directSettings, 'inboundSecret')));
  if (decision.status !== 200) {
    if (decision.status === 401) {
      res.setHeader('WWW-Authenticate', 'Bearer');
    }
    if (decision.status !== 404) {
      log.warn('inbound Direct request refused', { route: route, status: decision.status });
    }
    respond(res, decision.status, { error: decision.message });
    return null;
  }
  return decision;
}

// The raw request body as text (a body parser may or may not have run).
function readRawBody(req) {
  if (typeof req.body === 'string') {
    return Promise.resolve(req.body);
  }
  if (Buffer.isBuffer(req.body)) {
    return Promise.resolve(req.body.toString('utf8'));
  }
  return new Promise(function(resolve, reject) {
    const chunks = [];
    let size = 0;
    req.on('data', function(chunk) {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', function() { resolve(Buffer.concat(chunks).toString('utf8')); });
    req.on('error', reject);
  });
}

async function auditInbound(details) {
  const access = Meteor.MethodAccess;
  if (!access) {
    log.error('inbound Direct event not audited: Meteor.MethodAccess is not available');
    return;
  }
  await access.audit({ userId: null, ip: details.ip }, {
    method: details.method,
    action: details.action,
    resourceType: 'Communication',
    resourceId: details.resourceId,
    success: details.success,
    description: details.description
  });
}

export const DirectProtocol = {
  /**
   * Initialize Direct messaging endpoints. The routes are always mounted and
   * decide per request from settings, so they answer 404 until an operator
   * turns the Direct feature on.
   */
  initialize() {
    WebApp.connectHandlers.use('/direct/receive', this.handleIncomingDirect.bind(this));
    WebApp.connectHandlers.use('/direct/mdn', this.handleMDN.bind(this));
    log.info('Direct inbound routes mounted', {
      enabled: get(Meteor, 'settings.private.secureMessaging.direct.enabled') === true
    });
  },

  /**
   * Handle incoming Direct message via webhook
   */
  async handleIncomingDirect(req, res) {
    const admitted = admitInbound(req, res, '/direct/receive');
    if (!admitted) {
      return;
    }
    const ip = get(req, 'socket.remoteAddress');

    try {
      // Parse S/MIME message
      const message = await this.parseSMIME(await readRawBody(req));

      // The sender's domain must be on the deployment's allowlist
      if (!isTrustedSender(message.from, admitted.trustedDomains)) {
        log.warn('inbound Direct message refused: sender domain is not on the allowlist');
        await auditInbound({ method: 'secureMessaging.direct.receive', action: 'create', success: false, ip: ip, description: 'Inbound Direct message refused: sender domain not trusted' });
        respond(res, 403, { error: 'Sender is not trusted' });
        return;
      }

      // Decrypt message if encrypted
      let content = message.content;
      if (message.encrypted) {
        content = await this.decryptMessage(message.content);
      }

      // Create FHIR Communication resource
      const communication = {
        resourceType: 'Communication',
        id: Random.id(),
        meta: {
          source: 'direct-protocol',
          profile: ['http://hl7.org/fhir/StructureDefinition/direct-communication']
        },
        status: 'completed',
        category: [{
          coding: [{
            system: 'http://terminology.hl7.org/CodeSystem/communication-category',
            code: 'notification',
            display: 'Direct Message'
          }]
        }],
        sent: new Date().toISOString(),
        received: new Date().toISOString(),
        sender: {
          display: message.from
        },
        recipient: [{
          display: message.to
        }],
        topic: {
          text: message.subject
        },
        payload: [{
          contentString: content
        }],
        extension: [{
          url: MESSAGE_ID_EXTENSION,
          valueString: message.messageId
        }, {
          url: 'http://hl7.org/fhir/StructureDefinition/direct-encrypted',
          valueBoolean: message.encrypted
        }]
      };
      const sentDate = message.date ? new Date(message.date) : null;
      if (sentDate && !Number.isNaN(sentDate.getTime())) {
        communication.sent = sentDate.toISOString();
      }

      // Store message
      const storedId = await this.storeIncomingMessage(communication);
      await auditInbound({ method: 'secureMessaging.direct.receive', action: 'create', resourceId: storedId, ip: ip, description: 'Inbound Direct message stored' });

      // Send MDN if requested
      if (message.mdnRequested) {
        await this.sendMDN(message, 'processed');
      }

      respond(res, 200, { success: true, messageId: communication.id });

    } catch (error) {
      log.error('Error processing inbound Direct message', { message: error.message });
      respond(res, 500, { error: 'Failed to process message' });
    }
  },

  /**
   * Handle MDN receipt
   */
  async handleMDN(req, res) {
    const admitted = admitInbound(req, res, '/direct/mdn');
    if (!admitted) {
      return;
    }

    try {
      const mdn = await this.parseMDN(await readRawBody(req));

      // A notification that names no message must not become a selector: a
      // null here used to match a Communication with no such extension.
      if (typeof mdn.originalMessageId !== 'string' || mdn.originalMessageId.length === 0) {
        respond(res, 400, { error: 'Original-Message-ID is required' });
        return;
      }

      // Update original message status
      const Communications = get(global, 'Collections.Communications');
      if (!Communications) {
        log.error('MDN not applied: Communications collection not available');
        respond(res, 500, { error: 'Failed to process notification' });
        return;
      }
      const updated = await Communications.updateAsync(
        { extension: { $elemMatch: { url: MESSAGE_ID_EXTENSION, valueString: mdn.originalMessageId } } },
        {
          $set: {
            status: mdn.disposition === 'displayed' ? 'completed' : 'in-progress'
          },
          $push: {
            extension: {
              url: 'http://hl7.org/fhir/StructureDefinition/mdn-received',
              valueDateTime: new Date().toISOString()
            }
          }
        }
      );
      await auditInbound({ method: 'secureMessaging.direct.mdn', action: 'update', ip: get(req, 'socket.remoteAddress'), success: updated > 0, description: updated > 0 ? 'Disposition notification applied' : 'Disposition notification matched no message' });

      res.writeHead(200);
      res.end();

    } catch (error) {
      log.error('Error processing MDN', { message: error.message });
      res.writeHead(500);
      res.end();
    }
  },

  /**
   * Parse S/MIME message
   */
  async parseSMIME(rawMessage) {
    // In production, use a proper S/MIME library
    // For demonstration, parse basic structure
    const parsed = parseRawMessage(rawMessage);
    const headers = parsed.headers;
    const header = function(name) {
      return typeof headers[name] === 'string' ? headers[name].slice(0, 1000) : undefined;
    };

    return {
      messageId: header('message-id'),
      from: header('from'),
      to: header('to'),
      subject: header('subject'),
      date: header('date'),
      encrypted: (header('content-type') || '').includes('pkcs7-mime'),
      mdnRequested: header('disposition-notification-to') !== undefined,
      content: parsed.body
    };
  },

  /**
   * Parse MDN
   */
  async parseMDN(rawMDN) {
    // Parse RFC 3798 MDN format
    return parseDispositionNotification(rawMDN);
  },

  /**
   * Whether a sender address is on the deployment's allowlist
   * (settings.private.secureMessaging.direct.trustedDomains). This is a domain
   * check on the parsed address, not certificate verification.
   */
  async verifySenderCertificate(senderAddress) {
    return isTrustedSender(senderAddress, get(Meteor, 'settings.private.secureMessaging.direct.trustedDomains', []));
  },

  /**
   * Decrypt S/MIME encrypted message
   */
  async decryptMessage(encryptedContent) {
    // In production, use private key to decrypt
    // For demonstration, return as-is
    log.debug('Decrypting message (simulated)');
    return encryptedContent;
  },

  /**
   * Encrypt message with recipient's public key
   */
  async encryptMessage(content, recipientCert) {
    // In production, use recipient's public key to encrypt
    // For demonstration, return marked as encrypted
    console.log('Encrypting message (simulated)');
    return `[ENCRYPTED:${content}]`;
  },

  /**
   * Store incoming message
   */
  async storeIncomingMessage(communication) {
    if (global.Collections?.Communications) {
      const Communications = await global.Collections.Communications;
      if (Communications && typeof Communications.insertAsync === 'function') {
        const id = await Communications.insertAsync(communication);
        log.info('Stored incoming Direct message', { id: id });
        return id;
      }
    }
    return communication.id;
  },

  /**
   * Send MDN for received message
   */
  async sendMDN(originalMessage, disposition) {
    const mdn = {
      'Message-ID': `<${Random.id()}@${get(Meteor, 'settings.public.directDomain') || 'direct.local'}>`,
      'From': originalMessage.to,
      'To': originalMessage.from,
      'Subject': `Disposition Notification for ${originalMessage.subject}`,
      'Date': new Date().toUTCString(),
      'Content-Type': 'multipart/report; report-type=disposition-notification',
      'Original-Message-ID': originalMessage.messageId,
      'Disposition': `automatic-action/MDN-sent-automatically; ${disposition}`
    };
    
    log.debug('MDN prepared (simulated send)', { disposition: disposition });

    // In production, send via SMTP
    // For demonstration, log the MDN
    return mdn;
  },

  /**
   * Look up recipient certificate from DNS
   */
  async lookupCertificate(directAddress) {
    // In production:
    // 1. Query DNS CERT record for domain
    // 2. Query LDAP if configured
    // 3. Check local certificate store
    
    console.log('Looking up certificate for:', directAddress);
    
    // For demonstration, return mock certificate
    return {
      subject: directAddress,
      publicKey: 'mock-public-key',
      validFrom: new Date(),
      validTo: new Date(Date.now() + 365*24*60*60*1000)
    };
  }
};

// Initialize on startup
Meteor.startup(() => {
  DirectProtocol.initialize();
});