// npmPackages/international-patient-summary/client/lib/narrativeEngine.js
//
// IPS narrative generation engine. Extracted verbatim from
// InternationalPatientSummaryPage.jsx (2026-06-30) so the generation flow can run
// from anywhere — it now backs the self-contained GeneratePatientNarrativeModal,
// which both the IPS page and the Chronicle workstation render.
//
// Coupling that was component-scoped in the original is resolved here against
// Session/globals: collectIPSData() reads selectedPatient(Id) from Session, and
// generateNarrative() RETURNS the narrative string (the component used to call
// setNarrativeContent) so the caller owns the editor/Session writes.
//
// constructIPSPrompt + generateWithWebLLM/BYOLLMK/Ollama/Azure below are the
// original functions, unchanged. The WebLLM path still lazy-loads @mlc-ai/web-llm
// by injecting a <script type=module> that string-imports from esm.run — not a
// bundler import, so Rspack does not process or need that dependency.

import { Meteor } from 'meteor/meteor';
import { Session } from 'meteor/session';
import { get } from 'lodash';
import { runWebLlmCompletion, inferCloudProviderFromModel } from '@node-on-fhir/byollmk';

const IPS_SYSTEM_PROMPT = 'You are a clinical assistant helping to generate International Patient Summary narratives. Provide professional, concise clinical summaries.';

export async function generateNarrative(config) {
  const mode = config.mode || config.provider;
  console.log('[narrativeEngine] generateNarrative', { mode: mode, apiProvider: config.apiProvider, model: config.model });

  // Collect IPS data and build the prompt.
  const ipsDataForPrompt = await collectIPSData();
  const prompt = constructIPSPrompt(ipsDataForPrompt);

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

  // Dispatch to the selected provider.
  let narrative = '';
  if (mode === 'webllm') {
    narrative = await runWebLlmCompletion({
      model: config.model,
      systemPrompt: IPS_SYSTEM_PROMPT,
      prompt: prompt,
      onProgress: config.onProgress
    });
  } else if (mode === 'byollmk') {
    narrative = await generateWithBYOLLMK(config, prompt);
  } else if (mode === 'local-ollama') {
    narrative = await generateWithOllama(config, prompt);
  } else if (mode === 'azure-openai') {
    narrative = await generateWithAzure(config, prompt);
  }

  // Return the narrative (or a guidance message for a minimal response). Errors
  // from the provider helpers propagate to the caller's catch.
  if (narrative && narrative.length > 50) {
    return narrative;
  }

  return 'The model provided a minimal response. This might happen when:\n'
    + '- The model is too small for the task (try a larger model like Mistral 7B)\n'
    + '- The input data is incomplete\n'
    + '- The model needs more specific prompting\n\n'
    + 'Original response: ' + narrative + '\n\n'
    + 'You may want to try a different model or check your data.';
}

// The patient whose record the prompt is built from. The server binds every
// outbound generation to this id: the caller must have access to that patient.
// MongoDB _id of the selected patient first; the Session id only when the
// full record is not in Session.
export function currentNarrativePatientId() {
  const selectedPatientMongoId = get(Session.get('selectedPatient'), '_id');
  if (selectedPatientMongoId) {
    return selectedPatientMongoId;
  }
  return Session.get('selectedPatientId') || null;
}

export async function collectIPSData() {
  const selectedPatient = Session.get('selectedPatient');
  const selectedPatientId = Session.get('selectedPatientId');

  const data = {
    patient: selectedPatient,
    sections: {}
  };

  // Collect data from each section's collection.
  if (selectedPatientId) {
    if (window.Collections?.Conditions) {
      data.sections.problems = window.Collections.Conditions.find({}).fetch();
    }
    if (window.Collections?.AllergyIntolerances) {
      data.sections.allergies = window.Collections.AllergyIntolerances.find({}).fetch();
    }
    if (window.Collections?.MedicationStatements) {
      data.sections.medications = window.Collections.MedicationStatements.find({}).fetch();
    }
  }

  return data;
}

  function constructIPSPrompt(ipsData) {
    // Extract comprehensive patient demographics
    const patient = ipsData.patient || {};
    const patientName = patient ? 
      `${get(patient, 'name[0].given[0]', '')} ${get(patient, 'name[0].family', '')}` : 
      'Unknown Patient';
    
    const birthDate = get(patient, 'birthDate', 'Unknown');
    const gender = get(patient, 'gender', 'Unknown');
    const identifiers = get(patient, 'identifier', []);
    const mrn = identifiers.find(id => id.type?.coding?.[0]?.code === 'MR')?.value || 'Not specified';
    const address = get(patient, 'address[0]', {});
    const city = get(address, 'city', '');
    const state = get(address, 'state', '');
    const country = get(address, 'country', '');
    const location = [city, state, country].filter(Boolean).join(', ') || 'Not specified';
    
    // Calculate age if birthDate is available
    let age = 'Unknown';
    if (birthDate && birthDate !== 'Unknown') {
      const birthYear = new Date(birthDate).getFullYear();
      const currentYear = new Date().getFullYear();
      age = currentYear - birthYear;
    }
    
    let prompt = `You are a clinical documentation specialist creating an International Patient Summary (IPS) narrative.

PATIENT DEMOGRAPHICS:
- Name: ${patientName}
- Date of Birth: ${birthDate} (Age: ${age})
- Gender: ${gender}
- Medical Record Number: ${mrn}
- Location: ${location}

CLINICAL DATA:
`;

    // Add problems
    if(ipsData.sections.problems?.length > 0) {
      prompt += `\nActive Problems and Conditions:\n`;
      ipsData.sections.problems.forEach(problem => {
        const condition = get(problem, 'code.coding[0].display', get(problem, 'code.text', 'Unknown'));
        const onset = get(problem, 'onsetDateTime', '');
        const status = get(problem, 'clinicalStatus.coding[0].code', 'active');
        prompt += `- ${condition}`;
        if (onset) prompt += ` (onset: ${onset})`;
        if (status !== 'active') prompt += ` [${status}]`;
        prompt += `\n`;
      });
    }

    // Add allergies
    if(ipsData.sections.allergies?.length > 0) {
      prompt += `\nAllergies and Intolerances:\n`;
      ipsData.sections.allergies.forEach(allergy => {
        const allergen = get(allergy, 'code.coding[0].display', get(allergy, 'code.text', 'Unknown'));
        const criticality = get(allergy, 'criticality', 'unknown');
        const reaction = get(allergy, 'reaction[0].manifestation[0].coding[0].display', '');
        prompt += `- ${allergen} (${criticality} criticality)`;
        if (reaction) prompt += ` - Reaction: ${reaction}`;
        prompt += `\n`;
      });
    }

    // Add medications
    if(ipsData.sections.medications?.length > 0) {
      prompt += `\nCurrent Medications:\n`;
      ipsData.sections.medications.forEach(med => {
        const medName = get(med, 'medicationCodeableConcept.coding[0].display', 
          get(med, 'medicationCodeableConcept.text', 'Unknown'));
        const dosage = get(med, 'dosage[0].text', '');
        const route = get(med, 'dosage[0].route.coding[0].display', '');
        prompt += `- ${medName}`;
        if (dosage) prompt += ` - ${dosage}`;
        if (route) prompt += ` (${route})`;
        prompt += `\n`;
      });
    }

    // Add immunizations if present
    if(ipsData.sections.immunizations?.length > 0) {
      prompt += `\nImmunizations:\n`;
      ipsData.sections.immunizations.forEach(imm => {
        const vaccine = get(imm, 'vaccineCode.coding[0].display', 'Unknown vaccine');
        const date = get(imm, 'occurrenceDateTime', '');
        prompt += `- ${vaccine}`;
        if (date) prompt += ` (${date})`;
        prompt += `\n`;
      });
    }

    // Add vital signs if present
    if(ipsData.sections.vitalSigns?.length > 0) {
      prompt += `\nRecent Vital Signs:\n`;
      ipsData.sections.vitalSigns.slice(0, 5).forEach(vital => {
        const type = get(vital, 'code.coding[0].display', 'Unknown');
        const value = get(vital, 'valueQuantity.value', '');
        const unit = get(vital, 'valueQuantity.unit', '');
        const date = get(vital, 'effectiveDateTime', '');
        prompt += `- ${type}: ${value} ${unit}`;
        if (date) prompt += ` (${date})`;
        prompt += `\n`;
      });
    }

    prompt += `
INSTRUCTIONS:
Generate a comprehensive clinical narrative that:
1. BEGINS with patient demographics (name, age, gender, location)
2. Summarizes the patient's current health status in narrative form
3. Integrates problems, medications, and allergies into a coherent clinical picture
4. Highlights critical safety information (allergies, contraindications)
5. Provides a chronological overview when relevant
6. Uses professional medical terminology appropriate for healthcare providers
7. Is suitable for international care coordination and cross-border scenarios
8. Maintains a clear, structured format with appropriate paragraphs

Format the narrative as prose paragraphs, not lists. Begin with: "This International Patient Summary presents..."

CLINICAL NARRATIVE:`;

    return prompt;
  }

  async function generateWithBYOLLMK(config, prompt) {
    const cloudProvider = config.apiProvider || inferCloudProviderFromModel(config.model);
    console.log('Generating with BYOLLMK...', { provider: cloudProvider, model: config.model, useSavedKey: Boolean(config.useSavedKey) });

    const payload = {
      provider: cloudProvider,
      model: config.model,
      prompt: prompt,
      patientId: currentNarrativePatientId()
    };
    // Only send an explicit key when the user chose to enter a one-off key;
    // otherwise the server reads the caller's saved profile key directly.
    if (!config.useSavedKey && config.apiKey) {
      payload.apiKey = config.apiKey;
    }
    if (config.endpoint) {
      payload.endpoint = config.endpoint;
    }

    return Meteor.rpc('mcp.generateWithAPIKey', { params: payload });
  }

  async function generateWithOllama(config, prompt) {
    // This would integrate with local Ollama
    console.log('Generating with Ollama...', config.model);
    
    return Meteor.rpc('mcp.generateWithOllama', {
      params: {
        model: config.model,
        endpoint: config.endpoint,
        prompt: prompt,
        patientId: currentNarrativePatientId()
      }
    });
  }

  async function generateWithAzure(config, prompt) {
    // This would integrate with Azure OpenAI
    console.log('Generating with Azure OpenAI...', config.model);
    
    return Meteor.rpc('mcp.generateWithAzure', {
      params: {
        model: config.model,
        endpoint: config.endpoint,
        apiKey: config.apiKey,
        prompt: prompt,
        patientId: currentNarrativePatientId()
      }
    });
  }
