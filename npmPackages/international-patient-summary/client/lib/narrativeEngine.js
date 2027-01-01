// npmPackages/international-patient-summary/client/lib/narrativeEngine.js
//
// IPS / Transitions of Care (TOC) narrative generation engine.
//
// - Cloud API (BYOK) & Ollama: delegates to `ips.generateNarrative` on the
//   server so the full 18-section patient compartment is loaded newest-first
//   from MongoDB, optionally de-identified, defensively prompted, audited, and
//   executed with saved profile keys without raw secrets touching the browser.
// - Browser WebLLM: fetches the same patient-scoped compartment via
//   `ips.fetchLinkedData`, builds the exact same defensive prompt with
//   `buildIpsPrompt()`, and runs locally in the browser via WebGPU.

import { Meteor } from 'meteor/meteor';
import { Session } from 'meteor/session';
import { get } from 'lodash';
import { runWebLlmCompletion, inferCloudProviderFromModel } from '@node-on-fhir/byollmk';

import {
  buildIpsPrompt,
  rehydrateDeidentifiedNarrative
} from '../../lib/ipsPromptBuilder.js';

// Authoritative patient id for the currently selected patient: MongoDB _id
// first, falling back to Session selectedPatientId only when the full patient
// document is not in Session.
export function currentNarrativePatientId() {
  const selectedPatientMongoId = get(Session.get('selectedPatient'), '_id');
  if (selectedPatientMongoId) {
    return selectedPatientMongoId;
  }
  return Session.get('selectedPatientId') || null;
}

// Fetch the full, patient-scoped compartment from the server (newest-first,
// 18 IPS collections). Never queries unfiltered Minimongo collections.
export async function collectIPSData(explicitPatientId) {
  const patientId = explicitPatientId || currentNarrativePatientId();
  if (!patientId) {
    return { Patient: Session.get('selectedPatient') || null };
  }
  try {
    const compartment = await Meteor.rpc('ips.fetchLinkedData', { patientId: patientId });
    return compartment || { Patient: Session.get('selectedPatient') || null };
  } catch (error) {
    console.error('[narrativeEngine] ips.fetchLinkedData failed:', error.reason || error.message);
    throw error;
  }
}

export async function generateNarrative(config) {
  const mode = config.mode || config.provider || 'byollmk';
  const patientId = config.patientId || currentNarrativePatientId();
  if (!patientId) {
    throw new Error('Select a patient record before generating a summary.');
  }

  const format = config.format || 'structured';
  const language = config.language || 'English';
  const deidentify = mode === 'byollmk' ? Boolean(config.deidentify) : false;

  // Optionally persist a newly entered one-off key to the user's profile first.
  if (mode === 'byollmk' && !config.useSavedKey && config.saveKeyToProfile && config.apiKey && config.apiProvider) {
    try {
      await Meteor.rpc('userApiKeys.save', {
        provider: config.apiProvider,
        value: config.apiKey
      });
    } catch (saveError) {
      console.warn('[narrativeEngine] Could not save API key to profile:', saveError.reason || saveError.message);
    }
  }

  if (mode === 'webllm') {
    if (config.onProgress) { config.onProgress('Gathering your health records…', 5); }
    const compartment = await collectIPSData(patientId);
    const built = buildIpsPrompt(compartment, {
      format: format,
      language: language,
      deidentify: false
    });

    const text = await runWebLlmCompletion({
      model: config.model,
      systemPrompt: built.systemPrompt,
      prompt: built.userPrompt,
      onProgress: config.onProgress
    });

    return {
      narrative: normalizeShortResponse(text),
      truncated: false,
      finishReason: 'stop',
      provider: 'webllm',
      model: config.model,
      format: format,
      language: language,
      deidentified: false,
      resourceCounts: built.resourceCounts,
      emptySections: built.emptySections,
      totalResources: built.totalResources,
      dateRange: built.dateRange,
      generatedAt: new Date().toISOString()
    };
  }

  // Cloud API (BYOK), Ollama, or Azure — full compartment assembly + prompt +
  // inference run server-side via ips.generateNarrative.
  const serverProvider = mode === 'local-ollama'
    ? 'local-ollama'
    : mode === 'azure-openai'
      ? 'azure-openai'
      : (config.apiProvider || inferCloudProviderFromModel(config.model));

  if (config.onProgress) {
    config.onProgress(
      'Generating ' + (format === 'toc' ? 'Transitions of Care' : 'IPS') + ' summary with ' + config.model + '…',
      35
    );
  }

  const rpcParams = {
    patientId: patientId,
    provider: serverProvider,
    model: config.model,
    format: format,
    language: language,
    deidentify: deidentify,
    rehydrateName: config.rehydrateName !== false
  };
  if (mode === 'byollmk' && !config.useSavedKey && config.apiKey) {
    rpcParams.apiKey = config.apiKey;
  }
  if (config.endpoint) {
    rpcParams.endpoint = config.endpoint;
  }

  const result = await Meteor.rpc('ips.generateNarrative', rpcParams);
  if (config.onProgress) { config.onProgress('Finalizing summary…', 100); }

  const narrativeText = normalizeShortResponse(get(result, 'narrative', ''));
  return Object.assign({}, result, {
    narrative: deidentify && config.rehydrateName !== false
      ? rehydrateDeidentifiedNarrative(narrativeText, get(result, 'patientDisplayName', ''))
      : narrativeText
  });
}

function normalizeShortResponse(narrative) {
  if (typeof narrative === 'string' && narrative.trim().length > 40) {
    return narrative.trim();
  }
  return 'The model returned a very short response. This can happen when the selected model is small or the chart has limited data.\n\n'
    + 'Original response: ' + (narrative || '(empty)') + '\n\n'
    + 'Try a larger model or review the structured sections on this page.';
}
