// packages/patient-matching/server/fhir/IdiMatchOperation.js
//
// POST /fhir/Patient/$match — FHIR Patient $match operation.
//
// CareCommons security assessment 2026-12-23, NF-1: this route answered anyone
// and put request text into `new RegExp(...)` unescaped. It now requires a
// clinician / administrator credential (server/security/requestAuthentication.js,
// 401 without one, 403 for anyone else), reduces the request to plain-string
// demographics before building a selector (lib/matchInput.js, names escaped),
// audits each match, and returns match demographics only.

import { Meteor } from 'meteor/meteor';
import { WebApp } from 'meteor/webapp';
import { get } from 'lodash';
import { IdiPatient } from './IdiPatient';
import { auditMatchOperation } from '../security/auditLogging';
import bodyParser from 'body-parser';
import { authenticateClinicianRequest } from '../security/requestAuthentication.js';
import {
  MatchInputError, sanitizeMatchPatient, buildDemographicSelector, clampResultCount, minimalMatchResource
} from '../../lib/matchInput.js';

const log = (Meteor.Logger ? Meteor.Logger.for('patient-matching') : console);

function outcome(res, status, code, diagnostics) {
  res.writeHead(status, { 'Content-Type': 'application/fhir+json' });
  res.end(JSON.stringify({
    resourceType: 'OperationOutcome',
    issue: [{
      severity: 'error',
      code: code,
      diagnostics: diagnostics
    }]
  }));
}

function parameterNamed(parameters, name) {
  const list = Array.isArray(get(parameters, 'parameter')) ? parameters.parameter : [];
  return list.find(function(parameter) { return get(parameter, 'name') === name; });
}

// Parse JSON bodies for the match operation
WebApp.connectHandlers.use('/fhir/Patient/$match', bodyParser.json({ limit: '100kb', type: ['application/json', 'application/fhir+json'] }));

// FHIR Patient $match operation implementation
WebApp.connectHandlers.use('/fhir/Patient/$match', async function(req, res, next) {
  if (req.method !== 'POST') {
    outcome(res, 405, 'not-supported', 'Method not allowed. Use POST for $match operation.');
    return;
  }

  try {
    const caller = await authenticateClinicianRequest(req, 'POST /fhir/Patient/$match');
    if (caller.status !== 200) {
      if (caller.status === 401) {
        res.setHeader('WWW-Authenticate', 'Bearer');
      }
      outcome(res, caller.status, caller.status === 401 ? 'login' : (caller.status === 403 ? 'forbidden' : 'transient'), caller.message);
      return;
    }

    // Extract parameters from request
    const parameters = req.body;
    if (get(parameters, 'resourceType') !== 'Parameters') {
      outcome(res, 400, 'invalid', 'Expected Parameters resource');
      return;
    }

    const rawPatient = get(parameterNamed(parameters, 'resource'), 'resource');
    if (get(rawPatient, 'resourceType') !== 'Patient') {
      outcome(res, 400, 'invalid', 'Patient resource parameter required');
      return;
    }

    // Reduce the request to plain-string demographics
    let patientResource;
    try {
      patientResource = sanitizeMatchPatient(rawPatient);
    } catch (inputError) {
      if (inputError instanceof MatchInputError) {
        outcome(res, 400, 'invalid', inputError.message);
        return;
      }
      throw inputError;
    }

    // Extract match parameters
    const onlyCertainMatches = get(parameterNamed(parameters, 'onlyCertainMatches'), 'valueBoolean') === true;
    const matchCount = clampResultCount(get(parameterNamed(parameters, 'count'), 'valueInteger'), 10);

    // Validate patient for matching
    const validation = IdiPatient.validateForMatching(patientResource);
    if (!validation.valid) {
      outcome(res, 400, 'invalid', `Invalid patient data: ${validation.errors.join(', ')}`);
      return;
    }

    // Build MongoDB query: name contains (escaped, case-insensitive), exact
    // birth date and gender
    const query = buildDemographicSelector(patientResource, { contains: true });
    if (!query) {
      outcome(res, 400, 'invalid', 'A match needs a name or a birth date.');
      return;
    }

    const Patients = get(Meteor, 'Collections.Patients');
    if (!Patients) {
      log.error('POST /fhir/Patient/$match: Patients collection not available');
      outcome(res, 500, 'exception', 'Internal server error');
      return;
    }

    // Find potential matches
    const potentialMatches = await Patients.find(query, {
      limit: matchCount * 2 // Get more to filter by score
    }).fetchAsync();

    // Score and rank matches
    const scoredMatches = potentialMatches.map(match => ({
      patient: match,
      score: IdiPatient.calculateMatchScore(patientResource, match)
    }));

    // Sort by score
    scoredMatches.sort((a, b) => b.score - a.score);

    // Filter by certainty if requested
    let finalMatches = scoredMatches;
    if (onlyCertainMatches) {
      finalMatches = scoredMatches.filter(m => m.score >= 80);
    }

    // Limit to requested count
    finalMatches = finalMatches.slice(0, matchCount);

    // Build response bundle
    const responseBundle = {
      resourceType: 'Bundle',
      type: 'searchset',
      total: finalMatches.length,
      entry: finalMatches.map(function(match) {
        const resource = minimalMatchResource(match.patient);
        return {
          fullUrl: `${Meteor.absoluteUrl()}fhir/Patient/${resource.id}`,
          resource: resource,
          search: {
            extension: [{
              url: 'http://hl7.org/fhir/StructureDefinition/match-grade',
              valueCode: match.score >= 80 ? 'certain' : match.score >= 60 ? 'probable' : 'possible'
            }],
            mode: 'match',
            score: match.score / 100
          }
        };
      })
    };

    // Audit the match operation: the host's AuditEvent trail, and this
    // package's own match log
    await Meteor.MethodAccess.audit({ userId: caller.userId, ip: caller.ip }, {
      method: 'patientMatching.http.fhirMatch',
      action: 'execute',
      roles: caller.roles,
      resourceType: 'Patient',
      count: finalMatches.length,
      description: 'Patient match over POST /fhir/Patient/$match'
    });
    await auditMatchOperation({
      userId: caller.userId,
      ipAddress: caller.ip,
      operation: 'match',
      patientData: patientResource,
      matchCount: finalMatches.length,
      timestamp: new Date()
    });

    // Return response
    res.writeHead(200, { 'Content-Type': 'application/fhir+json' });
    res.end(JSON.stringify(responseBundle));

  } catch (error) {
    log.error('POST /fhir/Patient/$match failed', { message: error.message });
    outcome(res, 500, 'exception', 'Internal server error');
  }
});
