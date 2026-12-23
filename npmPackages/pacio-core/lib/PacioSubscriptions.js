// packages/pacio-core/lib/PacioSubscriptions.js

import { Mongo } from 'meteor/mongo';
import { Meteor } from 'meteor/meteor';
import { Session } from 'meteor/session';
import { Tracker } from 'meteor/tracker';

import { get } from 'lodash';

const log = (Meteor.Logger ? Meteor.Logger.for('PacioSubscriptions') : console);

function getClinicianId(currentUser){
  if(get(currentUser, 'isClinician') === true){
    return get(currentUser, 'id')
  }
}

if(Meteor.isClient){
  const pacioAutoSubscribe = get(Meteor, 'settings.public.pacio.autoSubscribe', false);

  if(pacioAutoSubscribe){
    // PACIO pathway: subscribe to pacio.* publications
    // Store active subscription handles for cleanup
    let activeHandles = [];

    // Single tracker for all PHI resource subscriptions
    Tracker.autorun((computation) => {
      const clinicianId = getClinicianId(Session.get('currentUser'));
      const clientSecretOrBearerToken = Session.get('clientSecretOrBearerToken');
      const selectedPatientId = Session.get('selectedPatientId');

      // Stop all previous subscriptions before creating new ones
      // This prevents subscription multiplication on Session changes
      activeHandles.forEach(handle => {
        if (handle && handle.stop) {
          handle.stop();
        }
      });
      activeHandles = [];

      log.debug('PACIO PHI Subscriptions - selectedPatientId', { selectedPatientId });

      // Only subscribe if we have a patient selected
      if(selectedPatientId) {
        // PHI Resources
        const subscriptions = [
          'AllergyIntolerances',
          'AuditEvents',
          'CarePlans',
          'CareTeams',
          'Compositions',
          'Conditions',
          'Consents',
          'DocumentReferences',
          'Goals',
          'Immunizations',
          'Lists',
          'Locations',
          'MedicationAdministrations',
          'MedicationRequests',
          'MedicationStatements',
          'NutritionOrders',
          'Observations',
          'Procedures',
          'QuestionnaireResponses',
          'ServiceRequests'
        ];

        subscriptions.forEach(resourceType => {
          const handle = Meteor.subscribe(`pacio.${resourceType}`, selectedPatientId, clinicianId, clientSecretOrBearerToken);
          activeHandles.push(handle);
        });

        // Patient resource subscription
        const patientHandle = Meteor.subscribe('pacio.Patients', selectedPatientId, clinicianId, clientSecretOrBearerToken);
        activeHandles.push(patientHandle);

        log.debug('PACIO: Subscribed to ' + activeHandles.length + ' resources for patient ' + selectedPatientId);
      } else {
        log.debug('No patient selected, skipping PHI subscriptions'); // phi-audit: ok
      }
    });
  } else {
    log.info('Client subscriptions disabled (pacio.autoSubscribe=false)');
  }
}

if(Meteor.isServer){
  const pacioAutoPublish = get(Meteor, 'settings.private.pacio.autoPublish', false);

  if(pacioAutoPublish){
  // PACIO PHI publications (pacio.<Collection>), one per resource type.
  //
  // Each resolves the subscriber on the server and publishes only records
  // about patients that subscriber may see (Meteor.MethodAccess
  // patientScopedSelector). The clinicianId and clientSecretOrBearerToken
  // arguments the client still sends are ignored: who is asking is read from
  // the connection (this.userId), never from an argument.
  // (CareCommons security assessment 2026-12-23, NF-4: these published any
  // patient's records to any connection, signed in or not.)

  // Who is subscribing: { access, caller }, or null (publish nothing).
  async function resolveSubscriber(publication, publicationName) {
    if (!publication.userId) {
      return null;
    }
    const access = Meteor.MethodAccess;
    if (!access) {
      log.error('Access control is not available on this server; publishing nothing', { publication: publicationName });
      return null;
    }
    const caller = await access.resolveCaller(publication.userId);
    if (!caller) {
      log.debug('No caller resolved; publishing nothing', { publication: publicationName });
      return null;
    }
    return { access: access, caller: caller };
  }

  function plainPatientId(patientId) {
    return (typeof patientId === 'string' && patientId.length > 0) ? patientId : undefined;
  }

  // Patient-scoped resources: [collection name, sort]
  const patientScopedPublications = [
    ['AllergyIntolerances', { date: -1 }],
    ['CarePlans', { created: -1 }],
    ['CareTeams', { name: 1 }],
    ['Compositions', { date: -1 }],
    ['Conditions', { recordedDate: -1 }],
    ['Consents', { dateTime: -1 }],
    ['DocumentReferences', { date: -1 }],
    ['Goals', { startDate: -1 }],
    ['Immunizations', { occurrenceDateTime: -1 }],
    ['Lists', { date: -1 }],
    ['MedicationAdministrations', { effectiveDateTime: -1 }],
    ['MedicationRequests', { authoredOn: -1 }],
    ['MedicationStatements', { effectiveDateTime: -1 }],
    ['NutritionOrders', { dateTime: -1 }],
    ['Observations', { effectiveDateTime: -1 }],
    ['Procedures', { performedDateTime: -1 }],
    ['QuestionnaireResponses', { authored: -1 }],
    ['ServiceRequests', { authoredOn: -1 }]
  ];

  patientScopedPublications.forEach(function(entry) {
    const collectionName = entry[0];
    const sort = entry[1];
    const publicationName = 'pacio.' + collectionName;

    Meteor.publish(publicationName, async function(patientId){
      if (patientId !== undefined && patientId !== null && typeof patientId !== 'string') {
        log.warn(publicationName + ' refused: patientId is not a plain string');
        return this.ready();
      }
      const subscriber = await resolveSubscriber(this, publicationName);
      if (!subscriber) {
        return this.ready();
      }
      const collection = Meteor.Collections && Meteor.Collections[collectionName];
      if (!collection) {
        log.warn(collectionName + ' collection not yet initialized');
        return this.ready();
      }

      log.debug(publicationName + ' publishing for patient', { patientId });
      return collection.find(
        subscriber.access.patientScopedSelector(subscriber.caller, plainPatientId(patientId)),
        subscriber.access.findOptions(undefined, undefined, sort)
      );
    });
  });

  // The audit trail: administrators see it all; anyone else sees only the
  // events recorded about one patient they may see (and must name that patient).
  Meteor.publish('pacio.AuditEvents', async function(patientId){
    if (patientId !== undefined && patientId !== null && typeof patientId !== 'string') {
      log.warn('pacio.AuditEvents refused: patientId is not a plain string');
      return this.ready();
    }
    const subscriber = await resolveSubscriber(this, 'pacio.AuditEvents');
    if (!subscriber) {
      return this.ready();
    }
    const AuditEvents = Meteor.Collections && Meteor.Collections.AuditEvents;
    if (!AuditEvents) {
      log.warn('AuditEvents collection not yet initialized');
      return this.ready();
    }

    const options = subscriber.access.findOptions(undefined, undefined, { recorded: -1 });
    if (subscriber.caller.isAdministrator) {
      return AuditEvents.find({}, options);
    }
    if (!plainPatientId(patientId)) {
      return this.ready();
    }
    return AuditEvents.find(
      subscriber.access.patientScopedSelector(subscriber.caller, patientId, {}, { paths: ['entity.what.reference'] }),
      options
    );
  });

  // Locations describe facilities, not patients: any signed-in account.
  Meteor.publish('pacio.Locations', function(){
    if (!this.userId) {
      return this.ready();
    }
    const Locations = Meteor.Collections && Meteor.Collections.Locations;
    if (!Locations) {
      log.warn('Locations collection not yet initialized');
      return this.ready();
    }
    return Locations.find({}, { limit: 1000 });
  });

  Meteor.publish('pacio.Patients', async function(patientId){
    if (patientId !== undefined && patientId !== null && typeof patientId !== 'string') {
      log.warn('pacio.Patients refused: patientId is not a plain string'); // phi-audit: ok
      return this.ready();
    }
    const subscriber = await resolveSubscriber(this, 'pacio.Patients');
    if (!subscriber) {
      return this.ready();
    }
    const Patients = Meteor.Collections && Meteor.Collections.Patients;
    if (!Patients) {
      log.warn('Patients collection not yet initialized'); // phi-audit: ok
      return this.ready();
    }

    log.debug('pacio.Patients publishing for patient', { patientId });
    return Patients.find(
      subscriber.access.patientScopedSelector(subscriber.caller, plainPatientId(patientId), {}, { patientCollection: true }),
      subscriber.access.findOptions()
    );
  });

  } else {
    log.info('Server publications disabled (pacio.autoPublish=false)');
  }
}
