// npmPackages/clinical-lists/server/publications.js
//
// Per-patient publications for the problem, allergy and medication lists.
// Each sends a patient account only its own patient's records; clinicians and
// administrators may ask for any patient (the host's Meteor.PublicationAccess,
// server/publications/publicationAccess.js). They used to send any patient's
// list to anyone signed in (security sweep 2026-12-22, C-2).

import { Meteor } from 'meteor/meteor';
import { check } from 'meteor/check';

const log = (Meteor.Logger ? Meteor.Logger.for('clinical-lists') : console);

// The selector for one patient's records in a collection, or null when the
// caller may not see that patient (publish nothing). Without the host's
// access helper nothing is published.
async function selectorForPatient(userId, patientId, referencePath) {
  const access = Meteor.PublicationAccess;
  if (!access) {
    log.warn('Meteor.PublicationAccess is not available; publishing nothing');
    return null;
  }
  const caller = await access.resolvePublicationCaller(userId);
  if (!caller) {
    return null;
  }
  const scope = access.rules.patientScope(caller, patientId);
  if (scope.none === true) {
    log.debug('Patient is outside the caller\'s patient set; publishing nothing');
    return null;
  }
  return access.rules.patientScopeSelector(scope, { paths: [referencePath] });
}

function publishPatientList(publicationName, collectionName, referencePath, sort) {
  Meteor.publish(publicationName, async function(patientId) {
    check(patientId, String);

    const collection = global.Collections?.[collectionName];
    if (!collection) {
      log.warn('Collection not available', { collectionName });
      return this.ready();
    }

    const selector = await selectorForPatient(this.userId, patientId, referencePath);
    if (!selector) {
      return this.ready();
    }
    return collection.find(selector, { sort: sort, limit: 100 });
  });
}

// Conditions for a specific patient
publishPatientList('conditions.byPatient', 'Conditions', 'subject.reference', { recordedDate: -1 });

// Allergy intolerances for a specific patient
publishPatientList('allergyIntolerances.byPatient', 'AllergyIntolerances', 'patient.reference', { recordedDate: -1 });

// Medication statements for a specific patient
publishPatientList('medicationStatements.byPatient', 'MedicationStatements', 'subject.reference', { dateAsserted: -1 });
