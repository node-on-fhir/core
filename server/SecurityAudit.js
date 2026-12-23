// server/SecurityAudit.js
//
// Writes the server's own security events to the audit trail: OAuth client
// registration, the token lifecycle, and each credential presented to the FHIR
// API (security sweep 2026-12-22, M-3). These used to go to the application
// log only.
//
// Not every deployment keeps an audit trail, so nothing is written unless
// settings.private.modules.AuditEvents is set (server/lib/auditEventRules.js).
// A token, code or secret is never passed in: callers send ids and fixed text.

import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';

import { AuditEvents } from '/imports/lib/schemas/SimpleSchemas/AuditEvents';
import auditEventRules from '/server/lib/auditEventRules.js';
import rpcRateLimiter from '/imports/lib/rpcRateLimiter.js';
import LoggerModule from '/imports/lib/Logger.js';

const log = LoggerModule.Logger.for('SecurityAudit');

let announced = false;

export const SecurityAudit = {
  enabled() {
    const enabled = auditEventRules.securityAuditEnabled(Meteor.settings);
    if (!announced) {
      announced = true;
      log.info(enabled
        ? 'Security audit events are on (settings.private.modules.AuditEvents)'
        : 'Security audit events are off; set settings.private.modules.AuditEvents to record them');
    }
    return enabled;
  },

  // The address a request came from. X-Forwarded-For counts only for the
  // proxies declared in HTTP_FORWARDED_COUNT (imports/lib/rpcRateLimiter.js).
  clientAddress(req) {
    return rpcRateLimiter.resolveClientIp(
      get(req, 'headers.x-forwarded-for'),
      get(req, 'socket.remoteAddress') || get(req, 'connection.remoteAddress'),
      process.env.HTTP_FORWARDED_COUNT
    );
  },

  // Records one event. Resolves to the new AuditEvent _id, or null when the
  // trail is off or the event was not written. It never throws: a request is
  // not refused because its audit record could not be stored, but the failure
  // is logged as an error.
  async record(input) {
    if (!this.enabled()) {
      return null;
    }
    const details = Object.assign({}, input);
    if (details.req) {
      details.address = this.clientAddress(details.req);
      delete details.req;
    }
    if (details.success === true && details.event === 'request-authenticated'
      && !auditEventRules.recordsAuthenticationSuccess(Meteor.settings)) {
      log.debug('Successful request authentication not recorded (recordAuthenticationSuccess is false)');
      return null;
    }
    const auditEvent = auditEventRules.buildSecurityAuditEvent(details);
    if (!auditEvent) {
      log.error('Unknown security audit event; nothing recorded', { event: get(input, 'event') });
      return null;
    }
    try {
      return await AuditEvents.insertAsync(auditEvent);
    } catch (error) {
      log.error('Could not store a security audit event', { event: details.event, message: error.message });
      return null;
    }
  }
};

export default SecurityAudit;
