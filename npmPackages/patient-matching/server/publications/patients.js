// npmPackages/patient-matching/server/publications/patients.js
import { Meteor } from 'meteor/meteor';

const log = (Meteor.Logger ? Meteor.Logger.for('patient-matching') : console);

// Patients for the matching page: every patient for a clinician or
// administrator, and only the caller's own records for anyone else (the
// host's Meteor.PublicationAccess, server/publications/publicationAccess.js).
// It used to send every patient's name, birth date and identifiers to anyone
// signed in (security sweep 2026-12-22, C-2).
Meteor.publish('patients.all', async function() {
  const access = Meteor.PublicationAccess;
  if (!access) {
    log.warn('Meteor.PublicationAccess is not available; publishing nothing'); // phi-audit: ok
    return this.ready();
  }
  const caller = await access.resolvePublicationCaller(this.userId);
  if (!caller) {
    return this.ready();
  }

  const Patients = Meteor.Collections?.Patients;
  if (!Patients) {
    log.warn('Patients collection not found'); // phi-audit: ok
    return this.ready();
  }

  return Patients.find(access.patientScopedSelector(caller, null, {}, { patientCollection: true }), {
    limit: 100,
    fields: {
      name: 1,
      birthDate: 1,
      gender: 1,
      identifier: 1,
      id: 1,
      _id: 1
    }
  });
});
