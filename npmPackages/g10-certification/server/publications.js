// npmPackages/g10-certification/server/publications.js

import { Meteor } from 'meteor/meteor';
import { check, Match } from 'meteor/check';
import { get } from 'lodash';

const log = (Meteor.Logger ? Meteor.Logger.for('publications') : console);

// =============================================================================
// PUBLICATIONS
// =============================================================================

// The reference-app publications are for staff (clinician or administrator
// roles). They used to check sign-in only, which let a patient account read
// other patients' Tasks, Observations and Procedures (remediation review
// 2026-12-24, CC5-1). Each one now resolves the subscriber on the server and
// scopes its selector to the patients that subscriber may see.
//
// Returns { access, caller } for a staff subscriber, or null (publish nothing).
async function staffSubscriber(subscription, publicationName) {
  if (!subscription.userId) {
    log.debug(publicationName + ': not signed in; publishing nothing');
    return null;
  }
  const access = Meteor.PublicationAccess;
  if (!access) {
    log.error(publicationName + ': Meteor.PublicationAccess is not available; publishing nothing');
    return null;
  }
  const caller = await access.resolvePublicationCaller(subscription.userId);
  if (!caller || !(caller.isClinician || caller.isAdministrator)) {
    log.warn(publicationName + ': subscriber is not a clinician or administrator; publishing nothing', { userId: subscription.userId });
    return null;
  }
  return { access: access, caller: caller };
}

// ---------------------------------------------------------------------------
// Reference App Data Publication
// ---------------------------------------------------------------------------

Meteor.publish('referenceApp.data', async function(patientId, options = {}) {
  log.debug('Publishing referenceApp.data');

  // Validate inputs
  check(patientId, Match.Maybe(String));
  check(options, {
    limit: Match.Maybe(Number),
    sort: Match.Maybe(Object),
    fields: Match.Maybe(Object)
  });
  
  if (!patientId) {
    log.debug('referenceApp.data: no patient id; publishing nothing');
    return this.ready();
  }
  const subscriber = await staffSubscriber(this, 'referenceApp.data');
  if (!subscriber) {
    return this.ready();
  }

  try {
    // Get collections
    const Observations = await global.Collections.Observations;
    const Procedures = await global.Collections.Procedures;

    // The named patient is honoured only when the subscriber may see that
    // patient. The limit is clamped; the client's sort and fields are ignored.
    const selector = subscriber.access.patientScopedSelector(subscriber.caller, patientId, {}, { paths: ['subject.reference'] });
    const requestedLimit = get(options, 'limit');

    const cursors = [];

    if (Observations) {
      cursors.push(Observations.find(selector, subscriber.access.findOptions(requestedLimit, 100, { effectiveDateTime: -1 })));
    } else {
      log.warn('referenceApp.data: Observations collection unavailable');
    }

    if (Procedures) {
      cursors.push(Procedures.find(selector, subscriber.access.findOptions(requestedLimit, 100, { performedDateTime: -1 })));
    } else {
      log.warn('referenceApp.data: Procedures collection unavailable');
    }

    return cursors;
    
  } catch (error) {
    console.error('Error in referenceApp.data publication:', error);
    return this.ready();
  }
});

// ---------------------------------------------------------------------------
// Reference App Workflow Publication
// ---------------------------------------------------------------------------

Meteor.publish('referenceApp.workflow', async function(workflowId) {
  log.debug('Publishing referenceApp.workflow');

  check(workflowId, Match.Maybe(String));

  // An absent id used to match every Task without a group identifier.
  if (!workflowId) {
    log.debug('referenceApp.workflow: no workflow id; publishing nothing');
    return this.ready();
  }
  const subscriber = await staffSubscriber(this, 'referenceApp.workflow');
  if (!subscriber) {
    return this.ready();
  }

  try {
    const Tasks = await global.Collections.Tasks;

    if (!Tasks) {
      log.warn('referenceApp.workflow: Tasks collection unavailable');
      return this.ready();
    }

    // Workflow tasks, limited to the patients this subscriber may see.
    const workflowFilter = {
      $or: [
        { id: workflowId },
        { 'groupIdentifier.value': workflowId },
        { 'owner.reference': `Practitioner/${this.userId}` }
      ],
      status: { $in: ['requested', 'received', 'accepted', 'in-progress'] }
    };
    const selector = subscriber.access.patientScopedSelector(subscriber.caller, undefined, workflowFilter, { paths: ['for.reference'] });
    return Tasks.find(selector, subscriber.access.findOptions(undefined, 200));
    
  } catch (error) {
    console.error('Error in referenceApp.workflow publication:', error);
    return this.ready();
  }
});

// ---------------------------------------------------------------------------
// Reference App Summary Stats Publication
// ---------------------------------------------------------------------------

Meteor.publish('referenceApp.stats', async function() {
  log.debug('Publishing referenceApp.stats');

  // Record totals are for staff.
  const subscriber = await staffSubscriber(this, 'referenceApp.stats');
  if (!subscriber) {
    return this.ready();
  }

  const self = this;
  
  try {
    // Get collections
    const Patients = await global.Collections.Patients;
    const Observations = await global.Collections.Observations;
    const Procedures = await global.Collections.Procedures;
    
    // Create a synthetic collection for stats
    const stats = {
      _id: 'referenceAppStats',
      patientCount: 0,
      observationCount: 0,
      procedureCount: 0,
      lastUpdated: new Date()
    };
    
    // Count documents
    if (Patients) {
      stats.patientCount = await Patients.find({}).countAsync();
    }
    if (Observations) {
      stats.observationCount = await Observations.find({}).countAsync();
    }
    if (Procedures) {
      stats.procedureCount = await Procedures.find({}).countAsync();
    }
    
    // Publish to a client-only collection
    self.added('ReferenceAppStats', stats._id, stats);
    
    // Set up reactive updates (optional)
    const interval = Meteor.setInterval(async () => {
      stats.lastUpdated = new Date();
      if (Patients) {
        stats.patientCount = await Patients.find({}).countAsync();
      }
      if (Observations) {
        stats.observationCount = await Observations.find({}).countAsync();
      }
      if (Procedures) {
        stats.procedureCount = await Procedures.find({}).countAsync();
      }
      
      self.changed('ReferenceAppStats', stats._id, stats);
    }, 60000); // Update every minute
    
    // Clean up on stop
    self.onStop(() => {
      Meteor.clearInterval(interval);
    });
    
    self.ready();
    
  } catch (error) {
    console.error('Error in referenceApp.stats publication:', error);
    return self.ready();
  }
});

// ---------------------------------------------------------------------------
// Reference App User Preferences Publication
// ---------------------------------------------------------------------------

Meteor.publish('referenceApp.preferences', async function() {
  console.log('Publishing referenceApp.preferences for user:', this.userId);
  
  if (!this.userId) {
    return this.ready();
  }
  
  try {
    const Users = Meteor.users;
    
    // Publish only the preferences field for the current user
    return Users.find(
      { _id: this.userId },
      { 
        fields: { 
          'profile.referenceApp': 1,
          'profile.preferences': 1
        } 
      }
    );
    
  } catch (error) {
    console.error('Error in referenceApp.preferences publication:', error);
    return this.ready();
  }
});