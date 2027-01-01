// packages/international-patient-summary/server/methods.js

import { Meteor } from 'meteor/meteor';
import { check, Match } from 'meteor/check';
import { Random } from 'meteor/random';
import { get } from 'lodash';
import { promises as dnsPromises } from 'dns';

import { methodAccess, barePatientId } from './methodAccess.js';
import { checkLlmEndpoint, isMetadataAddress } from '../lib/llmEndpoint.js';
import { buildIpsPrompt, rehydrateDeidentifiedNarrative } from '../lib/ipsPromptBuilder.js';
import { extractNarrativeTextFromComposition } from '../lib/fhirNarrative.js';

const log = (Meteor.Logger ? Meteor.Logger.for('ips-methods') : console);

// ---------------------------------------------------------------------------
// Access rules (CareCommons security assessment 2026-12-23: NF-3, NF-10)
//
//   - Every method declares `allow`. The patient-scoped ones are
//     'authenticated' and then bound to the caller with requirePatientAccess:
//     a patient reaches only their own record, a clinician any patient they
//     can reach. Each read, save and send writes an AuditEvent.
//   - Narrative generation is bring-your-own-LLM: the caller chooses the
//     destination (a hosted API they hold a key for, or a model they run
//     locally) and the prompt carries the patient's record there. That is the
//     feature. It is scoped to the caller's own patient access, and every send
//     is audited with the destination origin (never the key or the prompt).
// ---------------------------------------------------------------------------

// Fields of a Composition a client may supply. Everything else (meta,
// identifier, id, _id) is set here.
const COMPOSITION_FIELDS = [
  'resourceType', 'status', 'type', 'category', 'subject', 'encounter', 'date',
  'author', 'title', 'confidentiality', 'attester', 'custodian', 'relatesTo',
  'event', 'section', 'language', 'text'
];

// The patient whose record a narrative prompt was built from. The client
// builds the prompt, so the server cannot inspect it; it requires the caller
// to name the patient and to have access to that patient.
async function requireGenerationAccess(context, params) {
  const patientId = barePatientId(get(params, 'patientId'));
  await methodAccess().requirePatientAccess(context, patientId);
  return patientId;
}

// A caller-supplied LLM endpoint: http(s) only, no embedded credentials, and
// never a cloud metadata address (by literal, or by what the name resolves
// to). Loopback and private addresses are allowed on purpose: a clinician's
// local Ollama is the intended use. Returns { base, origin, host }.
async function requireLlmEndpoint(rawUrl) {
  const checked = checkLlmEndpoint(rawUrl);
  if (!checked.ok) {
    throw new Meteor.Error('invalid-endpoint', checked.reason);
  }
  let addresses = [];
  try {
    addresses = await dnsPromises.lookup(checked.hostname, { all: true });
  } catch (lookupError) {
    // An unresolvable name is not a policy decision: the request below fails
    // with its own connection error, which is the message the user needs.
    log.debug('LLM endpoint host did not resolve', { host: checked.host, code: lookupError.code });
  }
  const blocked = addresses.some(function(entry) { return isMetadataAddress(get(entry, 'address')); });
  if (blocked) {
    throw new Meteor.Error('invalid-endpoint', 'That address is a cloud metadata service, not a language model endpoint.');
  }
  return checked;
}

// POST to a caller-chosen endpoint without following redirects (a redirect
// would move the prompt, and any key, to a host the user did not confirm).
async function postToLlmEndpoint(url, headers, body) {
  const result = await fetch(url, {
    method: 'POST',
    headers: headers,
    body: JSON.stringify(body),
    redirect: 'manual'
  });
  if (result.status >= 300 && result.status < 400) {
    throw new Meteor.Error('generation-failed', 'The endpoint answered with a redirect (HTTP ' + result.status + '). Enter the final address of the model server.');
  }
  return result;
}

function generationError(methodName, error) {
  if (error instanceof Meteor.Error) {
    return error;
  }
  log.error(methodName + ' failed', { message: error.message });
  return new Meteor.Error('generation-failed', error.message);
}

// rpc-migration (Loop 1): converted to Meteor.ServerMethods.define (global
// registry). The legacy 'compositions.insert' name belongs to CORE
// (imports/api/compositions/methods.js), so this package's version is the
// canonical 'ips.saveComposition' with NO legacy alias. Do not re-add an
// aliasIfFree guard here: workflow packages load BEFORE core's imports/api
// files (server/main.js line ~57 vs ~79), so the guard always sees the name
// as free, claims it, and core's later canonical define throws
// '... already defined' — which killed module evaluation for everything after
// it in server/main.js (no core methods, no publications, empty
// global.Collections). aliasIfFree is only safe for legacy names that no
// canonical definition ever claims.
// Guards deleted in favor of requireAuth (default true, except the model-config
// lookups which stay public); check() -> schemaObject; this.userId ->
// context.userId. phi:true where patient data flows.

Meteor.ServerMethods.define('ips.saveComposition', {
  description: 'Save an IPS Composition resource (adds IPS profile/identifier metadata)',
  phi: true,
  // A patient may save a summary of their OWN record; a clinician one for a
  // patient they can reach. The subject is bound to the caller below.
  allow: 'authenticated',
  positionalParams: ['composition'],
  schemaObject: {
    type: 'object',
    properties: {
      composition: {
        type: 'object',
        properties: {
          resourceType: { type: 'string' },
          status: { type: 'string' },
          type: { type: 'object' },
          subject: { type: 'object' },
          date: { type: 'string' },
          author: { type: 'array' },
          title: { type: 'string' },
          section: { type: 'array' }
        },
        required: ['resourceType', 'status', 'type', 'subject', 'date', 'author', 'title', 'section']
      }
    },
    required: ['composition']
  }
}, async function(params, context){
  const supplied = get(params, 'composition');
  const access = methodAccess();

  // Validate it's a Composition resource
  if(get(supplied, 'resourceType') !== 'Composition') {
    throw new Meteor.Error('invalid-resource', 'Resource must be a Composition');
  }

  // Build the stored document from known Composition fields only: a client
  // object is never inserted as-is, and never chooses its own _id.
  access.assertNoOperators(supplied, 'composition');
  const composition = {};
  COMPOSITION_FIELDS.forEach(function(field) {
    if (supplied[field] !== undefined) {
      composition[field] = supplied[field];
    }
  });

  // Bind the subject to the caller.
  const patientId = access.patientIdOfRecord({ subject: composition.subject });
  if (!patientId) {
    throw new Meteor.Error('invalid-params', 'The Composition subject must reference a patient.');
  }
  await access.requirePatientAccess(context, patientId);

  // Add metadata (preserving safe provenance tags if supplied)
  const rawTags = Array.isArray(get(supplied, 'meta.tag')) ? supplied.meta.tag : [];
  const safeTags = rawTags
    .filter(function(t) { return t && typeof t.code === 'string' && typeof t.system === 'string'; })
    .slice(0, 10)
    .map(function(t) {
      return {
        system: String(t.system).slice(0, 200),
        code: String(t.code).slice(0, 200),
        display: typeof t.display === 'string' ? t.display.slice(0, 200) : undefined
      };
    });

  composition.meta = {
    versionId: '1',
    lastUpdated: new Date().toISOString(),
    profile: ['http://hl7.org/fhir/uv/ips/StructureDefinition/Composition-uv-ips'],
    ...(safeTags.length > 0 ? { tag: safeTags } : {})
  };

  // Add identifier
  composition.identifier = {
    system: 'urn:oid:2.16.840.1.113883.2.4.6.3',
    value: 'IPS-' + new Date().getTime()
  };

  // The FHIR id is always generated here
  composition.id = Random.id();

  // Get the Compositions collection
  let Compositions;
  if(Package['clinical:hl7-fhir-data-infrastructure']) {
    Compositions = Package['clinical:hl7-fhir-data-infrastructure'].Compositions;
  } else if(Meteor.Collections && Meteor.Collections.Compositions) {
    Compositions = Meteor.Collections.Compositions;
  } else if(global.Collections && global.Collections.Compositions) {
    Compositions = global.Collections.Compositions;
  }

  if(!Compositions) {
    throw new Meteor.Error('collections-unavailable', 'Compositions collection is not registered');
  }

  let compositionId;
  try {
    // Insert the composition using async method
    compositionId = await Compositions.insertAsync(composition);
  } catch(error) {
    log.error('ips.saveComposition insert failed', { message: error.message });
    throw new Meteor.Error('save-failed', error.message);
  }

  log.info('IPS Composition saved', { compositionId: compositionId });
  await access.audit(context, {
    method: 'ips.saveComposition',
    action: 'create',
    patientId: patientId,
    resourceType: 'Composition',
    resourceId: compositionId,
    description: 'International Patient Summary Composition authored'
  });

  return compositionId;
});

Meteor.ServerMethods.define('mcp.generateWithWebLLM', {
  description: 'Signal the client to run IPS narrative generation locally with WebLLM',
  // The prompt is derived from patient clinical data (IPS narrative). The
  // server only echoes it back for the browser to execute: nothing is read,
  // stored or sent on. Signed-in callers only (it was public).
  phi: true,
  allow: 'authenticated',
  positionalParams: ['params'],
  schemaObject: {
    type: 'object',
    properties: {
      params: {
        type: 'object',
        properties: {
          model: { type: 'string' },
          prompt: { type: 'string' }
        },
        required: ['model', 'prompt']
      }
    },
    required: ['params']
  }
}, async function(rpcParams, context){
  const params = get(rpcParams, 'params');
  log.debug('Generating IPS narrative with WebLLM', { model: params.model });

  try {
      // For WebLLM, we need to return a message to the client to handle locally
      // since WebLLM runs in the browser
      return {
        status: 'client-side',
        message: 'WebLLM must be executed on the client side',
        model: params.model,
        prompt: params.prompt
      };
    } catch (error) {
      throw generationError('mcp.generateWithWebLLM', error);
    }
});

Meteor.ServerMethods.define('mcp.generateWithAPIKey', {
  description: 'Generate an IPS narrative via a BYOK cloud API key (Anthropic, OpenAI, Google, xAI — uses the caller\'s saved profile key when apiKey is omitted)',
  // Prompt carries patient clinical content; apiKey (if supplied) is a secret
  // that is never stored or logged.
  phi: true,
  allow: 'authenticated',
  sensitive: true,
  positionalParams: ['params'],
  schemaObject: {
    type: 'object',
    properties: {
      params: {
        type: 'object',
        properties: {
          provider: { type: 'string', enum: ['openai', 'anthropic', 'google', 'xai'] },
          model: { type: 'string' },
          apiKey: { type: 'string' },
          endpoint: { type: 'string' },
          prompt: { type: 'string' },
          patientId: { type: 'string' }
        },
        required: ['provider', 'model', 'prompt', 'patientId']
      }
    },
    required: ['params']
  }
}, async function(rpcParams, context){
  const params = get(rpcParams, 'params');
  const allowedProviders = ['openai', 'anthropic', 'google', 'xai'];
  if (allowedProviders.indexOf(params.provider) === -1) {
    throw new Meteor.Error('invalid-params', 'provider must be one of: ' + allowedProviders.join(', ') + '.');
  }
  const patientId = await requireGenerationAccess(context, params);
  const byollmk = Meteor.Byollmk;
  if (!byollmk) {
    throw new Meteor.Error('generation-failed', 'BYOLLMK runner is not loaded on this server.');
  }

  const explicitKey = get(params, 'apiKey', '');
  const resolvedKey = await byollmk.resolveApiKeyForUser(context.userId, params.provider, explicitKey);
  if (!resolvedKey) {
    throw new Meteor.Error('missing-api-key', 'No API key found for ' + params.provider + '. Save one on My Profile or enter a key.');
  }

  const defaultOrigins = {
    openai: 'https://api.openai.com',
    anthropic: 'https://api.anthropic.com',
    google: 'https://generativelanguage.googleapis.com',
    xai: 'https://api.x.ai'
  };
  const checkedDest = await byollmk.requireSafeEndpoint(params.endpoint || defaultOrigins[params.provider]);
  log.info('Generating IPS narrative with BYOK provider', {
    provider: params.provider,
    model: params.model,
    destination: checkedDest.origin,
    usedSavedKey: !explicitKey
  });

  await methodAccess().audit(context, {
    method: 'mcp.generateWithAPIKey',
    action: 'execute',
    patientId: patientId,
    resourceType: 'Composition',
    destination: checkedDest.origin,
    description: 'Patient summary prompt sent to an external language model (' + params.provider + ', ' + (explicitKey ? 'caller-supplied key' : 'saved profile key') + ')'
  });

  try {
    return await byollmk.complete({
      provider: params.provider,
      model: params.model,
      apiKey: resolvedKey,
      endpoint: params.endpoint || '',
      systemPrompt: 'You are a clinical assistant helping to generate International Patient Summary narratives. Provide professional, concise clinical summaries.',
      prompt: params.prompt,
      maxTokens: 1000,
      temperature: 0.7
    });
  } catch (error) {
    throw generationError('mcp.generateWithAPIKey', error);
  }
});

Meteor.ServerMethods.define('mcp.generateWithOllama', {
  description: 'Generate an IPS narrative via a local/remote Ollama endpoint',
  // Prompt carries patient clinical content, sent to the endpoint the caller
  // chose. Local and private addresses are allowed on purpose (a clinician's
  // own Ollama); see requireLlmEndpoint for what is refused.
  phi: true,
  allow: 'authenticated',
  positionalParams: ['params'],
  schemaObject: {
    type: 'object',
    properties: {
      params: {
        type: 'object',
        properties: {
          model: { type: 'string' },
          endpoint: { type: 'string' },
          prompt: { type: 'string' },
          patientId: { type: 'string' }
        },
        required: ['model', 'endpoint', 'prompt', 'patientId']
      }
    },
    required: ['params']
  }
}, async function(rpcParams, context){
  const params = get(rpcParams, 'params');
  const patientId = await requireGenerationAccess(context, params);
  const endpoint = await requireLlmEndpoint(params.endpoint || 'http://localhost:11434');
  log.info('Generating IPS narrative with Ollama', { model: params.model, destination: endpoint.origin });

  await methodAccess().audit(context, {
    method: 'mcp.generateWithOllama',
    action: 'execute',
    patientId: patientId,
    resourceType: 'Composition',
    destination: endpoint.origin,
    description: 'Patient summary prompt sent to a caller-chosen Ollama endpoint'
  });

  try {
    // Ollama API call
    const result = await postToLlmEndpoint(endpoint.base + '/api/generate', {
      'Content-Type': 'application/json'
    }, {
      model: params.model,
      prompt: params.prompt,
      stream: false
    });

    const data = await result.json();

    if (data.error) {
      throw new Error(typeof data.error === 'string' ? data.error : 'Ollama API error');
    }

    return data.response;

  } catch (error) {
    throw generationError('mcp.generateWithOllama', error);
  }
});

Meteor.ServerMethods.define('mcp.generateWithAzure', {
  description: 'Generate an IPS narrative via an Azure OpenAI deployment',
  // Prompt carries patient clinical content; apiKey is a caller-supplied secret
  // (used for this one request, never stored or logged). The endpoint is the
  // caller's own Azure resource.
  phi: true,
  allow: 'authenticated',
  positionalParams: ['params'],
  schemaObject: {
    type: 'object',
    properties: {
      params: {
        type: 'object',
        properties: {
          model: { type: 'string' },
          endpoint: { type: 'string' },
          apiKey: { type: 'string' },
          prompt: { type: 'string' },
          patientId: { type: 'string' }
        },
        required: ['model', 'endpoint', 'apiKey', 'prompt', 'patientId']
      }
    },
    required: ['params']
  }
}, async function(rpcParams, context){
  const params = get(rpcParams, 'params');
  const patientId = await requireGenerationAccess(context, params);
  const endpoint = await requireLlmEndpoint(params.endpoint);
  log.info('Generating IPS narrative with Azure OpenAI', { model: params.model, destination: endpoint.origin });

  await methodAccess().audit(context, {
    method: 'mcp.generateWithAzure',
    action: 'execute',
    patientId: patientId,
    resourceType: 'Composition',
    destination: endpoint.origin,
    description: 'Patient summary prompt sent to a caller-chosen Azure OpenAI endpoint (caller-supplied key)'
  });

  try {
    // Azure OpenAI API call
    const url = endpoint.base + '/openai/deployments/' + encodeURIComponent(params.model) + '/chat/completions?api-version=2023-05-15';
    const result = await postToLlmEndpoint(url, {
      'Content-Type': 'application/json',
      'api-key': params.apiKey
    }, {
      messages: [
        {
          role: 'system',
          content: 'You are a clinical assistant helping to generate International Patient Summary narratives.'
        },
        {
          role: 'user',
          content: params.prompt
        }
      ],
      temperature: 0.7,
      max_tokens: 1000
    });

    const data = await result.json();

    if (data.error) {
      throw new Error(data.error.message || 'Azure OpenAI API error');
    }

    return data.choices[0].message.content;

  } catch (error) {
    throw generationError('mcp.generateWithAzure', error);
  }
});

// Shared newest-first patient-compartment loader used by ips.fetchLinkedData,
// ips.generateNarrative, and ips.listCompositions. Always resolves the Patient
// authoritatively by MongoDB _id first (never $or on Patient lookup), then
// matches compartment references against that patient's _id and FHIR id.
const COMPARTMENT_COLLECTIONS = [
  { name: 'Conditions',           paths: ['subject.reference'],                   sort: { recordedDate: -1, onsetDateTime: -1, 'meta.lastUpdated': -1 } },
  { name: 'AllergyIntolerances',  paths: ['patient.reference'],                   sort: { recordedDate: -1, 'meta.lastUpdated': -1 } },
  { name: 'MedicationStatements', paths: ['subject.reference'],                   sort: { effectiveDateTime: -1, dateAsserted: -1, 'meta.lastUpdated': -1 } },
  { name: 'MedicationRequests',   paths: ['subject.reference'],                   sort: { authoredOn: -1, 'meta.lastUpdated': -1 } },
  { name: 'Immunizations',        paths: ['patient.reference'],                   sort: { occurrenceDateTime: -1, 'meta.lastUpdated': -1 } },
  { name: 'Observations',         paths: ['subject.reference'],                   sort: { effectiveDateTime: -1, issued: -1, 'meta.lastUpdated': -1 } },
  { name: 'Procedures',           paths: ['subject.reference'],                   sort: { performedDateTime: -1, 'performedPeriod.start': -1, 'meta.lastUpdated': -1 } },
  { name: 'DiagnosticReports',    paths: ['subject.reference'],                   sort: { effectiveDateTime: -1, issued: -1, 'meta.lastUpdated': -1 } },
  { name: 'Devices',              paths: ['patient.reference'],                   sort: { 'meta.lastUpdated': -1 } },
  { name: 'DeviceUseStatements',  paths: ['subject.reference'],                   sort: { recordedOn: -1, 'meta.lastUpdated': -1 } },
  { name: 'CarePlans',            paths: ['subject.reference'],                   sort: { 'period.start': -1, created: -1, 'meta.lastUpdated': -1 } },
  { name: 'Goals',                paths: ['subject.reference'],                   sort: { startDate: -1, 'meta.lastUpdated': -1 } },
  { name: 'Consents',             paths: ['patient.reference'],                   sort: { dateTime: -1, 'meta.lastUpdated': -1 } },
  { name: 'ClinicalImpressions',  paths: ['subject.reference'],                   sort: { date: -1, effectiveDateTime: -1, 'meta.lastUpdated': -1 } },
  { name: 'ImagingStudies',       paths: ['subject.reference'],                   sort: { started: -1, 'meta.lastUpdated': -1 } },
  { name: 'Specimens',            paths: ['subject.reference'],                   sort: { 'collection.collectedDateTime': -1, 'meta.lastUpdated': -1 } },
  { name: 'NutritionIntakes',     paths: ['subject.reference'],                   sort: { occurrenceDateTime: -1, 'meta.lastUpdated': -1 } },
  { name: 'MolecularSequences',   paths: ['patient.reference'],                   sort: { 'meta.lastUpdated': -1 } },
  { name: 'DocumentReferences',   paths: ['subject.reference'],                   sort: { date: -1, 'meta.lastUpdated': -1 }, fields: { 'content.attachment.data': 0 } }
];

async function resolveAuthoritativePatient(patientId) {
  const Patients = get(global, 'Collections.Patients');
  if (!Patients || !patientId) { return null; }
  // Authoritative lookup by MongoDB _id first; sequential fallback to FHIR id
  // only when no document has that _id.
  let patient = await Patients.findOneAsync({ _id: patientId });
  if (!patient) {
    patient = await Patients.findOneAsync({ id: patientId });
  }
  return patient || null;
}

function patientReferenceValues(patientId, patient) {
  const refs = new Set();
  if (patientId) {
    refs.add('Patient/' + patientId);
    refs.add('urn:uuid:' + patientId);
  }
  if (patient && patient._id) {
    refs.add('Patient/' + patient._id);
  }
  if (patient && patient.id) {
    refs.add('Patient/' + patient.id);
    refs.add('urn:uuid:' + patient.id);
  }
  return Array.from(refs);
}

async function loadPatientCompartment(patientId) {
  const patient = await resolveAuthoritativePatient(patientId);
  const refValues = patientReferenceValues(patientId, patient);
  const results = { Patient: patient };

  await Promise.all(COMPARTMENT_COLLECTIONS.map(async function(spec) {
    const collection = get(global, 'Collections.' + spec.name);
    if (!collection) { return; }
    const query = {};
    query[spec.paths[0]] = { $in: refValues };
    const options = { sort: spec.sort, limit: 100 };
    if (spec.fields) {
      options.fields = spec.fields;
    }
    results[spec.name] = await collection.find(query, options).fetchAsync();
  }));

  return results;
}

function getCompositionsCollection() {
  if (typeof Package !== 'undefined' && Package['clinical:hl7-fhir-data-infrastructure']) {
    return Package['clinical:hl7-fhir-data-infrastructure'].Compositions;
  }
  if (Meteor.Collections && Meteor.Collections.Compositions) {
    return Meteor.Collections.Compositions;
  }
  if (global.Collections && global.Collections.Compositions) {
    return global.Collections.Compositions;
  }
  return null;
}

Meteor.ServerMethods.define('ips.fetchLinkedData', {
  description: 'Gather all patient-compartment resources (newest first) for building an IPS/TOC summary',
  phi: true,
  // Bound to the caller below: a patient reaches only their own record set,
  // a clinician any patient they can reach, and every fetch is audited.
  allow: 'authenticated',
  positionalParams: ['patientId'],
  schemaObject: {
    type: 'object',
    properties: { patientId: { type: 'string' } },
    required: ['patientId']
  }
}, async function(params, context){
  const access = methodAccess();
  const patientId = barePatientId(get(params, 'patientId'));
  await access.requirePatientAccess(context, patientId);

  const results = await loadPatientCompartment(patientId);

  let recordCount = results.Patient ? 1 : 0;
  Object.keys(results).forEach(function(key) {
    if (Array.isArray(results[key])) { recordCount += results[key].length; }
  });
  log.debug('Fetched linked data for an IPS summary', { recordCount: recordCount });

  await access.audit(context, {
    method: 'ips.fetchLinkedData',
    action: 'read',
    patientId: patientId,
    resourceType: 'Patient',
    resourceId: patientId,
    count: recordCount,
    description: 'Patient record set read to build an International Patient Summary'
  });

  return results;
});

Meteor.ServerMethods.define('ips.generateNarrative', {
  description: 'Assemble the full patient compartment server-side, apply optional de-identification and defensive omission-aware prompting, and generate an IPS/TOC narrative.',
  phi: true,
  allow: 'authenticated',
  sensitive: true,
  schemaObject: {
    type: 'object',
    properties: {
      patientId: { type: 'string' },
      provider: { type: 'string', enum: ['anthropic', 'openai', 'google', 'xai', 'ollama', 'local-ollama', 'azure', 'azure-openai'] },
      model: { type: 'string' },
      apiKey: { type: 'string' },
      endpoint: { type: 'string' },
      format: { type: 'string', enum: ['structured', 'toc', 'clinical', 'plain'] },
      language: { type: 'string' },
      deidentify: { type: 'boolean' },
      rehydrateName: { type: 'boolean' }
    },
    required: ['patientId', 'provider', 'model']
  }
}, async function(params, context) {
  const access = methodAccess();
  const patientId = barePatientId(get(params, 'patientId'));
  await access.requirePatientAccess(context, patientId);

  const byollmk = Meteor.Byollmk;
  if (!byollmk) {
    throw new Meteor.Error('generation-failed', 'BYOLLMK runner is not loaded on this server.');
  }

  const provider = get(params, 'provider');
  const model = get(params, 'model');
  const endpoint = get(params, 'endpoint', '');
  const explicitKey = get(params, 'apiKey', '');
  const format = get(params, 'format', 'structured');
  const language = get(params, 'language', 'English');
  const deidentify = Boolean(get(params, 'deidentify', false));
  const rehydrateName = get(params, 'rehydrateName', true) !== false;
  const needsKey = provider !== 'ollama' && provider !== 'local-ollama';

  let resolvedKey = '';
  if (needsKey) {
    resolvedKey = await byollmk.resolveApiKeyForUser(context.userId, provider, explicitKey);
    if (!resolvedKey) {
      throw new Meteor.Error('missing-api-key', 'No API key found for ' + provider + '. Save one in My Profile or enter a key.');
    }
  }

  const defaultOrigins = {
    openai: 'https://api.openai.com',
    anthropic: 'https://api.anthropic.com',
    google: 'https://generativelanguage.googleapis.com',
    xai: 'https://api.x.ai',
    ollama: 'http://localhost:11434',
    'local-ollama': 'http://localhost:11434'
  };
  const checkedDest = await byollmk.requireSafeEndpoint(endpoint || defaultOrigins[provider] || '');

  const compartment = await loadPatientCompartment(patientId);
  const built = buildIpsPrompt(compartment, {
    format: format,
    language: language,
    deidentify: deidentify
  });

  log.info('Generating IPS/TOC narrative server-side', {
    provider: provider,
    model: model,
    format: format,
    language: language,
    deidentified: deidentify,
    totalResources: built.totalResources,
    destination: checkedDest.origin
  });

  await access.audit(context, {
    method: 'ips.generateNarrative',
    action: 'execute',
    patientId: patientId,
    resourceType: 'Composition',
    count: built.totalResources,
    destination: checkedDest.origin,
    description: 'IPS/TOC narrative prompt sent to ' + provider + ' (' + (deidentify ? 'de-identified' : 'identified') + ', ' + (needsKey && !explicitKey ? 'saved key' : 'caller key') + ')'
  });

  try {
    const completion = await byollmk.completeWithMeta({
      provider: provider,
      model: model,
      apiKey: resolvedKey,
      endpoint: endpoint,
      systemPrompt: built.systemPrompt,
      prompt: built.userPrompt,
      maxTokens: 6000,
      temperature: 0.4
    });

    const narrativeText = (deidentify && rehydrateName)
      ? rehydrateDeidentifiedNarrative(completion.text, built.patientDisplayName)
      : completion.text;

    return {
      narrative: narrativeText,
      truncated: Boolean(completion.truncated),
      finishReason: completion.finishReason || '',
      provider: provider,
      model: model,
      format: format,
      language: language,
      deidentified: deidentify,
      resourceCounts: built.resourceCounts,
      emptySections: built.emptySections,
      totalResources: built.totalResources,
      dateRange: built.dateRange,
      generatedAt: new Date().toISOString()
    };
  } catch (error) {
    throw generationError('ips.generateNarrative', error);
  }
});

Meteor.ServerMethods.define('ips.listCompositions', {
  description: 'List saved IPS / Transitions of Care Compositions for a patient, newest first.',
  phi: true,
  allow: 'authenticated',
  schemaObject: {
    type: 'object',
    properties: {
      patientId: { type: 'string' },
      limit: { type: 'number' }
    },
    required: ['patientId']
  }
}, async function(params, context) {
  const access = methodAccess();
  const patientId = barePatientId(get(params, 'patientId'));
  await access.requirePatientAccess(context, patientId);

  const Compositions = getCompositionsCollection();
  if (!Compositions) { return []; }

  const patient = await resolveAuthoritativePatient(patientId);
  const refValues = patientReferenceValues(patientId, patient);
  const limit = Math.min(25, Math.max(1, Number(get(params, 'limit', 15)) || 15));

  const docs = await Compositions.find(
    { 'subject.reference': { $in: refValues } },
    { sort: { date: -1, 'meta.lastUpdated': -1 }, limit: limit }
  ).fetchAsync();

  return docs.map(function(doc) {
    return {
      _id: doc._id,
      id: doc.id,
      identifier: doc.identifier || null,
      meta: doc.meta || null,
      title: doc.title || 'International Patient Summary',
      date: doc.date || get(doc, 'meta.lastUpdated', ''),
      status: doc.status || 'final',
      typeCode: get(doc, 'type.coding.0.code', ''),
      author: get(doc, 'author.0.display', ''),
      provenanceTag: get(doc, 'meta.tag.0.display', ''),
      narrative: extractNarrativeTextFromComposition(doc),
      sectionCount: Array.isArray(doc.section) ? doc.section.length : 0
    };
  });
});

Meteor.ServerMethods.define('mcp.getAvailableModels', {
  description: 'Report which IPS narrative-generation model backends are available',
  // Public config lookup: static model names and two public settings flags,
  // no patient data and no keys. The narrative dialog reads it on mount.
  requireAuth: false,
  allow: 'public'
}, function(params, context){
  // Return available models configuration
  return {
    webllm: {
      available: true,
      models: ['Mistral-7B-Instruct-v0.3', 'Llama-3.2-1B-Instruct', 'Phi-3.5-mini-instruct']
    },
    ollama: {
      available: false, // Will be checked dynamically
      endpoint: 'http://localhost:11434'
    },
    byollmk: {
      openai: get(Meteor, 'settings.public.openai.configured', false),
      anthropic: get(Meteor, 'settings.public.anthropic.configured', false)
    }
  };
});