// /Volumes/SonicMagic/Code/honeycomb-public-release/packages/structured-data-capture/server/methods.js

import { Meteor } from 'meteor/meteor';
import { Mongo } from 'meteor/mongo';
import { check, Match } from 'meteor/check';
import { Random } from 'meteor/random';
import { get } from 'lodash';
import { ValidationUtils } from '../lib/ValidationUtils';
import { ResponseUtils } from '../lib/ResponseUtils';
import { PrefillUtils } from '../lib/PrefillUtils.js';
import { methodAccess, barePatientId } from './methodAccess.js';

const log = (Meteor.Logger ? Meteor.Logger.for('structured-data-capture') : console);

// Simple in-memory storage for demo purposes
// In production, this would use the existing QuestionnaireResponses collection
const responseStorage = new Map();

// ServerMethods registry (rpc migration). The legacy names were capitalized
// resource-style ('QuestionnaireResponse.*') which the canonical dotted regex
// forbids AND which are distinct from the host app's registered
// 'questionnaireResponses.*' CRUD methods — this SDC package keeps its own
// in-memory response store. Renamed to canonical 'sdc.*' names with the legacy
// names as aliases (README call sites keep working; no live-code callers).
// phi:true — QuestionnaireResponses carry patient answers. positionalParams
// preserve the legacy (arg0, arg1) signatures. this.userId -> context.userId.
//
// createResponse keeps requireAuth:false because it explicitly supports the
// allowAnonymous option (public survey submission); the conditional in-body
// guard is preserved. The other five had hard `if (!this.userId) throw` guards
// → deleted in favor of the requireAuth default (true), EXCEPT listResponses/
// exportResponse which were guard-less (list self-scopes by userId, export
// checks per-record ownership) → left at default true (behavior change noted:
// previously callable pre-auth).
//
// Access (CareCommons security assessment 2026-12-23): every method declares
// `allow`. The response store is per-author (each method checks the response's
// author against the caller), and a signed-in caller is always recorded as the
// author of what they create. sdc.prefillFromIps reads a patient's saved IPS,
// so it is bound to the caller with requirePatientAccess and audited.
Meteor.ServerMethods.define('sdc.createResponse', {
  description: 'Initialize and store a QuestionnaireResponse (supports anonymous survey submission)',
  aliases: ['QuestionnaireResponse.create'],
  phi: true,
  // Public by design: supports the allowAnonymous option for public surveys;
  // the conditional auth check is preserved in the body below. Reads nothing:
  // it stores what the caller sent and returns an id.
  requireAuth: false,
  allow: 'public',
  positionalParams: ['questionnaire', 'options'],
  schemaObject: {
    type: 'object',
    properties: { questionnaire: { type: 'object' }, options: { type: 'object' } },
    required: ['questionnaire']
  }
}, async function(params, context){
    const questionnaire = get(params, 'questionnaire');
    const options = get(params, 'options') || {};

    // Check authentication (anonymous allowed only when opted in)
    if (!context.userId && !get(options, 'allowAnonymous')) {
      throw new Meteor.Error('unauthorized', 'Must be logged in to create questionnaire response');
    }

    // Create new response
    // A signed-in caller is always the author: the author reference is what
    // update / submit / delete / export check ownership against, so it is
    // never taken from the client for a signed-in session. An anonymous
    // response can never name a real account as its author.
    const response = ResponseUtils.initializeResponse(questionnaire, {
      ...options,
      author: { reference: context.userId ? `Practitioner/${context.userId}` : 'Practitioner/anonymous' }
    });

    // Store in memory (in production, this would use the database)
    const responseId = response.id || Random.id();
    response.id = responseId;
    responseStorage.set(responseId, response);

    // Log activity
    console.log(`Created QuestionnaireResponse ${responseId} for user ${context.userId}`);

    return responseId;
});

Meteor.ServerMethods.define('sdc.updateResponse', {
  description: 'Update an owned QuestionnaireResponse in the SDC store',
  aliases: ['QuestionnaireResponse.update'],
  phi: true,
  // Own responses only: the body checks the response's author against the caller.
  allow: 'authenticated',
  positionalParams: ['responseId', 'updates'],
  schemaObject: {
    type: 'object',
    properties: { responseId: { type: 'string' }, updates: { type: 'object' } },
    required: ['responseId', 'updates']
  }
}, async function(params, context){
    const responseId = get(params, 'responseId');
    const updates = get(params, 'updates');

    // Get existing response
    const existingResponse = responseStorage.get(responseId);
    if (!existingResponse) {
      throw new Meteor.Error('not-found', 'QuestionnaireResponse not found');
    }

    // Check ownership
    const authorId = get(existingResponse, 'author.reference', '').split('/')[1];
    if (authorId !== context.userId) {
      throw new Meteor.Error('forbidden', 'Not authorized to update this response');
    }
    
    // Update modified timestamp
    updates.meta = updates.meta || {};
    updates.meta.lastUpdated = new Date().toISOString();
    
    // Update response. Ownership and identity are not updatable.
    const updatedResponse = { ...existingResponse, ...updates, id: existingResponse.id, author: existingResponse.author };
    responseStorage.set(responseId, updatedResponse);

    return 1; // Return 1 to indicate success
});

Meteor.ServerMethods.define('sdc.submitResponse', {
  description: 'Validate and mark an owned QuestionnaireResponse as completed',
  aliases: ['QuestionnaireResponse.submit'],
  phi: true,
  // Own responses only: the body checks the response's author against the caller.
  allow: 'authenticated',
  positionalParams: ['responseId', 'questionnaire'],
  schemaObject: {
    type: 'object',
    properties: { responseId: { type: 'string' }, questionnaire: { type: 'object' } },
    required: ['responseId', 'questionnaire']
  }
}, async function(params, context){
    const responseId = get(params, 'responseId');
    const questionnaire = get(params, 'questionnaire');

    // Get response
    const response = responseStorage.get(responseId);
    if (!response) {
      throw new Meteor.Error('not-found', 'QuestionnaireResponse not found');
    }

    // Check ownership
    const authorId = get(response, 'author.reference', '').split('/')[1];
    if (authorId !== context.userId) {
      throw new Meteor.Error('forbidden', 'Not authorized to submit this response');
    }
    
    // Validate response
    const validation = ValidationUtils.validateQuestionnaireResponse(questionnaire, response);
    if (!validation.valid) {
      throw new Meteor.Error('validation-failed', 'Response validation failed', validation.errors);
    }
    
    // Update status to completed
    response.status = 'completed';
    if (!response.meta) response.meta = {};
    response.meta.lastUpdated = new Date().toISOString();
    responseStorage.set(responseId, response);
    const result = 1;
    
    // Trigger any post-submission hooks
    if (Meteor.settings.questionnaire?.onSubmit) {
      Meteor.defer(function() {
        try {
          const hook = eval(Meteor.settings.questionnaire.onSubmit);
          hook(response, questionnaire);
        } catch (error) {
          console.error('Error in questionnaire submit hook:', error);
        }
      });
    }
    
    console.log(`Submitted QuestionnaireResponse ${responseId} for user ${context.userId}`);

    return result;
});

Meteor.ServerMethods.define('sdc.listResponses', {
  description: 'List the current user QuestionnaireResponses from the SDC store with optional filters',
  aliases: ['QuestionnaireResponse.list'],
  phi: true,
  // Own responses only: the body checks the response's author against the caller.
  allow: 'authenticated',
  // Was guard-less pre-migration; requireAuth now applies (default true). The
  // result self-scopes to context.userId when present.
  positionalParams: ['filters'],
  schemaObject: {
    type: 'object',
    properties: { filters: { type: 'object' } }
  }
}, async function(params, context){
    const filters = get(params, 'filters') || {};

    // Build query
    const query = {};

    // Filter by user
    if (context.userId) {
      query['author.reference'] = `Practitioner/${context.userId}`;
    }
    
    // Apply additional filters
    if (filters.questionnaire) {
      query.questionnaire = filters.questionnaire;
    }
    
    if (filters.status) {
      query.status = filters.status;
    }
    
    if (filters.subject) {
      query['subject.reference'] = filters.subject;
    }
    
    if (filters.authored) {
      query.authored = {
        $gte: filters.authored.start,
        $lte: filters.authored.end
      };
    }
    
    // Filter responses from storage
    const responses = Array.from(responseStorage.values())
      .filter(response => {
        if (query['author.reference'] && get(response, 'author.reference') !== query['author.reference']) {
          return false;
        }
        if (query.questionnaire && response.questionnaire !== query.questionnaire) {
          return false;
        }
        if (query.status && response.status !== query.status) {
          return false;
        }
        if (query['subject.reference'] && get(response, 'subject.reference') !== query['subject.reference']) {
          return false;
        }
        if (query.authored) {
          const authored = new Date(response.authored);
          const start = new Date(query.authored.$gte);
          const end = new Date(query.authored.$lte);
          if (authored < start || authored > end) {
            return false;
          }
        }
        return true;
      })
      .sort((a, b) => new Date(b.authored) - new Date(a.authored))
      .slice(0, Math.min(Number.isInteger(filters.limit) && filters.limit > 0 ? filters.limit : 100, 100));

    return responses;
});

Meteor.ServerMethods.define('sdc.deleteResponse', {
  description: 'Soft-delete an owned QuestionnaireResponse (status entered-in-error)',
  aliases: ['QuestionnaireResponse.delete'],
  phi: true,
  // Own responses only: the body checks the response's author against the caller.
  allow: 'authenticated',
  positionalParams: ['responseId'],
  schemaObject: {
    type: 'object',
    properties: { responseId: { type: 'string' } },
    required: ['responseId']
  }
}, async function(params, context){
    const responseId = get(params, 'responseId');

    // Get response
    const response = responseStorage.get(responseId);
    if (!response) {
      throw new Meteor.Error('not-found', 'QuestionnaireResponse not found');
    }

    // Check ownership
    const authorId = get(response, 'author.reference', '').split('/')[1];
    if (authorId !== context.userId) {
      throw new Meteor.Error('forbidden', 'Not authorized to delete this response');
    }
    
    // Soft delete by updating status
    response.status = 'entered-in-error';
    if (!response.meta) response.meta = {};
    response.meta.lastUpdated = new Date().toISOString();
    responseStorage.set(responseId, response);
    
    console.log(`Deleted QuestionnaireResponse ${responseId} for user ${context.userId}`);

    return 1;
});

Meteor.ServerMethods.define('sdc.exportResponse', {
  description: 'Export an owned QuestionnaireResponse as json or csv (pdf not yet implemented)',
  aliases: ['QuestionnaireResponse.export'],
  phi: true,
  // Own responses only: the body checks the response's author against the caller.
  allow: 'authenticated',
  // Was guard-less pre-migration; requireAuth now applies (default true).
  // Per-record ownership is still enforced in the body.
  positionalParams: ['responseId', 'format'],
  schemaObject: {
    type: 'object',
    properties: {
      responseId: { type: 'string' },
      format: { type: 'string', enum: ['json', 'csv', 'pdf'] }
    },
    required: ['responseId']
  }
}, async function(params, context){
    const responseId = get(params, 'responseId');
    const format = get(params, 'format') || 'json';

    // Get response
    const response = responseStorage.get(responseId);
    if (!response) {
      throw new Meteor.Error('not-found', 'QuestionnaireResponse not found');
    }

    // Check ownership
    const authorId = get(response, 'author.reference', '').split('/')[1];
    if (authorId !== context.userId) {
      throw new Meteor.Error('forbidden', 'Not authorized to export this response');
    }
    
    // Export based on format
    switch (format) {
      case 'json':
        return response;
        
      case 'csv':
        // Extract answers as flat structure
        const answers = ResponseUtils.extractAnswers(response);
        const csv = Object.entries(answers).map(([key, value]) => {
          return `"${key}","${String(value).replace(/"/g, '""')}"`;
        }).join('\n');
        return `LinkId,Answer\n${csv}`;
        
      case 'pdf':
        // This would require a PDF generation library
        throw new Meteor.Error('not-implemented', 'PDF export not yet implemented');
        
      default:
        throw new Meteor.Error('invalid-format', 'Invalid export format');
    }
});

// =============================================================================
// Smart Assistant (FillBot / Kill the Clipboard) — AI assessment prefill from
// the patient's IPS Narrative Composition + structured demographics via
// @node-on-fhir/byollmk (with legacy @orbital/mcp llm.chat fallback).
// =============================================================================

async function resolvePatientById(rawPatientId) {
  const Patients = get(Meteor, 'Collections.Patients') || get(global, 'Collections.Patients');
  if (!Patients || !rawPatientId) {
    return null;
  }
  const cleanId = barePatientId(rawPatientId);
  // Sequential _id first, FHIR id second — never $or (id-lookup rule).
  let patient = await Patients.findOneAsync({ _id: cleanId });
  if (!patient) {
    patient = await Patients.findOneAsync({ id: cleanId });
  }
  return patient || null;
}

function subjectReferencesForPatient(patient, fallbackPatientId) {
  const refs = [];
  if (patient) {
    if (patient.id) { refs.push('Patient/' + patient.id); }
    if (patient._id && refs.indexOf('Patient/' + patient._id) === -1) {
      refs.push('Patient/' + patient._id);
    }
  }
  if (fallbackPatientId && refs.indexOf('Patient/' + fallbackPatientId) === -1) {
    refs.push('Patient/' + fallbackPatientId);
  }
  return refs;
}

async function listPatientCompositions(patient, fallbackPatientId) {
  const Compositions = get(Meteor, 'Collections.Compositions') || get(global, 'Collections.Compositions');
  if (!Compositions) {
    return [];
  }
  const refs = subjectReferencesForPatient(patient, fallbackPatientId);
  if (refs.length === 0) {
    return [];
  }
  const docs = await Compositions.find(
    { 'subject.reference': { $in: refs } },
    { sort: { date: -1, 'meta.lastUpdated': -1 }, limit: 10 }
  ).fetchAsync();

  return docs.map(function(doc) {
    const narrative = PrefillUtils.extractNarrativeFromComposition(doc);
    return {
      _id: doc._id,
      id: doc.id || doc._id,
      title: get(doc, 'title') || 'International Patient Summary',
      date: get(doc, 'date') || get(doc, 'meta.lastUpdated') || '',
      hasNarrative: Boolean(narrative),
      narrativeLength: narrative ? narrative.length : 0,
      excerpt: narrative ? narrative.slice(0, 220) : '',
      narrative: narrative || ''
    };
  });
}

Meteor.ServerMethods.define('sdc.checkPrefillAvailability', {
  description: 'Report whether Smart Assistant assessment prefill is available (via @node-on-fhir/byollmk or @orbital/mcp)',
  allow: 'authenticated'
}, async function(params, context) {
  const byollmkAvailable = Boolean(Meteor.Byollmk || Meteor.ServerMethods.get('byollmk.complete'));
  const mcpAvailable = Boolean(Meteor.ServerMethods.get('llm.chat'));
  return {
    available: byollmkAvailable || mcpAvailable,
    byollmk: byollmkAvailable,
    mcp: mcpAvailable
  };
});

Meteor.ServerMethods.define('sdc.getPrefillContext', {
  description: 'Fetch available IPS Compositions and patient demographics summary for Smart Assistant assessment prefill.',
  phi: true,
  allow: 'authenticated',
  requireAuth: true,
  schemaObject: {
    type: 'object',
    properties: {
      patientId: { type: 'string' },
      compositionId: { type: 'string' }
    },
    required: ['patientId']
  }
}, async function(params, context) {
  const access = methodAccess();
  const patientId = barePatientId(get(params, 'patientId'));
  await access.requirePatientAccess(context, patientId);

  const patient = await resolvePatientById(patientId);
  const allCompositions = await listPatientCompositions(patient, patientId);
  const withNarrative = allCompositions.filter(function(c) { return c.hasNarrative; });

  const requestedId = get(params, 'compositionId', '');
  const selected = (requestedId && withNarrative.find(function(c) { return c._id === requestedId; }))
    || withNarrative[0]
    || null;

  return {
    compositions: withNarrative.map(function(c) {
      return {
        _id: c._id,
        id: c.id,
        title: c.title,
        date: c.date,
        narrativeLength: c.narrativeLength,
        excerpt: c.excerpt
      };
    }),
    selectedCompositionId: selected ? selected._id : null,
    selectedNarrative: selected ? selected.narrative : '',
    demographicsText: patient ? PrefillUtils.summarizePatientDemographics(patient) : ''
  };
});

Meteor.ServerMethods.define('sdc.prefillFromIps', {
  description: 'Prefill a FHIR Questionnaire from the patient IPS Composition narrative and demographics via @node-on-fhir/byollmk (or legacy llm.chat).',
  phi: true,
  sensitive: true,
  allow: 'authenticated',
  requireAuth: true,
  schemaObject: {
    type: 'object',
    properties: {
      questionnaire: { type: 'object' },
      patientId: { type: 'string' },
      compositionId: { type: 'string' },
      narrative: { type: 'string' },
      includeDemographics: { type: 'boolean' },
      provider: { type: 'string', enum: ['anthropic', 'openai', 'google', 'xai', 'ollama', 'local-ollama', 'azure', 'azure-openai'] },
      model: { type: 'string' },
      apiKey: { type: 'string' },
      saveKeyToProfile: { type: 'boolean' },
      endpoint: { type: 'string' }
    },
    required: ['questionnaire', 'patientId']
  }
}, async function(params, context) {
  const questionnaire = get(params, 'questionnaire');
  const access = methodAccess();
  const patientId = barePatientId(get(params, 'patientId'));
  await access.requirePatientAccess(context, patientId);

  const patient = await resolvePatientById(patientId);
  const includeDemographics = get(params, 'includeDemographics', true) !== false;

  // Narrative resolution: explicit compositionId -> latest saved IPS Composition ->
  // client-supplied Session narrative -> actionable error.
  let narrativeText = null;
  let narrativeSource = null;
  let usedCompositionId = null;
  let usedCompositionTitle = null;

  const Compositions = get(Meteor, 'Collections.Compositions') || get(global, 'Collections.Compositions');
  const requestedCompId = get(params, 'compositionId', '');
  if (Compositions) {
    let composition = null;
    if (requestedCompId) {
      const candidate = await Compositions.findOneAsync({ _id: requestedCompId });
      const allowedRefs = subjectReferencesForPatient(patient, patientId);
      if (candidate && allowedRefs.indexOf(get(candidate, 'subject.reference')) !== -1) {
        composition = candidate;
      }
    }
    if (!composition) {
      const list = await listPatientCompositions(patient, patientId);
      const first = list.find(function(c) { return c.hasNarrative; });
      if (first) {
        narrativeText = first.narrative;
        narrativeSource = 'composition';
        usedCompositionId = first._id;
        usedCompositionTitle = first.title;
      }
    } else {
      const extracted = PrefillUtils.extractNarrativeFromComposition(composition);
      if (extracted) {
        narrativeText = extracted;
        narrativeSource = 'composition';
        usedCompositionId = composition._id;
        usedCompositionTitle = get(composition, 'title') || 'International Patient Summary';
      }
    }
  } else {
    log.warn('sdc.prefillFromIps: Compositions collection not registered');
  }

  if (!narrativeText && get(params, 'narrative')) {
    narrativeText = String(get(params, 'narrative')).trim();
    if (narrativeText) {
      narrativeSource = 'session';
      usedCompositionTitle = 'Unsaved IPS Narrative (current session)';
    }
  }

  if (!narrativeText) {
    throw new Meteor.Error('no-ips-narrative',
      'No IPS Narrative Summary found for this patient. Generate and save one on the International Patient Summary page first.');
  }

  const prompt = PrefillUtils.buildPrefillPrompt(questionnaire, narrativeText, {
    patient: includeDemographics ? patient : null
  });
  const totalQuestions = PrefillUtils.flattenAnswerableItems(questionnaire).length;

  const requestedProvider = get(params, 'provider', '');
  let llmContent = '';
  let usedProvider = requestedProvider;
  let usedModel = get(params, 'model', '');
  let truncated = false;

  if (requestedProvider && Meteor.Byollmk && typeof Meteor.Byollmk.completeWithMeta === 'function') {
    const needsKey = requestedProvider !== 'ollama' && requestedProvider !== 'local-ollama';
    const explicitKey = get(params, 'apiKey', '');
    let resolvedKey = explicitKey;
    if (needsKey && typeof Meteor.Byollmk.resolveApiKeyForUser === 'function') {
      resolvedKey = await Meteor.Byollmk.resolveApiKeyForUser(context.userId, requestedProvider, explicitKey);
      if (!resolvedKey) {
        throw new Meteor.Error('missing-api-key',
          'No saved API key found for ' + requestedProvider + '. Save one in My Profile or enter a key to continue.');
      }
    }

    await access.audit(context, {
      method: 'sdc.prefillFromIps',
      action: 'execute',
      patientId: patientId,
      resourceType: 'Composition',
      description: 'Patient IPS summary (' + narrativeSource + ') sent to ' + requestedProvider + ' (' + (usedModel || 'default') + ') to prefill questionnaire'
    });

    const completion = await Meteor.Byollmk.completeWithMeta({
      userId: context.userId,
      provider: requestedProvider,
      model: usedModel,
      prompt: prompt,
      systemPrompt: PrefillUtils.PREFILL_SYSTEM_PROMPT,
      apiKey: resolvedKey,
      endpoint: get(params, 'endpoint', ''),
      maxTokens: 4096,
      temperature: 0.1
    });

    if (get(params, 'saveKeyToProfile') === true && get(params, 'apiKey') && ['anthropic', 'openai', 'google', 'xai'].indexOf(requestedProvider) !== -1) {
      try {
        await Meteor.ServerMethods.invoke('userApiKeys.save', {
          provider: requestedProvider,
          value: String(get(params, 'apiKey')).trim()
        }, { userId: context.userId });
      } catch (saveErr) {
        log.warn('sdc.prefillFromIps: failed to persist one-off key to profile', { message: saveErr.message });
      }
    }

    llmContent = get(completion, 'text', '');
    usedProvider = get(completion, 'provider', requestedProvider);
    usedModel = get(completion, 'model', usedModel);
    truncated = Boolean(get(completion, 'truncated', false));
  } else if (Meteor.ServerMethods.get('llm.chat')) {
    await access.audit(context, {
      method: 'sdc.prefillFromIps',
      action: 'execute',
      patientId: patientId,
      resourceType: 'Composition',
      description: 'Patient summary narrative (' + narrativeSource + ') read and sent to llm.chat to prefill a questionnaire'
    });

    const chat = await Meteor.ServerMethods.invoke('llm.chat',
      { message: prompt, systemPrompt: PrefillUtils.PREFILL_SYSTEM_PROMPT },
      { userId: context.userId }
    );
    llmContent = get(chat, 'content', '');
    usedProvider = get(chat, 'provider', 'mcp');
    usedModel = get(chat, 'model', '');
  } else {
    throw new Meteor.Error('feature-disabled',
      'Select an LLM provider and model in the Smart Assistant dialog to prefill this assessment.');
  }

  let answers;
  try {
    answers = PrefillUtils.parsePrefillAnswers(llmContent, questionnaire);
  } catch (err) {
    log.warn('sdc.prefillFromIps: LLM answer parse failed', { reason: String(err.message).split('\n')[0].slice(0, 80), provider: usedProvider });
    throw new Meteor.Error('prefill-parse-failed',
      'The language model returned answers that could not be parsed as JSON. Try again or pick a different model.');
  }

  log.info('sdc.prefillFromIps: prefill complete', {
    answered: answers.length,
    totalQuestions: totalQuestions,
    provider: usedProvider,
    model: usedModel,
    narrativeSource: narrativeSource
  });

  return {
    answers: answers,
    totalQuestions: totalQuestions,
    provider: usedProvider,
    model: usedModel,
    truncated: truncated,
    narrativeSource: narrativeSource,
    compositionId: usedCompositionId,
    compositionTitle: usedCompositionTitle
  };
});
