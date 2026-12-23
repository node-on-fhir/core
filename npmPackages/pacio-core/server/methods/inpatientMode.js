// npmPackages/pacio-core/server/methods/inpatientMode.js
//
// Facility "inpatient mode" flag. The canonical value lives server-side in
// Meteor.settings.private.pacio.inpatientMode (NOT public — the client reads it
// only through these methods). The ServerConfiguration panel displays and toggles
// it; toggling mutates the in-memory Meteor.settings.private so the change takes
// effect without a restart (it is not persisted to the settings file).
//
// Future: a ServerConfiguration database collection (a running, persisted log of
// MeteorSettings overrides) may supersede the settings value. The read/write seams
// below are marked so that store can be layered in without changing callers.

import { Meteor } from 'meteor/meteor';
import { get, set } from 'lodash';

Meteor.ServerMethods.define('pacio.getInpatientMode', {
  description: 'Read the facility inpatient-mode flag from server settings',
  // Public by pre-migration design: read-only flag consumed by the client to
  // orient UI (bed/admission workflows) before auth state resolves. Returns a
  // single boolean about the facility; nothing sensitive.
  requireAuth: false,
  allow: 'public',
  phi: false
}, async function() {
  // TODO(server-config-db): when a persisted ServerConfiguration collection
  // exists, read the inpatient-mode override from it first (await the DB), and
  // fall back to Meteor.settings only when no override is stored.
  const inpatientMode = get(Meteor, 'settings.private.pacio.inpatientMode', false);
  return !!inpatientMode;
});

Meteor.ServerMethods.define('pacio.setInpatientMode', {
  description: 'Toggle the facility inpatient-mode flag in server settings',
  // Server configuration: administrators.
  allow: 'admin',
  phi: false,
  positionalParams: ['enabled'],
  schemaObject: {
    type: 'object',
    properties: { enabled: { type: 'boolean' } },
    required: ['enabled']
  }
}, async function(params, context) {
  const enabled = params.enabled;

  // Adjust the in-memory representation of Meteor.settings.private. This is
  // process-local and does not survive a restart (the settings file is the
  // source of truth on boot).
  set(Meteor, 'settings.private.pacio.inpatientMode', enabled);

  // TODO(server-config-db): persist this change to a ServerConfiguration
  // collection so it survives restarts and produces an auditable history.

  context.log.debug('setInpatientMode inpatient mode set to', { enabled, userId: context.userId });
  return enabled;
});

console.log('[pacio-core] inpatient mode methods registered'); // phi-audit: ok
