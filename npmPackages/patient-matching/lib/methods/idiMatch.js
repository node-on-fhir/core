// packages/patient-matching/lib/methods/idiMatch.js
//
// rpc-migration: Meteor.methods -> Meteor.ServerMethods.define (npmPackages
// exemplar — GLOBAL Meteor.ServerMethods). Legacy 'PatientMatching.idiMatch'
// renamed to 'patientMatching.idiMatch' + alias.
//
// CareCommons security assessment 2026-12-23, NF-1: this method was public and
// put the Patient the caller sent straight into a Mongo selector, so anyone
// could read every Patient record. It is now limited to clinicians and
// administrators, the request is reduced to plain-string demographics before
// a selector is built (lib/matchInput.js), each match is audited, and a result
// carries match demographics only (no SSN / licence / passport identifiers).
import { Meteor } from 'meteor/meteor';
import { MatchingAlgorithm } from '../utils/matchingAlgorithm';
import { DigitalIdGenerator } from '../utils/digitalIdGenerator';
import {
  sanitizeMatchPatient, buildCandidateSelector, clampResultCount, minimalMatchResource
} from '../matchInput.js';
import { methodAccess, patientsCollection } from '../../server/methodAccess.js';

Meteor.ServerMethods.define('patientMatching.idiMatch', {
  description: 'Run an IDI probabilistic $match against candidate Patient records and return a FHIR searchset Bundle',
  aliases: ['PatientMatching.idiMatch'],
  phi: true,
  allow: 'clinician',
  positionalParams: ['options'],
  schemaObject: {
    type: 'object',
    properties: {
      options: {
        type: 'object',
        properties: {
          patient: { type: 'object' },
          onlyCertainMatches: { type: 'boolean' },
          maxResults: { type: 'number' },
          minIAL: { type: 'string' }
        },
        required: ['patient']
      }
    },
    required: ['options']
  }
}, async function(params, context){
  const options = params.options || {};
  context.log.info('patientMatching.idiMatch called');

  const access = methodAccess();
  await access.requireClinician(context, 'Patient matching');

  let patient;
  try {
    patient = sanitizeMatchPatient(options.patient);
  } catch (inputError) {
    throw new Meteor.Error('invalid-params', inputError.message);
  }
  const selector = buildCandidateSelector(patient);
  if (!selector) {
    throw new Meteor.Error('invalid-params', 'A match needs an identifier, a name or a birth date.');
  }
  const onlyCertainMatches = options.onlyCertainMatches === true;
  const maxResults = clampResultCount(options.maxResults, 10, global.PatientMatchingConfig?.maxResults);

  const Patients = patientsCollection();

  try {
    // Find candidates
    const candidates = await Patients.find(selector, { limit: maxResults * 2 }).fetchAsync();
    context.log.debug('Found candidate patients for matching', { count: candidates.length });

    // Score each candidate
    const matchResults = [];

    for (const candidate of candidates) {
      const matchScore = MatchingAlgorithm.calculateMatchScore(patient, candidate);

      if (onlyCertainMatches && matchScore.confidence !== 'certain') {
        continue;
      }

      matchResults.push({
        patient: candidate,
        score: matchScore.score,
        confidence: matchScore.confidence,
        details: matchScore.details
      });
    }

    // Sort by score
    matchResults.sort((a, b) => b.score - a.score);

    // Limit results
    const limitedResults = matchResults.slice(0, maxResults);

    // Create FHIR Bundle response
    const bundle = {
      resourceType: 'Bundle',
      id: DigitalIdGenerator.generateMatchRequestId(),
      type: 'searchset',
      timestamp: new Date().toISOString(),
      total: limitedResults.length,
      entry: limitedResults.map(function(result) {
        const resource = minimalMatchResource(result.patient);
        return {
          fullUrl: `Patient/${resource.id}`,
          resource: resource,
          search: {
            mode: 'match',
            score: result.score,
            extension: [{
              url: 'http://hl7.org/fhir/StructureDefinition/match-confidence',
              valueCode: result.confidence
            }]
          }
        };
      })
    };

    // A clinician may match against any patient: the record of who did is the control.
    await access.audit(context, {
      method: 'patientMatching.idiMatch',
      action: 'execute',
      resourceType: 'Patient',
      count: limitedResults.length,
      description: 'Patient match (' + candidates.length + ' candidates scored, ' + limitedResults.length + ' returned)'
    });
    if (global.PatientMatchingConfig?.enableAuditLog) {
      context.log.phi('Audit log: Patient match operation', { userId: context.userId, timestamp: new Date(), matchCriteria: patient, resultsCount: limitedResults.length, topMatchScore: limitedResults[0]?.score }, { action: 'search' });
    }

    return {
      success: true,
      bundle,
      matchCount: limitedResults.length,
      timestamp: new Date()
    };
  } catch (error) {
    context.log.error('Error in patientMatching.idiMatch', { error: error?.message });
    throw new Meteor.Error(500, 'Match operation failed');
  }
});
