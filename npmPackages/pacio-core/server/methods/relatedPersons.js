// packages/pacio-core/server/methods/relatedPersons.js
//
// Server method for creating RelatedPerson resources — used by the Advance
// Directives page to add emergency contacts / healthcare agents that the
// advance-directive Consent then references via provision.actor.

import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';
import { Random } from 'meteor/random';
import { methodAccess, patientIdFromReference } from '../methodAccess.js';

/**
 * Create a RelatedPerson (emergency contact / healthcare agent).
 * Mirrors the documentReferences.insert pattern: permissive insert
 * (the RelatedPersons schema is not attached), server-assigned id/meta.
 */
Meteor.ServerMethods.define('relatedPersons.insert', {
  description: 'Create a RelatedPerson (emergency contact / healthcare agent)',
  phi: true,
  // Signed-in callers; the handler binds patient.reference to a patient the
  // caller may reach (their own record, or a clinician / administrator).
  allow: 'authenticated',
  positionalParams: ['relatedPerson'],
  schemaObject: {
    type: 'object',
    properties: { relatedPerson: { type: 'object' } },
    required: ['relatedPerson']
  }
}, async function(params, context) {
  const relatedPerson = params.relatedPerson;

  if (!get(relatedPerson, 'patient.reference')) {
    throw new Meteor.Error('invalid-related-person', 'patient.reference is required');
  }

  const access = methodAccess();
  access.assertNoOperators(relatedPerson, 'relatedPerson');
  const patientId = patientIdFromReference(get(relatedPerson, 'patient.reference'));
  await access.requirePatientAccess(context, patientId);
  if (relatedPerson.id !== undefined && relatedPerson.id !== null && relatedPerson.id !== '') {
    access.assertPlainId(relatedPerson.id, 'relatedPerson.id');
  }

  const RelatedPersons = get(global, 'Collections.RelatedPersons');
  if (!RelatedPersons || typeof RelatedPersons.insertAsync !== 'function') {
    throw new Meteor.Error('not-available', 'RelatedPersons collection not available');
  }

  const id = relatedPerson.id || Random.id();
  const cleanRelatedPerson = {
    ...relatedPerson,
    resourceType: 'RelatedPerson',
    id: id,
    _id: id,
    active: relatedPerson.active !== false,
    meta: {
      versionId: '1',
      lastUpdated: new Date()
    }
  };

  context.log.info('Creating RelatedPerson', { id });

  try {
    const result = await RelatedPersons.insertAsync(cleanRelatedPerson);
    context.log.info('Created RelatedPerson', { result });
    await access.audit(context, {
      method: 'relatedPersons.insert',
      action: 'create',
      patientId: patientId,
      resourceType: 'RelatedPerson',
      resourceId: id,
      description: 'Emergency contact / healthcare agent added'
    });
    return result;
  } catch (error) {
    context.log.error('relatedPersons.insert error', { error: error && error.message });
    throw new Meteor.Error('insert-failed', 'Failed to save contact: ' + error.message);
  }
});

/**
 * Remove a RelatedPerson (emergency contact / healthcare agent).
 */
Meteor.ServerMethods.define('relatedPersons.remove', {
  description: 'Remove a RelatedPerson (emergency contact / healthcare agent)',
  phi: true,
  // Signed-in callers; the handler loads the record and binds it to a patient
  // the caller may reach before removing it.
  allow: 'authenticated',
  positionalParams: ['relatedPersonId'],
  schemaObject: {
    type: 'object',
    properties: { relatedPersonId: { type: 'string' } },
    required: ['relatedPersonId']
  }
}, async function(params, context) {
  const relatedPersonId = params.relatedPersonId;

  const RelatedPersons = get(global, 'Collections.RelatedPersons');
  if (!RelatedPersons || typeof RelatedPersons.removeAsync !== 'function') {
    throw new Meteor.Error('not-available', 'RelatedPersons collection not available');
  }

  const access = methodAccess();
  access.assertPlainId(relatedPersonId, 'relatedPersonId');
  const existing = await RelatedPersons.findOneAsync({ _id: relatedPersonId });
  if (!existing) {
    throw new Meteor.Error('not-found', 'Contact not found');
  }
  await access.requireRecordAccess(context, existing);

  context.log.info('Removing RelatedPerson', { relatedPersonId });

  try {
    const result = await RelatedPersons.removeAsync({ _id: relatedPersonId });
    context.log.info('Removed RelatedPerson', { relatedPersonId, result });
    await access.audit(context, {
      method: 'relatedPersons.remove',
      action: 'delete',
      patientId: access.patientIdOfRecord(existing) || undefined,
      resourceType: 'RelatedPerson',
      resourceId: relatedPersonId,
      description: 'Emergency contact / healthcare agent removed'
    });
    return result;
  } catch (error) {
    context.log.error('relatedPersons.remove error', { error: error && error.message });
    throw new Meteor.Error('remove-failed', 'Failed to remove contact: ' + error.message);
  }
});

console.log('[pacio-core] relatedPersons methods registered');
