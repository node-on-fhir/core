import { get, has } from 'lodash';
import { Meteor } from 'meteor/meteor';

import { Consents } from '../imports/lib/schemas/SimpleSchemas/Consents';
import { ValueSets } from '../imports/lib/schemas/SimpleSchemas/ValueSets';
import { CodeSystems } from '../imports/lib/schemas/SimpleSchemas/CodeSystems';

import { userIsAdminOrSysadmin } from '/server/lib/requireSigningRole.js';
import defaultAccessPolicyConsents from '/server/lib/defaultAccessPolicyConsents.json';
import consentAccessRules from '/server/lib/consentAccessRules.js';
import { resolvePublicationCaller } from '/server/publications/publicationAccess.js';

// Imported directly (not via the Meteor.ServerMethods global) because this
// module is loaded from server/main.js BEFORE server/rpc/rpcSetup.js runs.
import ServerMethods from '/imports/lib/ServerMethods.js';

const log = (Meteor.Logger ? Meteor.Logger.for('ConsentEngine') : console);

// ---------------------------------------------------------------------------
// Seeding bodies live in plain functions so the Meteor.startup boot path can
// invoke them DIRECTLY (no user context at startup — routing through the RPC
// pipeline would trip the requireAuth check).

async function initConsentEngineCodeSystems(){
  log.info('Initializing consent engine code systems....');

  let contractsignertypecodes = JSON.parse(await Assets.getTextAsync('CodeSystems/CodeSystem-contractsignertypecodes.json'));
  let practitionerRoles = JSON.parse(await Assets.getTextAsync('CodeSystems/CodeSystem-practitioner-role.json'));
  let resourceTypes = JSON.parse(await Assets.getTextAsync('CodeSystems/CodeSystem-resource-types.json'));
  let actCode = JSON.parse(await Assets.getTextAsync('CodeSystems/CodeSystem-v3-ActCode.json'));
  let confidentiality = JSON.parse(await Assets.getTextAsync('CodeSystems/CodeSystem-v3-Confidentiality-flattened.json'));
  let observationValue = JSON.parse(await Assets.getTextAsync('CodeSystems/CodeSystem-v3-ObservationValue.json'));
  let participationType = JSON.parse(await Assets.getTextAsync('CodeSystems/CodeSystem-v3-ParticipationType.json'));
  let roleClass = JSON.parse(await Assets.getTextAsync('CodeSystems/CodeSystem-v3-RoleClass-flattened.json'));
  let roleCode = JSON.parse(await Assets.getTextAsync('CodeSystems/CodeSystem-v3-RoleCode.json'));

  let codeSystemsArray = [
    contractsignertypecodes,
    practitionerRoles,
    resourceTypes,
    actCode,
    confidentiality,
    observationValue,
    participationType,
    roleClass,
    roleCode
  ];

  for (const codeSystem of codeSystemsArray) {
    if(get(codeSystem, 'resourceType') === "CodeSystem"){
      if(! await CodeSystems.findOneAsync({id: get(codeSystem, 'id')})){
        await CodeSystems.insertAsync(codeSystem)
      }
    }
  }
}

async function initConsentEngineAccessControlList(){
  log.info('Seeding the default access-policy consents....');

  // The default pack's records are kept in the Consents collection so the
  // consent pages can show them. The access list itself is built from the
  // pack (server/AccessPolicy.js), never from what is in the collection.
  for (const consent of defaultAccessPolicyConsents) {
    await Consents.upsertAsync({id: get(consent, 'id')}, {$set: consent}, {filter: false, validate: false});
  }
  log.info('Default access-policy consents seeded', { count: defaultAccessPolicyConsents.length });
}

async function initConsentEngineValueSets(){
  log.info('Init consent engine value sets....');

  let valueSetAccessibility;
  try {
    valueSetAccessibility = JSON.parse(await Assets.getTextAsync('data/vhdir-definitions/ValueSet-accessibility.json'));
  } catch (error) {
    // Assets.getTextAsync throws a raw Error when the bundled asset is absent
    throw new Meteor.Error('not-found', 'Consent-engine ValueSet asset missing from the bundle: data/vhdir-definitions/ValueSet-accessibility.json');
  }

  let valueSetsArray = [
      valueSetAccessibility
  ];

  for (const valueSet of valueSetsArray) {
      if(get(valueSet, 'resourceType') === "ValueSet"){
          if(! await ValueSets.findOneAsync({id: get(valueSet, 'id')})){
              await ValueSets.insertAsync(valueSet, {filter: false, validate: false})
          }
      }
  }
}

async function initConsentInfrastructure(){
  log.warn('Initializing consent engine infrastructure....');

  await initConsentEngineCodeSystems();
  await initConsentEngineAccessControlList();

  // await initConsentEngineValueSets();
}

// The one startup seeding pass: code systems, then the default pack's records.
Meteor.startup(async function(){
  try {
    await initConsentInfrastructure();
  } catch (error) {
    // The access list does not depend on this (it is built from the pack);
    // only the consent pages lose their seeded records.
    log.error('Could not seed the consent engine records', { message: get(error, 'message') });
  }
});

// ---------------------------------------------------------------------------
// ServerMethods registry
//
// requireAuth note: every method here historically had NO auth guard. They
// all mutate server data (consent records / seed data), so requireAuth now
// applies (the default) — behavior change from the pre-migration guard-less
// state. The startup seeding path above calls the plain functions directly
// and is unaffected.


// Who may write a consent (security sweep 2026-12-22, H-9): an administrator
// any; a clinician any patient's; anyone else only consents about their own
// patients (server/lib/consentAccessRules.js). Throws when refused.
async function consentCaller(userId) {
  const caller = await resolvePublicationCaller(userId);
  if (!caller) {
    throw new Meteor.Error('not-authorized', 'You must be signed in.');
  }
  return caller;
}
function assertAllowed(decision, action) {
  if (!decision.allowed) {
    log.warn('Consent write refused', { action: action, reason: decision.reason });
    throw new Meteor.Error('not-authorized', decision.reason);
  }
}

ServerMethods.define('consents.save', {
  description: 'Insert a FHIR Consent resource into the Consents collection',
  aliases: ['saveConsent'],
  phi: true,   // patient consent records
  // Legacy callers pass the Consent resource as a single positional object,
  // which the DDP shim hands through as the params object itself.
  schemaObject: { type: 'object' }
}, async function(params, context){
  const updatedConsent = Object.assign({}, params);
  // The Mongo _id is always the server's choice.
  delete updatedConsent._id;
  context.log.info('consents.save', { data: { id: get(updatedConsent, 'id') } });
  if(Object.keys(updatedConsent).length > 0){
    assertAllowed(consentAccessRules.mayWriteConsent(updatedConsent, await consentCaller(context.userId)), 'save');
    // Meteor v3: async insert (the legacy sync Consents.insert no longer
    // exists on the server)
    return await Consents.insertAsync(updatedConsent);
  }
  context.log.warn('consents.save called with an empty consent; nothing saved');
});

ServerMethods.define('consents.revoke', {
  description: 'Remove a Consent record by its MongoDB _id (revocation)',
  aliases: ['revokeConsent'],
  phi: true,   // patient consent records
  positionalParams: ['consentId'],
  schemaObject: {
    type: 'object',
    properties: { consentId: { type: 'string' } },
    required: ['consentId']
  }
}, async function(params, context){
  context.log.info('consents.revoke', { data: { consentId: params.consentId } });
  if(params.consentId){
    const storedConsent = await Consents.findOneAsync({ _id: params.consentId });
    if (!storedConsent) {
      throw new Meteor.Error('not-found', 'Consent not found');
    }
    assertAllowed(consentAccessRules.mayWriteConsent(storedConsent, await consentCaller(context.userId)), 'revoke');
    // Meteor v3: async remove (the legacy sync Consents.remove no longer
    // exists on the server)
    return await Consents.removeAsync({_id: params.consentId});
  }
  context.log.warn('consents.revoke called without a consent id; nothing removed');
});

// Reseeding is for administrators only.
async function requireAdministrator(context, methodName) {
  if (!(await userIsAdminOrSysadmin(context.userId))) {
    log.warn('Consent-engine seeding refused: not an administrator', { method: methodName });
    throw new Meteor.Error('not-authorized', 'Only an administrator may run ' + methodName);
  }
}

ServerMethods.define('consentEngine.initInfrastructure', {
  description: 'Seed the consent engine code systems and access control list defaults',
  aliases: ['initConsentInfrastructure']
}, async function(params, context){
  await requireAdministrator(context, 'consentEngine.initInfrastructure');
  return await initConsentInfrastructure();
});

ServerMethods.define('consentEngine.initCodeSystems', {
  description: 'Load the bundled consent engine CodeSystem resources into the database',
  aliases: ['initConsentEngineCodeSystems']
}, async function(params, context){
  await requireAdministrator(context, 'consentEngine.initCodeSystems');
  return await initConsentEngineCodeSystems();
});

ServerMethods.define('consentEngine.initAccessControlList', {
  description: 'Seed the default access-policy Consent records into the Consents collection (administrators only; the access list is built from the pack, not the collection)',
  aliases: ['initConsentEngineAccessControlList']
}, async function(params, context){
  await requireAdministrator(context, 'consentEngine.initAccessControlList');
  return await initConsentEngineAccessControlList();
});

ServerMethods.define('consentEngine.initValueSets', {
  description: 'Load the bundled consent engine ValueSet resources into the database',
  aliases: ['initConsentEngineValueSets']
}, async function(params, context){
  await requireAdministrator(context, 'consentEngine.initValueSets');
  return await initConsentEngineValueSets();
});

