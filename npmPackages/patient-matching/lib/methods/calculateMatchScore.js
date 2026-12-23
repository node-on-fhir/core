// packages/patient-matching/lib/methods/calculateMatchScore.js
//
// rpc-migration: converted Meteor.methods -> Meteor.ServerMethods.define
// (npmPackages exemplar — GLOBAL Meteor.ServerMethods, no import). Legacy name
// 'PatientMatching.calculateMatchScore' starts uppercase (invalid canonical);
// renamed to 'patientMatching.calculateMatchScore' + alias. A pure computation
// over two supplied FHIR Patient objects (no DB read). phi: true — patient
// demographics flow through the params.
//
// CareCommons security assessment 2026-12-23 (NF-1 review of the package's
// public methods): was public with unbounded input; nothing calls it signed
// out. Now requires sign-in, and both patients go through the same
// plain-string, bounded-length reduction as a match request.
import { Meteor } from 'meteor/meteor';
import { MatchingAlgorithm } from '../utils/matchingAlgorithm';
import { sanitizeMatchPatient, sanitizeWeights } from '../matchInput.js';

Meteor.ServerMethods.define('patientMatching.calculateMatchScore', {
  description: 'Compute a probabilistic match score/confidence between two FHIR Patient records',
  aliases: ['PatientMatching.calculateMatchScore'],
  phi: true,
  allow: 'authenticated',
  positionalParams: ['patient1', 'patient2', 'options'],
  schemaObject: {
    type: 'object',
    properties: {
      patient1: { type: 'object' },
      patient2: { type: 'object' },
      options: {
        type: 'object',
        properties: {
          weights: { type: 'object' },
          includeDetails: { type: 'boolean' }
        }
      }
    },
    required: ['patient1', 'patient2']
  }
}, async function(params, context){
  const options = params.options || {};

  context.log.info('patientMatching.calculateMatchScore called');

  let patient1;
  let patient2;
  try {
    patient1 = sanitizeMatchPatient(params.patient1);
    patient2 = sanitizeMatchPatient(params.patient2);
  } catch (inputError) {
    throw new Meteor.Error('invalid-params', inputError.message);
  }

  try {
    // Use the matching algorithm utility
    const matchResult = MatchingAlgorithm.calculateMatchScore(patient1, patient2, { weights: sanitizeWeights(options.weights) });

    context.log.info('Match score calculated', {
      score: matchResult.score,
      confidence: matchResult.confidence
    });

    if (options.includeDetails) {
      return matchResult;
    } else {
      return {
        score: matchResult.score,
        confidence: matchResult.confidence
      };
    }
  } catch (error) {
    context.log.error('Error calculating match score', { error: error.message });
    throw new Meteor.Error(500, 'Failed to calculate match score');
  }
});
