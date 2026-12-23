// packages/patient-matching/server/rest/idiMatchEndpoint.js
//
// POST /idi/match — demographic patient match.
//
// CareCommons security assessment 2026-12-23, NF-1: this route answered anyone
// and built its Mongo selector from the request body. It now requires a
// clinician / administrator credential (server/security/requestAuthentication.js,
// 401 without one, 403 for anyone else), reduces the request to plain-string
// demographics before building a selector (lib/matchInput.js), audits each
// match, and returns match demographics only.

import { Meteor } from 'meteor/meteor';
import { WebApp } from 'meteor/webapp';
import { get } from 'lodash';
import bodyParser from 'body-parser';
import { authenticateClinicianRequest } from '../security/requestAuthentication.js';
import {
  MatchInputError, sanitizeMatchPatient, buildDemographicSelector, minimalMatchResource
} from '../../lib/matchInput.js';

const log = (Meteor.Logger ? Meteor.Logger.for('patient-matching') : console);

function respond(res, status, body, contentType) {
  res.writeHead(status, { 'Content-Type': contentType || 'application/json' });
  res.end(JSON.stringify(body));
}

// Parse JSON bodies
WebApp.connectHandlers.use('/idi/match', bodyParser.json({ limit: '100kb' }));

// IDI Patient Match REST endpoint
WebApp.connectHandlers.use('/idi/match', async function(req, res, next) {
  if (req.method !== 'POST') {
    respond(res, 405, { error: 'Method not allowed' });
    return;
  }

  try {
    const caller = await authenticateClinicianRequest(req, 'POST /idi/match');
    if (caller.status !== 200) {
      if (caller.status === 401) {
        res.setHeader('WWW-Authenticate', 'Bearer');
      }
      respond(res, caller.status, { error: caller.message });
      return;
    }

    // Reduce the request to plain-string demographics
    let patientData;
    try {
      patientData = sanitizeMatchPatient(get(req, 'body.patient'));
    } catch (inputError) {
      if (inputError instanceof MatchInputError) {
        respond(res, 400, { error: inputError.message });
        return;
      }
      throw inputError;
    }

    const firstName = get(patientData, 'name[0].given[0]', '');
    const lastName = get(patientData, 'name[0].family', '');
    const birthDate = get(patientData, 'birthDate', '');
    const gender = get(patientData, 'gender', '');
    const ssn = get(patientData, 'identifier', []).find(id => id.system === 'http://hl7.org/fhir/sid/us-ssn');

    // Every supplied demographic must agree (exact, case-insensitive names)
    const matchCriteria = buildDemographicSelector(patientData);
    if (!matchCriteria) {
      respond(res, 400, { error: 'A match needs a name or a birth date.' });
      return;
    }

    const Patients = get(Meteor, 'Collections.Patients');
    if (!Patients) {
      log.error('POST /idi/match: Patients collection not available');
      respond(res, 500, { error: 'Internal server error' });
      return;
    }

    const matches = await Patients.find(matchCriteria, { limit: 10 }).fetchAsync();

    // Calculate match confidence scores
    const scoredMatches = matches.map(patient => {
      let score = 0;

      // Name matching
      if (get(patient, 'name[0].given[0]') === firstName) score += 30;
      if (get(patient, 'name[0].family') === lastName) score += 30;

      // Date matching
      if (patient.birthDate === birthDate) score += 20;

      // Gender matching
      if (patient.gender === gender) score += 10;

      // Identifier matching (scored against the stored record; the stored
      // SSN itself is never returned)
      const patientIdentifiers = get(patient, 'identifier', []);
      if (ssn && patientIdentifiers.some(id =>
        id.system === ssn.system && id.value === ssn.value
      )) {
        score += 40;
      }

      return {
        resource: minimalMatchResource(patient),
        score: score
      };
    });

    // Sort by score descending
    scoredMatches.sort((a, b) => b.score - a.score);

    // Format response
    const response = {
      resourceType: 'Bundle',
      type: 'searchset',
      total: scoredMatches.length,
      entry: scoredMatches.map(match => ({
        resource: match.resource,
        search: {
          mode: 'match',
          score: Math.min(match.score, 100) / 100
        }
      }))
    };

    await Meteor.MethodAccess.audit({ userId: caller.userId, ip: caller.ip }, {
      method: 'patientMatching.http.idiMatch',
      action: 'execute',
      roles: caller.roles,
      resourceType: 'Patient',
      count: scoredMatches.length,
      description: 'Patient match over POST /idi/match'
    });

    respond(res, 200, response, 'application/fhir+json');

  } catch (error) {
    log.error('POST /idi/match failed', { message: error.message });
    respond(res, 500, { error: 'Internal server error' });
  }
});
