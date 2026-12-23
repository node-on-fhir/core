// server/publications/conditions.js
//
// Condition publications. Each one sends a patient account only the
// conditions of its own patient set; clinicians and administrators receive
// any patient's (server/publications/publicationAccess.js). They used to send
// every condition to anyone signed in (security sweep 2026-12-22, C-2).

import { Meteor } from 'meteor/meteor';
import { Conditions } from '/imports/lib/schemas/SimpleSchemas/Conditions';
import { resolvePublicationCaller, patientScopedSelector, findOptions } from './publicationAccess.js';

const log = (Meteor.Logger ? Meteor.Logger.for('conditions') : console);

// The conditions the caller may see (all patients for a clinician or
// administrator, the caller's own otherwise)
Meteor.publish('conditions.all', async function() {
  const caller = await resolvePublicationCaller(this.userId);
  if (!caller) {
    return this.ready();
  }
  log.debug('Publishing conditions.all', { fullAccess: caller.fullAccess });
  return Conditions.find(patientScopedSelector(caller), findOptions());
});

// A single condition by ID, when the caller may see it
Meteor.publish('conditions.byId', async function(conditionId) {
  const caller = await resolvePublicationCaller(this.userId);
  if (!caller || typeof conditionId !== 'string' || conditionId.length === 0) {
    return this.ready();
  }
  return Conditions.find(patientScopedSelector(caller, null, { _id: conditionId }), findOptions(1, 1));
});

// The conditions of one patient, when the caller may see that patient
Meteor.publish('conditions.byPatient', async function(patientId) {
  const caller = await resolvePublicationCaller(this.userId);
  if (!caller || typeof patientId !== 'string' || patientId.length === 0) {
    return this.ready();
  }
  log.debug('Publishing conditions for one patient');
  return Conditions.find(patientScopedSelector(caller, patientId), findOptions());
});
