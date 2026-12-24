// server/publications/patients.js

import { Meteor } from 'meteor/meteor';
import { Mongo } from 'meteor/mongo';
import { check, Match } from 'meteor/check';
import publicationRules from '/server/lib/publicationRules.js';
import { resolvePublicationCaller, patientScopedSelector, findOptions, findOptionsFromClient, isProductionDeployment } from './publicationAccess.js';
import { get } from 'lodash';
import { Patients } from '/imports/lib/schemas/SimpleSchemas/Patients';

const log = (Meteor.Logger ? Meteor.Logger.for('patients') : console);

/**
 * PRACTITIONER ACCESS CONTROL
 * ===========================
 * Controls how healthcare practitioners and providers access patient records.
 *
 * OPTION 1: Full Access (default)
 * Setting: Meteor.settings.private.accessControl.practitionerFullAccess = true
 * Behavior: Practitioners can view ALL patients in the system.
 * Use case: Small clinics, development, situations where all practitioners
 *           need visibility across the entire patient population.
 *
 * OPTION 2: Assigned Patients Only
 * Setting: Meteor.settings.private.accessControl.practitionerFullAccess = false
 * Behavior: Practitioners can ONLY view patients where:
 *   - Patient.generalPractitioner.reference matches "Practitioner/{practitionerId}"
 *   - OR patient record has meta.security.display = "unrestricted"
 * Use case: Large healthcare systems, multi-tenant deployments, HIPAA-compliant
 *           environments where practitioners should only see their own patients.
 *
 * NOTE: This setting only affects DDP pub/sub access (UI). REST API access
 * is controlled by FhirEndpoints.js which has similar logic.
 */

/**
 * Determines the user's authorized role based on priority.
 * Role priority: healthcare practitioner > healthcare provider > patient
 * This mirrors the logic in FhirEndpoints.js getAuthorizedRole()
 * @param {Array} userRoles - The user's roles array from Meteor.users
 * @returns {string} - The highest priority role found, or 'patient' as default
 */
function getAuthorizedRole(userRoles) {
  if (!Array.isArray(userRoles)) return 'patient';

  // Normalize: check for practitioner/provider roles in various formats
  const practitionerVariants = ['healthcare practitioner', 'healthcare-practitioner', 'practitioner'];
  const providerVariants = ['healthcare provider', 'healthcare-provider'];

  for (const role of userRoles) {
    if (practitionerVariants.includes(role)) {
      return 'healthcare practitioner';
    }
  }
  for (const role of userRoles) {
    if (providerVariants.includes(role)) {
      return 'healthcare provider';
    }
  }
  if (userRoles.includes('patient')) {
    return 'patient';
  }
  return 'patient'; // default if no authorized role found
}

// Log dedup: only warn once per user per server restart
const _warnedNoPatientId = new Set();

// Main patients publication with search and filtering
Meteor.publish('patients.search', async function(query = {}, options = {}) {
  // Check if PatientDirectory module is enabled on the server
  const patientDirectoryEnabled = get(Meteor, 'settings.private.modules.PatientDirectory', false);
  if (!patientDirectoryEnabled) {
    log.warn('[patients.search] Patient Directory module is disabled in private settings'); // phi-audit: ok
    this.error(new Meteor.Error('module-disabled', 'Could not establish subscription to the Patient Directory. Please enable Meteor.settings.private.modules.PatientDirectory.'));
    return;
  }

  // Check if user is authenticated
  if (!this.userId) {
    // In production, always require authentication
    if (isProductionDeployment()) {
      log.info('Unauthorized access attempt to patients.search'); // phi-audit: ok
      return this.ready();
    }

    // In development, check if we should allow unauthenticated access
    const isDevelopment = get(Meteor, 'settings.public.environment') === 'development' ||
                         process.env.NODE_ENV === 'development';
    const allowDevAccess = get(Meteor, 'settings.public.modules.fhir.Patients.allowUnauthenticatedAccess', false);

    if (!isDevelopment || !allowDevAccess) {
      log.info('Authentication required for patients.search'); // phi-audit: ok
      return this.ready();
    }

    log.info('Allowing unauthenticated access to patients.search in development mode'); // phi-audit: ok
  }

  // Validate parameters
  check(query, Match.Maybe(Object));
  check(options, Match.Maybe(Object));
  query = query || {};

  // Security sweep 2026-12-22 (C-2): the query comes from the search boxes in
  // the browser, so only comparison operators are let through ($where and the
  // like are refused), and the options are rebuilt here: a limit between 1 and
  // the subscription limit (0 used to mean "no limit") and a plain sort.
  if (!publicationRules.isSafeClientQuery(query)) {
    log.warn('[patients.search] Refused a query with a disallowed operator or field name'); // phi-audit: ok
    this.error(new Meteor.Error('invalid-query', 'That search cannot be run.'));
    return;
  }
  options = findOptionsFromClient(options, { 'meta.lastUpdated': -1, '_id': -1 });

  // Transform query to handle ObjectID and improve search
  if (query.$or && Array.isArray(query.$or)) {
    const expandedConditions = [];

    query.$or.forEach(condition => {
      // Always add the original condition
      expandedConditions.push(condition);

      // Handle _id ObjectID conversion
      if (condition._id && typeof condition._id === 'string' && /^[a-f\d]{24}$/i.test(condition._id)) {
        // Also search for ObjectID version
        expandedConditions.push({ ...condition, _id: new Mongo.ObjectID(condition._id) });
      }

      // Handle id field that might be stored as _id
      if (condition.id && typeof condition.id === 'string' && /^[a-f\d]{24}$/i.test(condition.id)) {
        // Also search _id field with both string and ObjectID versions
        expandedConditions.push({ _id: condition.id });
        expandedConditions.push({ _id: new Mongo.ObjectID(condition.id) });
      }

      // Improve name search to handle nested arrays
      if (condition['name.text'] && condition['name.text'].$regex) {
        // Add variations for array access
        expandedConditions.push({ 'name.0.text': condition['name.text'] });
      }
      if (condition['name.family'] && condition['name.family'].$regex) {
        expandedConditions.push({ 'name.0.family': condition['name.family'] });
      }
      if (condition['name.given'] && condition['name.given'].$regex) {
        expandedConditions.push({ 'name.0.given': condition['name.given'] });
        expandedConditions.push({ 'name.0.given.0': condition['name.given'] });
      }
    });

    query.$or = expandedConditions;
  }

  // Log the publication request
  log.debug('[patients.search] subscription invoked', { query, options, userId: this.userId }); // phi-audit: ok

  // Role-based access control (mirrors FhirEndpoints.js pattern)
  if (this.userId) {
    const user = await Meteor.users.findOneAsync(this.userId);

    if (user) {
      const authorizedRole = getAuthorizedRole(get(user, 'roles', []));
      const caller = await resolvePublicationCaller(this.userId);
      log.debug('User authorized role:', { authorizedRole, userId: this.userId });

      // Administrators see every patient, as they do on patients.all and
      // patients.byId (publicationRules.describeCaller). Without this branch an
      // admin/sysadmin account with no clinician role fell through to the
      // patient rule below and received nothing.
      if (caller && caller.isAdministrator === true) {
        log.info('Administrator access (full) - no patient restrictions applied'); // phi-audit: ok
      } else if (authorizedRole === 'healthcare practitioner' || authorizedRole === 'healthcare provider') {
        const practitionerFullAccess = get(Meteor, 'settings.private.accessControl.practitionerFullAccess', true);

        if (practitionerFullAccess) {
          // Full access - no restrictions, query passes through as-is
          log.info('Practitioner access (full) - no patient restrictions applied'); // phi-audit: ok
        } else {
          // Assigned patients only - filter by generalPractitioner.reference
          const practitionerId = user.practitionerId;

          if (practitionerId) {
            const practitionerQuery = {
              $or: [
                // Unrestricted records are visible to all authorized users
                { 'meta.security.display': 'unrestricted' },
                // Patients explicitly assigned to this practitioner
                { 'generalPractitioner.reference': `Practitioner/${practitionerId}` },
                { 'generalPractitioner.reference': { $regex: practitionerId } }
              ]
            };

            if (Object.keys(query).length > 0) {
              query = { $and: [practitionerQuery, query] };
              log.info('Practitioner access (assigned-only) - filtering by assignment'); // phi-audit: ok
            } else {
              query = practitionerQuery;
            }
          } else {
            // Practitioner role but no practitionerId - show unrestricted only
            query = { 'meta.security.display': 'unrestricted' };
            log.warn('Practitioner role but no practitionerId - showing unrestricted only'); // phi-audit: ok
          }
        }
      } else if (authorizedRole === 'patient') {
        // Patients can ONLY see their own record
        const patientId = user.patientId;

        if (patientId) {
          const patientQuery = {
            $or: [
              { _id: patientId },
              { id: patientId }
            ]
          };

          // Handle ObjectID format
          if (/^[a-f\d]{24}$/i.test(patientId)) {
            patientQuery.$or.push({ _id: new Mongo.ObjectID(patientId) });
          }

          if (Object.keys(query).length > 0) {
            query = { $and: [patientQuery, query] };
            log.info('Patient role - combining search with patient restriction'); // phi-audit: ok
          } else {
            query = patientQuery;
            log.info('Patient role - restricting to own record', { patientId }); // phi-audit: ok
          }
        } else {
          if (!_warnedNoPatientId.has(this.userId)) {
            log.info('Patient role but no patientId - returning empty', { userId: this.userId }); // phi-audit: ok
            _warnedNoPatientId.add(this.userId);
          }
          return this.ready();
        }
      } else {
        // Unknown role - deny access
        log.warn('Unknown role - returning empty', { authorizedRole });
        return this.ready();
      }
    } else {
      log.warn('User not found - returning empty');
      return this.ready();
    }
  }

  log.debug('[patients.search] final query', { query });

  return Patients.find(query, options);
});

// Simple publication for all patients (development only)
Meteor.publish('patients.all', async function() {
  // A development convenience: never in production (decided from Meteor,
  // NODE_ENV and the settings together), and never for a signed-out caller.
  if (isProductionDeployment()) {
    log.error('patients.all publication is not available in production'); // phi-audit: ok
    return this.ready();
  }
  const caller = await resolvePublicationCaller(this.userId);
  if (!caller) {
    log.info('Authentication required for patients.all'); // phi-audit: ok
    return this.ready();
  }

  // Clinicians and administrators receive every patient; anyone else their own.
  log.debug('Publishing patients.all', { fullAccess: caller.fullAccess }); // phi-audit: ok
  return Patients.find(
    patientScopedSelector(caller, null, {}, { patientCollection: true }),
    findOptions(1000, 1000, { '_id': -1 })
  );
});

// Publication for a single patient by ID
Meteor.publish('patients.byId', async function(patientId) {
  check(patientId, String);

  const caller = await resolvePublicationCaller(this.userId);
  if (!caller) {
    log.info('Authentication required for patients.byId'); // phi-audit: ok
    return this.ready();
  }

  // A patient account may see only the records in its own patient set; a
  // clinician or administrator any. An account with no linked patient gets
  // nothing (this used to publish any record to such an account).
  const scope = publicationRules.patientScope(caller, patientId);
  if (scope.none === true) {
    log.info('patients.byId: record is outside the caller\'s patient set'); // phi-audit: ok
    return this.ready();
  }

  log.debug('Publishing patient by ID'); // phi-audit: ok

  // Build query to handle different ID formats
  const conditions = [
    { _id: patientId },
    { id: patientId }
  ];

  // If it looks like an ObjectID string, also try as ObjectID
  if (/^[a-f\d]{24}$/i.test(patientId)) {
    conditions.push({ _id: new Mongo.ObjectID(patientId) });
  }

  return Patients.find({
    $or: conditions
  }, { limit: 1 });
});

// Publication for patients assigned to a practitioner
Meteor.publish('patients.forPractitioner', async function(practitionerId) {
  check(practitionerId, Match.Maybe(String));

  const caller = await resolvePublicationCaller(this.userId);
  if (!caller) {
    log.info('Authentication required for patients.forPractitioner'); // phi-audit: ok
    return this.ready();
  }

  // The practitioner is the caller's own linked one; only a clinician or
  // administrator may name another. (Any signed-in account used to be able
  // to name any practitioner and receive that practitioner's patients.)
  let targetPractitionerId = caller.practitionerId;
  if (practitionerId && practitionerId !== caller.practitionerId) {
    targetPractitionerId = caller.fullAccess ? practitionerId : null;
  }
  if (!targetPractitionerId) {
    log.info('patients.forPractitioner: no practitioner the caller may ask for'); // phi-audit: ok
    return this.ready();
  }

  // Find patients where this practitioner is the general practitioner. The
  // practitioner is the caller's own (an account is linked to a practitioner
  // only by a clinician or administrator) or one a full-access caller named.
  return Patients.find({
    'generalPractitioner.reference': `Practitioner/${targetPractitionerId}`
  }, {
    limit: 500,
    sort: { 'name.0.family': 1, 'name.0.given.0': 1 }
  });
});

// Publication for patients in a care team
Meteor.publish('patients.forCareTeam', function(careTeamId) {
  check(careTeamId, String);

  if (!this.userId) {
    log.info('Authentication required for patients.forCareTeam'); // phi-audit: ok
    return this.ready();
  }

  // TODO: Verify that the current user is a member of this care team

  log.debug('Publishing patients for care team:', { careTeamId });

  // This would need to be implemented based on your care team structure
  // For now, return empty
  return this.ready();
});

log.info('Patient publications registered'); // phi-audit: ok
