// packages/pacio-core/server/methods/pfeAssessment.js
//
// Server methods for PFE (Personal Functioning and Engagement) assessment
// capture, storage, and derived Observation generation.

import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';
import { Random } from 'meteor/random';
import { methodAccess, patientIdFromReference } from '../methodAccess.js';

const log = (Meteor.Logger ? Meteor.Logger.for('pfeAssessment') : console);

const PFE_OBSERVATION_PROFILE = 'http://hl7.org/fhir/us/pacio-pfe/StructureDefinition/pfe-observation-single';
const PFE_COLLECTION_PROFILE = 'http://hl7.org/fhir/us/pacio-pfe/StructureDefinition/pfe-collection';
const PROMIS10_QUESTIONNAIRE_URL = 'http://loinc.org/q/61577-3';

/**
 * Submit a completed QuestionnaireResponse with PFE profile and generate derived Observations.
 */
Meteor.ServerMethods.define('pacio.pfeAssessment.submitResponse', {
  description: 'Store a PFE QuestionnaireResponse and generate its derived Observations',
  phi: true,
  // Signed-in callers; the handler binds the response's subject (and any
  // stored response it would replace) to a patient the caller may reach.
  allow: 'authenticated',
  positionalParams: ['questionnaireResponse'],
  schemaObject: {
    type: 'object',
    properties: { questionnaireResponse: { type: 'object' } },
    required: ['questionnaireResponse']
  }
}, async function(params, context) {
    const questionnaireResponse = params.questionnaireResponse;

    context.log.info('pfeAssessment.submitResponse Submitting PFE assessment');

    // The assessment is filed under subject.reference: that must be a patient
    // this caller may reach. The document must not carry Mongo operator keys,
    // and a client-chosen id must be a plain string.
    const access = methodAccess();
    access.assertNoOperators(questionnaireResponse, 'questionnaireResponse');
    const subjectPatientId = patientIdFromReference(get(questionnaireResponse, 'subject.reference'));
    await access.requirePatientAccess(context, subjectPatientId);
    if (get(questionnaireResponse, 'id') !== undefined) {
      access.assertPlainId(questionnaireResponse.id, 'questionnaireResponse.id');
    }

    // Ensure the QR has required fields
    const qr = {
      resourceType: 'QuestionnaireResponse',
      id: get(questionnaireResponse, 'id', Random.id()),
      status: 'completed',
      questionnaire: get(questionnaireResponse, 'questionnaire', PROMIS10_QUESTIONNAIRE_URL),
      authored: get(questionnaireResponse, 'authored', new Date().toISOString()),
      subject: get(questionnaireResponse, 'subject', {}),
      author: get(questionnaireResponse, 'author', {
        reference: 'Practitioner/' + context.userId
      }),
      meta: {
        profile: ['http://hl7.org/fhir/us/pacio-pfe/StructureDefinition/pfe-questionnaire-response'],
        lastUpdated: new Date().toISOString()
      },
      item: get(questionnaireResponse, 'item', [])
    };

    qr._id = qr.id;

    const QuestionnaireResponses = get(global, 'Collections.QuestionnaireResponses');
    if (!QuestionnaireResponses || typeof QuestionnaireResponses.insertAsync !== 'function') {
      console.error('[pacio.pfeAssessment.submitResponse] QuestionnaireResponses collection not available');
      throw new Meteor.Error('collection-unavailable',
        'QuestionnaireResponses collection is not available on this server — assessment was not saved.');
    }

    try {
      // A resubmit after a failed attempt reuses the client-supplied id; treat
      // it as a replacement rather than failing on the duplicate primary key.
      const existing = await QuestionnaireResponses.findOneAsync({ _id: qr._id });
      if (existing) {
        // Replacing a stored response: it must already belong to a patient
        // the caller may reach (a client-chosen id is not a way to overwrite
        // someone else's assessment).
        await access.requireRecordAccess(context, existing);
        await QuestionnaireResponses.updateAsync({ _id: qr._id }, { $set: qr });
        console.log('[pacio.pfeAssessment.submitResponse] Replaced existing QR:', qr._id);
      } else {
        await QuestionnaireResponses.insertAsync(qr);
        console.log('[pacio.pfeAssessment.submitResponse] Stored QR:', qr._id);
      }

      // Generate derived Observations from answers
      const observations = await generateDerivedObservations(qr);

      // Store observations
      const ObservationsCollection = get(global, 'Collections.Observations');
      if (ObservationsCollection && typeof ObservationsCollection.insertAsync === 'function') {
        for (let i = 0; i < observations.length; i++) {
          await ObservationsCollection.insertAsync(observations[i]);
        }
        console.log('[pacio.pfeAssessment.submitResponse] Stored ' + observations.length + ' derived observations');
      } else {
        console.warn('[pacio.pfeAssessment.submitResponse] Observations collection not available; skipped derived observations');
      }

      await access.audit(context, {
        method: 'pacio.pfeAssessment.submitResponse',
        action: existing ? 'update' : 'create',
        patientId: subjectPatientId,
        resourceType: 'QuestionnaireResponse',
        resourceId: qr._id,
        count: observations.length,
        description: 'PFE assessment submitted (' + observations.length + ' derived observations)'
      });

      return {
        questionnaireResponseId: qr._id,
        observationCount: observations.length,
        observationIds: observations.map(function(obs) { return obs._id; })
      };
    } catch (err) {
      if (err instanceof Meteor.Error) {
        throw err;
      }
      console.error('[pacio.pfeAssessment.submitResponse] Failed:', err);
      throw new Meteor.Error('pfe-submit-failed',
        'Failed to save the assessment: ' + (err.message || 'unknown server error'));
    }
});

/**
 * Get PFE assessments for a patient.
 */
Meteor.ServerMethods.define('pacio.pfeAssessment.getAssessments', {
  description: 'Fetch a patient\'s PFE QuestionnaireResponses, newest first',
  phi: true,
  // Signed-in callers; the handler binds patientId to the caller's patient access.
  allow: 'authenticated',
  positionalParams: ['patientId'],
  schemaObject: {
    type: 'object',
    properties: { patientId: { type: 'string' } },
    required: ['patientId']
  }
}, async function(params, context) {
    const patientId = params.patientId;

    context.log.debug('pfeAssessment.getAssessments Fetching for patient', { patientId });

    const access = methodAccess();
    await access.requirePatientAccess(context, patientId);

    const QuestionnaireResponses = get(global, 'Collections.QuestionnaireResponses');
    if (!QuestionnaireResponses) {
      return [];
    }

    const query = {
      'subject.reference': { $in: ['Patient/' + patientId, 'urn:uuid:' + patientId] }
    };

    const assessments = await QuestionnaireResponses.find(query, { sort: { authored: -1 } }).fetchAsync();
    await access.audit(context, {
      method: 'pacio.pfeAssessment.getAssessments',
      action: 'read',
      patientId: patientId,
      resourceType: 'QuestionnaireResponse',
      count: assessments.length,
      description: 'PFE assessments read (' + assessments.length + ')'
    });
    return assessments;
});

/**
 * Generate a FHIR Bundle with QuestionnaireResponses and derived Observations for export.
 */
Meteor.ServerMethods.define('pacio.pfeAssessment.generateBundle', {
  description: 'Build a transaction Bundle of a patient\'s PFE responses and derived Observations',
  phi: true,
  // Signed-in callers; the handler binds patientId to the caller's patient
  // access and audits the export.
  allow: 'authenticated',
  positionalParams: ['patientId'],
  schemaObject: {
    type: 'object',
    properties: { patientId: { type: 'string' } },
    required: ['patientId']
  }
}, async function(params, context) {
    const patientId = params.patientId;

    context.log.debug('pfeAssessment.generateBundle Generating bundle for patient', { patientId });

    const access = methodAccess();
    await access.requirePatientAccess(context, patientId);

    const patientRef = 'Patient/' + patientId;
    const entries = [];

    // Get QuestionnaireResponses
    const QuestionnaireResponses = get(global, 'Collections.QuestionnaireResponses');
    if (QuestionnaireResponses) {
      const qrs = await QuestionnaireResponses.find({
        'subject.reference': { $in: [patientRef, 'urn:uuid:' + patientId] }
      }).fetchAsync();

      qrs.forEach(function(qr) {
        entries.push({
          fullUrl: 'urn:uuid:' + get(qr, 'id', qr._id),
          resource: qr,
          request: { method: 'POST', url: 'QuestionnaireResponse' }
        });
      });
    }

    // Get PFE Observations
    const Observations = get(global, 'Collections.Observations');
    if (Observations) {
      const obs = await Observations.find({
        'subject.reference': { $in: [patientRef, 'urn:uuid:' + patientId] },
        'meta.profile': { $in: [PFE_OBSERVATION_PROFILE, PFE_COLLECTION_PROFILE] }
      }).fetchAsync();

      obs.forEach(function(ob) {
        entries.push({
          fullUrl: 'urn:uuid:' + get(ob, 'id', ob._id),
          resource: ob,
          request: { method: 'POST', url: 'Observation' }
        });
      });
    }

    const bundle = {
      resourceType: 'Bundle',
      id: Random.id(),
      type: 'transaction',
      timestamp: new Date().toISOString(),
      entry: entries
    };

    await access.audit(context, {
      method: 'pacio.pfeAssessment.generateBundle',
      action: 'read',
      patientId: patientId,
      resourceType: 'Bundle',
      count: entries.length,
      description: 'PFE assessment bundle generated (' + entries.length + ' resources)'
    });

    return bundle;
});

/**
 * Resolve the collection Observation code for a questionnaire.
 * PROMIS-10 uses its hardcoded LOINC panel code; other questionnaires
 * (WHODAS, GAD-7, PHQ-9, ... from the sample data depot) are looked up by
 * canonical URL in the Questionnaires collection and coded from
 * Questionnaire.code. Falls back to a generic survey code.
 */
async function resolveCollectionCode(questionnaireUrl) {
  if (!questionnaireUrl || questionnaireUrl === PROMIS10_QUESTIONNAIRE_URL) {
    return {
      coding: [{
        system: 'http://loinc.org',
        code: '61577-3',
        display: 'PROMIS-10 Global Health'
      }],
      text: 'PROMIS-10 Global Health'
    };
  }

  const Questionnaires = get(global, 'Collections.Questionnaires');
  if (Questionnaires) {
    const questionnaire = await Questionnaires.findOneAsync({ url: questionnaireUrl });
    if (questionnaire) {
      const codings = get(questionnaire, 'code', []);
      const title = get(questionnaire, 'title', get(questionnaire, 'name', questionnaireUrl));
      if (codings.length > 0) {
        return { coding: codings, text: title };
      }
      console.warn('[pacio.pfeAssessment] Questionnaire has no code element:', questionnaireUrl);
      return { text: title };
    }
    console.warn('[pacio.pfeAssessment] Questionnaire not found by url:', questionnaireUrl);
  } else {
    console.warn('[pacio.pfeAssessment] Questionnaires collection not available');
  }

  return { text: 'Assessment: ' + questionnaireUrl };
}

/**
 * Generate derived FHIR Observations from a QuestionnaireResponse.
 * Creates one Observation per answer item plus a collection Observation.
 * PROMIS-10 additionally gets physical/mental health score components.
 */
async function generateDerivedObservations(questionnaireResponse) {
  const observations = [];
  const items = get(questionnaireResponse, 'item', []);
  const subject = get(questionnaireResponse, 'subject', {});
  const authored = get(questionnaireResponse, 'authored', new Date().toISOString());
  const questionnaireUrl = get(questionnaireResponse, 'questionnaire', PROMIS10_QUESTIONNAIRE_URL);
  const isPromis10 = questionnaireUrl === PROMIS10_QUESTIONNAIRE_URL;

  // Track scores for T-score calculation
  let physicalHealthItems = [];
  let mentalHealthItems = [];

  items.forEach(function(item) {
    const linkId = get(item, 'linkId', '');
    const answerCoding = get(item, 'answer[0].valueCoding', null);
    const answerValue = get(item, 'answer[0]');

    if (!answerValue) return;

    // Extract ordinal value from coding extensions
    let ordinalValue = null;
    if (answerCoding) {
      const extensions = get(answerCoding, 'extension', []);
      const ordinalExt = extensions.find(function(ext) {
        return get(ext, 'url', '').includes('ordinalValue');
      });
      ordinalValue = get(ordinalExt, 'valueDecimal', null);
    }

    // Create individual observation
    const obsId = Random.id();
    const obs = {
      resourceType: 'Observation',
      _id: obsId,
      id: obsId,
      meta: {
        profile: [PFE_OBSERVATION_PROFILE],
        lastUpdated: new Date().toISOString()
      },
      status: 'final',
      category: [{
        coding: [{
          system: 'http://terminology.hl7.org/CodeSystem/observation-category',
          code: 'survey',
          display: 'Survey'
        }]
      }],
      code: {
        coding: get(item, 'code', [{ system: 'http://loinc.org', code: linkId }]),
        text: get(item, 'text', '')
      },
      subject: subject,
      effectiveDateTime: authored,
      derivedFrom: [{
        reference: 'QuestionnaireResponse/' + get(questionnaireResponse, 'id', questionnaireResponse._id)
      }]
    };

    // Set the value based on answer type
    if (answerCoding) {
      obs.valueCodeableConcept = {
        coding: [answerCoding],
        text: get(answerCoding, 'display', '')
      };
    } else if (get(answerValue, 'valueString')) {
      obs.valueString = answerValue.valueString;
    } else if (get(answerValue, 'valueInteger') !== undefined) {
      obs.valueInteger = answerValue.valueInteger;
    }

    observations.push(obs);

    // Categorize for T-score calculation
    // PROMIS-10: items 03, 06, 07, 08 are physical; items 02, 04, 05, 10 are mental
    // Item 01 is global health, 09 is social
    if (['promis10-03', 'promis10-06', 'promis10-07', 'promis10-08'].indexOf(linkId) !== -1) {
      physicalHealthItems.push(ordinalValue);
    }
    if (['promis10-02', 'promis10-04', 'promis10-05', 'promis10-10'].indexOf(linkId) !== -1) {
      mentalHealthItems.push(ordinalValue);
    }
  });

  // Create collection observation summarizing the assessment
  const collectionId = Random.id();
  const collectionObs = {
    resourceType: 'Observation',
    _id: collectionId,
    id: collectionId,
    meta: {
      profile: [PFE_COLLECTION_PROFILE],
      lastUpdated: new Date().toISOString()
    },
    status: 'final',
    category: [{
      coding: [{
        system: 'http://terminology.hl7.org/CodeSystem/observation-category',
        code: 'survey',
        display: 'Survey'
      }]
    }],
    code: await resolveCollectionCode(questionnaireUrl),
    subject: subject,
    effectiveDateTime: authored,
    hasMember: observations.map(function(obs) {
      return { reference: 'Observation/' + obs.id };
    }),
    derivedFrom: [{
      reference: 'QuestionnaireResponse/' + get(questionnaireResponse, 'id', questionnaireResponse._id)
    }]
  };

  // PROMIS-10 score components (instrument-specific; other questionnaires
  // get per-item observations + the collection, without scoring)
  if (isPromis10) {
    const physicalRawScore = physicalHealthItems.reduce(function(sum, v) { return sum + (v || 0); }, 0);
    const mentalRawScore = mentalHealthItems.reduce(function(sum, v) { return sum + (v || 0); }, 0);

    collectionObs.component = [
      {
        code: {
          coding: [{
            system: 'http://loinc.org',
            code: '71969-0',
            display: 'PROMIS-10 Global Physical Health score'
          }],
          text: 'Global Physical Health T-Score'
        },
        valueQuantity: {
          value: physicalRawScore,
          unit: '{score}',
          system: 'http://unitsofmeasure.org',
          code: '{score}'
        }
      },
      {
        code: {
          coding: [{
            system: 'http://loinc.org',
            code: '71967-4',
            display: 'PROMIS-10 Global Mental Health score'
          }],
          text: 'Global Mental Health T-Score'
        },
        valueQuantity: {
          value: mentalRawScore,
          unit: '{score}',
          system: 'http://unitsofmeasure.org',
          code: '{score}'
        }
      }
    ];
  }

  observations.push(collectionObs);

  return observations;
}
