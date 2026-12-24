// imports/api/email/methods.js
//
// SMTP diagnostics + runtime configuration for both Electron (single-user
// desktop) and Galaxy (multi-user / multi-container cloud) deployments.
//
// Storage & precedence:
//   1. If MAIL_URL is already set in the environment (or via settings.json in
//      email-config.js) at boot, it is treated as operator-managed ('env').
//   2. Otherwise, an admin/sysadmin can save SMTP settings into the server-only
//      ServerConfiguration collection ({ configType: 'smtp' }). On startup,
//      MAIL_URL is hydrated from that document; an observeChanges watcher keeps
//      all Galaxy containers in sync when the document changes.
//   3. Credentials are never returned to the client — smtpStatus is redacted.

import { Meteor } from 'meteor/meteor';
import { Email } from 'meteor/email';
import { get } from 'lodash';
import { parseMailUrlRedacted } from './parseMailUrl';
import { ServerConfiguration } from '/imports/lib/schemas/SimpleSchemas/ServerConfiguration';
import { userIsAdminOrSysadmin } from '/server/lib/requireSigningRole.js';

const log = (Meteor.Logger ? Meteor.Logger.for('email') : console);
const SMTP_CONFIG_TYPE = 'smtp';
const ENV_MAIL_URL_AT_BOOT = Boolean(process.env.MAIL_URL);
let activeSmtpSource = ENV_MAIL_URL_AT_BOOT ? 'env' : 'none';

function buildMailUrl({ host, port, secure, username, password }) {
  const protocol = secure ? 'smtps' : 'smtp';
  const cleanHost = String(host || '').trim();
  const cleanPort = Number(port) || (secure ? 465 : 587);
  const cleanUser = String(username || '').trim();
  const cleanPass = String(password || '');

  let auth = '';
  if (cleanUser && cleanPass) {
    auth = encodeURIComponent(cleanUser) + ':' + encodeURIComponent(cleanPass) + '@';
  } else if (cleanUser) {
    auth = encodeURIComponent(cleanUser) + '@';
  }
  return protocol + '://' + auth + cleanHost + ':' + cleanPort;
}

async function getStoredSmtpDoc() {
  return await ServerConfiguration.findOneAsync({ configType: SMTP_CONFIG_TYPE });
}

function applyStoredSmtpData(data) {
  if (data && data.host) {
    process.env.MAIL_URL = buildMailUrl(data);
    activeSmtpSource = 'database';
    return true;
  }
  return false;
}

async function ensureMailUrlHydrated() {
  if (process.env.MAIL_URL) { return process.env.MAIL_URL; }
  const doc = await getStoredSmtpDoc();
  if (doc && applyStoredSmtpData(doc.data)) {
    return process.env.MAIL_URL;
  }
  return '';
}

// Hydrate MAIL_URL from ServerConfiguration on boot (when not already set via
// env/settings) and watch for updates so multi-container Galaxy deploys stay
// in sync without a restart.
Meteor.startup(async function() {
  try {
    if (!ENV_MAIL_URL_AT_BOOT) {
      const doc = await getStoredSmtpDoc();
      if (doc && applyStoredSmtpData(doc.data)) {
        log.info && log.info('MAIL_URL hydrated from ServerConfiguration', {
          host: get(doc, 'data.host'),
          port: get(doc, 'data.port')
        });
      }
    }

    const cursor = ServerConfiguration.find({ configType: SMTP_CONFIG_TYPE });
    await cursor.observeChangesAsync({
      added: function(id, fields) {
        if (!ENV_MAIL_URL_AT_BOOT && fields && fields.data) {
          applyStoredSmtpData(fields.data);
        }
      },
      changed: function(id, fields) {
        if (fields && fields.data) {
          applyStoredSmtpData(fields.data);
          log.info && log.info('MAIL_URL synced from ServerConfiguration update', {
            host: get(fields, 'data.host'),
            port: get(fields, 'data.port')
          });
        }
      }
    });
  } catch (err) {
    log.warn && log.warn('Could not initialize SMTP ServerConfiguration watcher', { message: err.message });
  }
});

Meteor.ServerMethods.define('email.smtpStatus', {
  allow: 'admin',
  description: 'Redacted SMTP configuration status (host/port/protocol only — never credentials).',
  requireAuth: true,
  schemaObject: { type: 'object', properties: {} }
}, async function(params, context) {
  const canEdit = await userIsAdminOrSysadmin(context.userId);
  const mailUrl = await ensureMailUrlHydrated();
  const parsed = parseMailUrlRedacted(mailUrl);
  const doc = await getStoredSmtpDoc();
  const from = get(doc, 'data.from', '');
  if (!parsed) {
    log.info && log.info('SMTP not configured (no MAIL_URL)');
    return {
      configured: false,
      host: null,
      port: null,
      protocol: null,
      from: from,
      source: 'none',
      canEdit: canEdit
    };
  }
  return {
    configured: true,
    host: parsed.host,
    port: parsed.port,
    protocol: parsed.protocol,
    hasCredentials: parsed.hasCredentials,
    from: from,
    source: activeSmtpSource,
    canEdit: canEdit
  };
});

Meteor.ServerMethods.define('email.saveSmtpConfig', {
  allow: 'admin',
  description: 'Save outbound SMTP relay configuration to ServerConfiguration and apply MAIL_URL (admin or sysadmin).',
  requireAuth: true,
  schemaObject: {
    type: 'object',
    properties: {
      host: { type: 'string' },
      port: { type: 'number' },
      secure: { type: 'boolean' },
      username: { type: 'string' },
      password: { type: 'string' },
      from: { type: 'string' }
    },
    required: ['host']
  }
}, async function(params, context) {
  if (!(await userIsAdminOrSysadmin(context.userId))) {
    log.warn && log.warn('SMTP config change refused: caller is not an admin or sysadmin', { userId: context.userId || null });
    throw new Meteor.Error('not-authorized', 'Configuring SMTP requires the admin or sysadmin role.');
  }

  const host = String(get(params, 'host', '')).trim();
  if (!host || /\s/.test(host) || host.indexOf('/') !== -1 || host.indexOf('@') !== -1) {
    throw new Meteor.Error('invalid-host', 'Enter a valid SMTP hostname or IP address (without protocol or spaces).');
  }

  const secure = Boolean(get(params, 'secure', false));
  const rawPort = Number(get(params, 'port', secure ? 465 : 587));
  if (!Number.isInteger(rawPort) || rawPort < 1 || rawPort > 65535) {
    throw new Meteor.Error('invalid-port', 'SMTP port must be a whole number between 1 and 65535.');
  }

  const username = String(get(params, 'username', '')).trim();
  const incomingPassword = String(get(params, 'password', ''));
  const from = String(get(params, 'from', '')).trim();
  if (from && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(from)) {
    throw new Meteor.Error('invalid-from', 'From address must be a valid email address.');
  }

  // Keep previously stored password if the admin updates host/port/from without re-entering it.
  const existing = await getStoredSmtpDoc();
  const existingData = get(existing, 'data', {});
  const password = incomingPassword || (username && existingData.username === username ? String(existingData.password || '') : '');

  const configData = {
    host: host,
    port: rawPort,
    secure: secure,
    username: username,
    password: password,
    from: from
  };

  const now = new Date();
  if (existing) {
    await ServerConfiguration.updateAsync(
      { _id: existing._id },
      { $set: { data: configData, updatedAt: now, updatedBy: context.userId || null } }
    );
  } else {
    await ServerConfiguration.insertAsync({
      configType: SMTP_CONFIG_TYPE,
      data: configData,
      createdAt: now,
      updatedAt: now,
      updatedBy: context.userId || null
    });
  }

  applyStoredSmtpData(configData);

  const parsed = parseMailUrlRedacted(process.env.MAIL_URL);
  log.info && log.info('SMTP relay configuration updated', {
    host: parsed ? parsed.host : host,
    port: parsed ? parsed.port : String(rawPort),
    protocol: parsed ? parsed.protocol : (secure ? 'smtps' : 'smtp')
  });

  return {
    configured: true,
    host: parsed ? parsed.host : host,
    port: parsed ? parsed.port : String(rawPort),
    protocol: parsed ? parsed.protocol : (secure ? 'smtps' : 'smtp'),
    hasCredentials: parsed ? parsed.hasCredentials : Boolean(username && password),
    from: from,
    source: activeSmtpSource,
    canEdit: true
  };
});

Meteor.ServerMethods.define('email.sendTestEmail', {
  allow: 'admin',
  description: 'Send a test email to verify SMTP connectivity (admin or sysadmin). Returns { ok, error }.',
  requireAuth: true,
  schemaObject: {
    type: 'object',
    properties: { to: { type: 'string' } },
    required: ['to']
  }
}, async function(params, context) {
  if (!(await userIsAdminOrSysadmin(context.userId))) {
    log.warn && log.warn('SMTP test email refused: caller is not an admin or sysadmin', { userId: context.userId || null });
    throw new Meteor.Error('not-authorized', 'Sending a test email requires the admin or sysadmin role.');
  }

  const to = get(params, 'to', '');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
    throw new Meteor.Error('invalid-email', 'A valid destination address is required');
  }
  const mailUrl = await ensureMailUrlHydrated();
  if (!mailUrl) {
    return { ok: false, error: 'MAIL_URL is not set — SMTP is not configured on this server.' };
  }
  const doc = await getStoredSmtpDoc();
  const siteName = get(Meteor, 'settings.public.appName', 'Honeycomb');
  const from = get(doc, 'data.from') || get(Meteor, 'settings.private.accounts.emailFrom', 'noreply@honeycomb.app');
  try {
    Email.send({
      to: to,
      from: siteName + ' <' + from + '>',
      subject: 'SMTP test from ' + siteName,
      text: 'This is a test message confirming outbound email works from this ' + siteName + ' instance.'
    });
    // key 'email' (not 'to') so the Logger PHI redaction net catches the address
    log.info && log.info('SMTP test email sent', { email: to });
    return { ok: true, error: null };
  } catch (err) {
    log.warn && log.warn('SMTP test email failed', { message: err.message });
    return { ok: false, error: err.message };
  }
});
