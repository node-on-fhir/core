import { Meteor } from 'meteor/meteor';
import { Random } from 'meteor/random';
import { WebApp } from "meteor/webapp";

import express from 'express';
import bodyParser from 'body-parser';
import querystring from 'querystring';


import RestHelpers from './RestHelpers.js';
import { SearchParametersEngine } from './SearchParametersEngine.js';
// Default-import + destructure (CJS module.exports, not ESM named exports —
// matches imports/lib/loggerRedact.js usage).
import patientCompartmentModule from './lib/patientCompartment.js';
const { isCompartmentExempt, recordMatchesCompartment, buildPatientCompartmentQuery } = patientCompartmentModule;
import writeSanitizationModule from './lib/writeSanitization.js';
import inboundRequestRedaction from './lib/inboundRequestRedaction.js';
import provenanceVerification from './lib/provenanceVerification.js';
import { currentSigningAlgorithm } from './lib/signingAlgorithmStore.js';
import { getMlDsaSigningKey } from './lib/mlDsaKeyStore.js';
const { governSecurityLabels } = writeSanitizationModule;
import writeAuthorization from './lib/writeAuthorization.js';

import { get, has, set, unset, cloneDeep, capitalize, findIndex, countBy, escapeRegExp } from 'lodash';
import moment from 'moment';

import { OAuthClients } from '../imports/collections/OAuthClients.js';
import OAuthServerConfig from './OAuthServer.js';



import jwt from 'jsonwebtoken';
import tokenSigner from '/server/lib/TokenSigner.js';
import forge from 'node-forge';

import { Bundle } from '../imports/lib/schemas/SimpleSchemas/Bundles'

import { AllergyIntolerances } from '../imports/lib/schemas/SimpleSchemas/AllergyIntolerances';
import { AuditEvents } from '../imports/lib/schemas/SimpleSchemas/AuditEvents';
import { Bundles } from '../imports/lib/schemas/SimpleSchemas/Bundles';
import { CarePlans } from '../imports/lib/schemas/SimpleSchemas/CarePlans';
import { CareTeams } from '../imports/lib/schemas/SimpleSchemas/CareTeams';
import { CodeSystems } from '../imports/lib/schemas/SimpleSchemas/CodeSystems';
import { Communications } from '../imports/lib/schemas/SimpleSchemas/Communications';
import { CommunicationRequests } from '../imports/lib/schemas/SimpleSchemas/CommunicationRequests';
import { Compositions } from '../imports/lib/schemas/SimpleSchemas/Compositions';
import { Consents } from '../imports/lib/schemas/SimpleSchemas/Consents';
import { Conditions } from '../imports/lib/schemas/SimpleSchemas/Conditions';
import { Coverages } from '../imports/lib/schemas/SimpleSchemas/Coverages';
import { Devices } from '../imports/lib/schemas/SimpleSchemas/Devices';
import { DiagnosticReports } from '../imports/lib/schemas/SimpleSchemas/DiagnosticReports';
import { DocumentReferences } from '../imports/lib/schemas/SimpleSchemas/DocumentReferences';
import { Encounters } from '../imports/lib/schemas/SimpleSchemas/Encounters';
import { Endpoints } from '../imports/lib/schemas/SimpleSchemas/Endpoints';
import { Goals } from '../imports/lib/schemas/SimpleSchemas/Goals';
import { Groups } from '../imports/lib/schemas/SimpleSchemas/Groups';
import { HealthcareServices } from '../imports/lib/schemas/SimpleSchemas/HealthcareServices';
import { ImagingStudies } from '../imports/lib/schemas/SimpleSchemas/ImagingStudies';
import { Immunizations } from '../imports/lib/schemas/SimpleSchemas/Immunizations';
import { InsurancePlans } from '../imports/lib/schemas/SimpleSchemas/InsurancePlans';
import { Lists } from '../imports/lib/schemas/SimpleSchemas/Lists';
import { Locations } from '../imports/lib/schemas/SimpleSchemas/Locations';
import { Medications } from '../imports/lib/schemas/SimpleSchemas/Medications';
import { MedicationDispenses } from '../imports/lib/schemas/SimpleSchemas/MedicationDispenses';
import { MedicationOrders } from '../imports/lib/schemas/SimpleSchemas/MedicationOrders';
import { MedicationRequests } from '../imports/lib/schemas/SimpleSchemas/MedicationRequests';
import { Measures } from '../imports/lib/schemas/SimpleSchemas/Measures';
import { MeasureReports } from '../imports/lib/schemas/SimpleSchemas/MeasureReports';
import { Medias } from '../imports/lib/schemas/SimpleSchemas/Medias';
import { NutritionOrders } from '../imports/lib/schemas/SimpleSchemas/NutritionOrders';
import { NutritionIntakes } from '../imports/lib/schemas/SimpleSchemas/NutritionIntakes';
import { Networks } from '../imports/lib/schemas/SimpleSchemas/Networks';
import { Observations } from '../imports/lib/schemas/SimpleSchemas/Observations';
import { OrganizationAffiliations } from '../imports/lib/schemas/SimpleSchemas/OrganizationAffiliations';
import { Organizations } from '../imports/lib/schemas/SimpleSchemas/Organizations';
import { Patients } from '../imports/lib/schemas/SimpleSchemas/Patients';
import { Practitioners } from '../imports/lib/schemas/SimpleSchemas/Practitioners';
import { PractitionerRoles } from '../imports/lib/schemas/SimpleSchemas/PractitionerRoles';
import { Procedures } from '../imports/lib/schemas/SimpleSchemas/Procedures';
import { Provenances } from '../imports/lib/schemas/SimpleSchemas/Provenances';
import { Questionnaires } from '../imports/lib/schemas/SimpleSchemas/Questionnaires';
import { QuestionnaireResponses } from '../imports/lib/schemas/SimpleSchemas/QuestionnaireResponses';
import { Restrictions } from '../imports/lib/schemas/SimpleSchemas/Restrictions';
import { RelatedPersons } from '../imports/lib/schemas/SimpleSchemas/RelatedPersons';
import { RiskAssessments } from '../imports/lib/schemas/SimpleSchemas/RiskAssessments';
import { ResearchSubjects } from '../imports/lib/schemas/SimpleSchemas/ResearchSubjects';
import { ResearchStudies } from '../imports/lib/schemas/SimpleSchemas/ResearchStudies';
import { SearchParameters } from '../imports/lib/schemas/SimpleSchemas/SearchParameters';
import { ServiceRequests } from '../imports/lib/schemas/SimpleSchemas/ServiceRequests';
import { Specimens } from '../imports/lib/schemas/SimpleSchemas/Specimens';
import { StructureDefinitions } from '../imports/lib/schemas/SimpleSchemas/StructureDefinitions';
import { Subscriptions } from '../imports/lib/schemas/SimpleSchemas/Subscriptions';
import { Tasks } from '../imports/lib/schemas/SimpleSchemas/Tasks';
import { ValueSets } from '../imports/lib/schemas/SimpleSchemas/ValueSets';

import FhirUtilities from '../imports/lib/FhirUtilities.js';

// Link-aware READ fan-out (design v2 PR8). resolvePatientSet computes an
// interactive account's link-resolved PatientSet; patientSetFanOut.shouldFanOut
// is the pure, compliance-gated decision (interactive-only + setting-on +
// target-in-set) for whether to widen $everything across that set. NEVER applied
// to OAuth/SMART token requests (certification surface).
import { resolvePatientSet } from '../imports/lib/resolvePatientSet.js';
import patientSetFanOut from '../imports/lib/patientSetFanOut.js';

//------------------------------------------------------------------------------------------
// Shared Auth Module (rate limiter, ACL, auth functions, granular scopes)
// Extracted to server/lib/FhirAuth.js so DicomEndpoints can share the same security pipeline

import {
  limiter,
  acl, initializeAccessControl, accessControlList, accessControlListsInitialized,
  getAuthorizedRole, parseUserAuthorization, isAuthorized, isResourceScopeAuthorized,
  parseGranularScope, getGranularFiltersForResource, resourceMatchesGranularFilter,
  codeableConceptMatchesValue, applyGranularScopeFilters
} from './lib/FhirAuth.js';

import { corsMiddleware, getCorsConfig } from './lib/Cors.js';

//------------------------------------------------------------------------------------------
// Accounts Subsystem 
// Access the Mongo database directly; 
// we want to fully integrate with @accountsjs
// and that means getting user sessions!

import mongoose from 'mongoose';
import { AccountsServer } from '@accounts/server';
import { Mongo } from '@accounts/mongo';

const log = Meteor.Logger.for('FhirEndpoints');


Meteor.startup(async function(){
  mongoose.connect(process.env.MONGO_URL, {
    useUnifiedTopology: true,
    useNewUrlParser: true
  });

  const db = mongoose.connection;
  let accountsMongo = new Mongo(db, {
    // options
  });

  let accountsServer = new AccountsServer(
    {
      db: accountsMongo,
      tokenSecret: get(Meteor, 'settings.private.accountServerTokenSecret', Random.secret())
    }
  );

  // wrapMeteorServer(Meteor, accountsServer);
});

// ACL, rate limiter, auth functions, and granular scopes are now imported from ./lib/FhirAuth.js
// (see import block above)

//------------------------------------------------------------------------------------------




// console.log("&&&&&&&&&&", OAuthClientComponents.OAuthClients)

// import { create } from 'ipfs-http-client';

// import * as IPFS from 'ipfs-core';
// import { AbortController } from "node-abort-controller";
// import { concat } from 'uint8arrays/concat';
// import { toString } from 'uint8arrays/to-string';

let defaultQuery = {};
let defaultOptions = {
    limit: get(Meteor, 'settings.private.fhir.publicationLimit', 1000)
}
if(get(Meteor, 'settings.private.accessControl.enableHttpAccessRestrictions')){
  defaultOptions.fields = {
      address: 0
  };
}

let ipfsNode;
if(process.env.ENABLE_IPFS){
  // connect to the default API
  ipfsNode = await IPFS.create({ host: 'localhost', port: '3005', protocol: 'http' })
  // ipfsNode = create({ host: 'localhost', port: '3005', protocol: 'http' });
  
  // ipfsNode = create();

  // console.log('ipfs.getEndpointConfig', ipfsNode.getEndpointConfig())
} 

//==========================================================================================
// Collections Namespace  

// These data cursors 

let Collections = {};

if(Meteor.isClient){
  Collections = window;
}
if(Meteor.isServer){
  Collections.AllergyIntolerances = AllergyIntolerances;
  Collections.AuditEvents = AuditEvents;
  Collections.Bundles = Bundles;
  Collections.CarePlans = CarePlans;
  Collections.CareTeams = CareTeams;
  Collections.CodeSystems = CodeSystems;
  Collections.Communications = Communications;
  Collections.CommunicationRequests = CommunicationRequests;
  Collections.Compositions = Compositions;
  Collections.Conditions = Conditions;
  Collections.Consents = Consents;
  Collections.Coverages = Coverages;
  Collections.Devices = Devices;
  Collections.DiagnosticReports = DiagnosticReports;
  Collections.DocumentReferences = DocumentReferences;
  Collections.Encounters = Encounters;
  Collections.Endpoints = Endpoints;
  Collections.Goals = Goals;
  Collections.Groups = Groups;
  Collections.HealthcareServices = HealthcareServices;
  Collections.ImagingStudies = ImagingStudies;
  Collections.Immunizations = Immunizations;
  Collections.InsurancePlans = InsurancePlans;
  Collections.Lists = Lists;
  Collections.Locations = Locations;
  Collections.Networks = Networks;
  Collections.NutritionIntakes = NutritionIntakes;
  Collections.NutritionOrders = NutritionOrders;
  Collections.Observations = Observations;
  Collections.Organizations = Organizations;
  Collections.OrganizationAffiliations = OrganizationAffiliations;
  Collections.OAuthClients = OAuthClients;
  Collections.Medications = Medications;
  Collections.MedicationDispenses = MedicationDispenses;
  Collections.MedicationOrders = MedicationOrders;
  Collections.MedicationRequests = MedicationRequests;
  Collections.Measures = Measures;
  Collections.MeasureReports = MeasureReports;
  Collections.Medias = Medias;
  Collections.Patients = Patients;
  Collections.Practitioners = Practitioners;
  Collections.PractitionerRoles = PractitionerRoles;
  Collections.Provenances = Provenances;
  Collections.Procedures = Procedures;
  Collections.Questionnaires = Questionnaires;
  Collections.QuestionnaireResponses = QuestionnaireResponses;
  Collections.Restrictions = Restrictions;
  Collections.RelatedPersons = RelatedPersons;
  Collections.RiskAssessments = RiskAssessments;
  Collections.ResearchSubjects = ResearchSubjects;
  Collections.ResearchStudies = ResearchStudies;
  Collections.SearchParameters = SearchParameters;
  Collections.ServiceRequests = ServiceRequests;
  Collections.Specimens = Specimens;
  Collections.StructureDefinitions = StructureDefinitions;
  Collections.Subscriptions = Subscriptions;
  Collections.Tasks = Tasks;
  Collections.ValueSets = ValueSets;
  // Collections.VerificationResults = VerificationResults;

  // A resource type enabled in settings but missing from the list above is
  // looked up in global.Collections (filled by server/main.js), so its routes
  // work instead of failing on an undefined collection.
  Collections = new Proxy(Collections, {
    get: function(target, name){
      if(name in target){
        return target[name];
      }
      return global.Collections ? global.Collections[name] : undefined;
    }
  });
}

//==========================================================================================
// _include Field Mappings
// Maps FHIR _include search parameter names to actual field paths in resources
// Format: { ResourceType: { searchParamName: 'fieldPath' } }
// Example: MedicationRequest:medication -> medicationReference field

const includeFieldMappings = {
  'MedicationRequest': {
    'medication': 'medicationReference'
  }
};


//==========================================================================================
// Middleware


let fhirPath = get(Meteor, 'settings.private.fhir.fhirPath', 'baseR4');
let fhirVersion = get(Meteor, 'settings.private.fhir.fhirVersion', 'R4');
let containerAccessTokenOverride = get(Meteor, 'settings.private.fhir.accessToken', false);

// if(typeof OAuthServerConfig === 'object'){
//   // TODO:  double check that this is needed; and that the /api/ route is correct
//   JsonRoutes.Middleware.use(
//     // '/api/*',
//     '/baseR4/*',
//     OAuthServerConfig.oauthserver.authorise()   // OAUTH FLOW - A7.1
//   );
// } else {
//   console.log("No OAuthServerConfig found.")
// }

// WebApp.handlers.use(express.json());
// WebApp.handlers.use(OAuthServerConfig.oauthserver.authorise());

// WebApp.handlers.use(
//   '/baseR4/*', 
//   express.json()
// );

// WebApp.handlers.use(
//   '/oauth/getIdentity',
//   OAuthServerConfig.oauthserver.authorize()
// );
//==========================================================================================
// Helper Methods
// NOTE: getAuthorizedRole, parseUserAuthorization, isAuthorized, isResourceScopeAuthorized,
// and all granular scope functions are now imported from ./lib/FhirAuth.js


async function logToInboundQueue(request){
  // Credentials (authorization headers, secrets, tokens, codes, assertions)
  // are replaced before the request is logged or stored.
  const redacted = inboundRequestRedaction.redactInboundRequest({
    method: get(request, 'method'),
    url: get(request, 'url'),
    body: get(request, 'body'),
    query: get(request, 'query'),
    originalUrl: get(request, 'originalUrl'),
    headers: get(request, 'headers')
  });
  log.debug('inbound request', { method: redacted.method, url: redacted.url, query: redacted.query, params: get(request, 'params'), headers: redacted.headers });

  if(get(Meteor, 'settings.private.fhir.inboundQueue') === true){
    if(typeof InboundRequests === "object"){
      await InboundRequests.insertAsync({
        date: new Date(),
        method: redacted.method,
        url: redacted.url,
        body: redacted.body,
        originalUrl: redacted.originalUrl,
        headers: redacted.headers
      });
    } else {
      log.debug('inbound queue is on but the InboundRequests collection is not available here; request not stored');
    }
  }

  return request;
}
// The keys an inbound Provenance signature may verify against: the settings
// keys plus this server's own ML-DSA provenance key.
// ---------------------------------------------------------------------------
// Write authorization (security sweep 2026-12-22, C-3). The rules live in
// server/lib/writeAuthorization.js; these wrappers read the settings and the
// access-control list for it and send the refusal.

// Does the role hold the access-control list's "access" grant for this type?
// An unknown role throws inside the list; that is a "no".
function roleHasAccessTo(role, resourceType){
  try {
    const permission = acl.can(role).execute('access').with({securityLabel: 'normal'}).sync().on(resourceType);
    return get(permission, 'granted') === true;
  } catch (aclError) {
    log.debug('Access-control list has no answer for this role', { role: role, resourceType: resourceType, message: aclError.message });
    return false;
  }
}

function writeAuthorizationInput(authorizationContext, resourceType, interaction){
  return {
    authorizationContext: authorizationContext,
    resourceType: resourceType,
    interaction: interaction,
    practitionerFullAccess: get(Meteor, 'settings.private.accessControl.practitionerFullAccess', true),
    accessControlDisabled: get(Meteor, 'settings.private.fhir.disableAccessControl') === true
  };
}

// Callers that are not held to a patient compartment when writing; they are
// also the only ones who may set meta.security labels.
function isPrivilegedFhirWriter(authorizationContext, resourceType, interaction){
  return writeAuthorization.isPrivilegedWriter(writeAuthorizationInput(authorizationContext, resourceType, interaction));
}

// May this caller perform this write? Sends the 401/403 and returns false when
// not; returns true when the handler may go on.
//   incomingRecord — the record as it would be stored (create, update, patch)
//   existingRecord — the stored record (update, patch, delete)
function fhirWriteAllowed(res, authorizationContext, resourceType, interaction, incomingRecord, existingRecord){
  const input = writeAuthorizationInput(authorizationContext, resourceType, interaction);
  input.incomingRecord = incomingRecord;
  input.existingRecord = existingRecord;
  input.roleHasAccess = roleHasAccessTo(get(authorizationContext, 'role', 'PAT'), resourceType);
  const decision = writeAuthorization.authorizeWrite(input);
  if (decision.allowed) {
    return true;
  }
  log.phi('FHIR write denied', null, { action: interaction, resourceType: resourceType });
  log.warn('FHIR write denied', { interaction: interaction, resourceType: resourceType, reason: decision.reason, role: get(authorizationContext, 'role') });
  res.status(decision.status).json({
    resourceType: "OperationOutcome",
    issue: [{ severity: "error", code: decision.status === 401 ? "login" : "forbidden", diagnostics: `This ${interaction} of a ${resourceType} resource is not authorized` }]
  });
  return false;
}

// May this caller read this stored record? The scope and patient-compartment
// checks the ordinary instance read applies, for the other routes that return
// a record fetched by id (version read, instance history). Sends the 403 and
// returns false when not.
function fhirReadAllowed(res, authorizationContext, resourceType, record){
  if (!isResourceScopeAuthorized(authorizationContext, resourceType)) {
    res.status(403).json({
      resourceType: "OperationOutcome",
      issue: [{ severity: "error", code: "forbidden", diagnostics: `Access to ${resourceType} is not authorized by the granted scopes` }]
    });
    return false;
  }
  const acDisabled = get(Meteor, 'settings.private.fhir.disableAccessControl') === true;
  const practitionerFullAccess = get(Meteor, 'settings.private.accessControl.practitionerFullAccess', true);
  const role = get(authorizationContext, 'role', 'PAT');
  if (!acDisabled && !isCompartmentExempt({ role: role, resourceType: resourceType, practitionerFullAccess: practitionerFullAccess })) {
    if (!recordMatchesCompartment(record, authorizationContext, resourceType)) {
      log.phi('Instance read denied - resource outside patient compartment', null, { action: 'read', resourceType: resourceType });
      res.status(403).json({
        resourceType: "OperationOutcome",
        issue: [{ severity: "error", code: "forbidden", diagnostics: `Access to this ${resourceType} resource is not authorized` }]
      });
      return false;
    }
  }
  return true;
}

function sendBadRequest(res, diagnostics){
  res.status(400).json({
    resourceType: "OperationOutcome",
    issue: [{ severity: "error", code: "invalid", diagnostics: diagnostics }]
  });
}

function trustedProvenanceKeys(){
  const ownMlDsaKey = getMlDsaSigningKey('provenance');
  return provenanceVerification.trustedProvenanceKeys(get(Meteor, 'settings.private'), ownMlDsaKey ? ownMlDsaKey.publicJwk : null);
}

// The signature token for an outgoing Provenance, by the `provenance` flow's
// current algorithm (RS256 unless switched; docs/SIGNING-CONFIGURATION.md).
// Returns null when there is no key to sign with.
function signProvenancePayload(record){
  const rsaPrivateKeyPem = get(Meteor, 'settings.private.x509.privateKey');
  const algorithm = currentSigningAlgorithm('provenance').algorithm;
  if(algorithm !== 'RS256'){
    try {
      return provenanceVerification.signProvenanceToken({ record: record, algorithm: algorithm, mlDsaKey: getMlDsaSigningKey('provenance') });
    } catch (signError) {
      log.error('ML-DSA Provenance signature failed; falling back to RS256', { algorithm: algorithm, message: signError.message });
    }
  }
  if(rsaPrivateKeyPem){
    return provenanceVerification.signProvenanceToken({ record: record, algorithm: 'RS256', rsaPrivateKeyPem: rsaPrivateKeyPem });
  }
  return null;
}

// Sets x-provenance when there is a key to sign with; with none, the header
// is left off.
async function setProvenanceHeader(res, record){
  const provenance = await signProvenance(record);
  if(provenance){
    res.setHeader("x-provenance", provenance);
  } else {
    log.debug('x-provenance not sent: no Provenance signing key');
  }
}

async function signProvenance(record){

  if(record){
    delete record._document;
    delete record._id;
  
    log.debug('signProvenance', record);  
  }

  const token = signProvenancePayload(record);
  if(token){

    let provenanceRecord = {
      resourceType: "Provenance",                  
      target: [],
      recorded: new Date(),
      signature: [{
        type: [{
          system: 'urn:iso-astm:E1762-95:2013',
          code: '1.2.840.10065.1.12.1.14',
          display: 'Source Signature'
        }],
        when: new Date(),
        who: {
          display: 'National Directory'
        },
        data: token
      }]
    }
  
    if(Array.isArray(record)){
      record.forEach(function(rec){
        provenanceRecord.target.push({
          display: get(rec, 'name', ''),
          reference: get(rec, 'id'),
          type: get(rec, 'resourceType'),
        });  
      })
    } else {
      provenanceRecord.target.push({
        display: get(record, 'name', ''),
        reference: get(record, 'id'),
        type: get(record, 'resourceType'),
      });  
    }
    
    if(get(Meteor, 'settings.private.fhir.generateProvenanceIndex')){
      await Provenances.insertAsync(provenanceRecord);
    }
  
    return JSON.stringify(provenanceRecord)
  
  } else {
    return null;
  }
}





//==========================================================================================
// Route Manifest

// Configure body-parser middleware for FHIR endpoints
// This needs to be registered before routes are defined
// Using verify callback to preserve raw body for debugging

// Add text body parser for plain text requests
// Note: form-urlencoded should be handled by bodyParser.urlencoded() below
WebApp.handlers.use(bodyParser.text({
  limit: '50mb',
  type: ['text/plain'],
  verify: function(req, res, buf) {
    req.rawBody = buf.toString();
  }
}));

WebApp.handlers.use(bodyParser.json({
  limit: '50mb',
  type: ['application/json', 'application/fhir+json'],
  verify: function(req, res, buf) {
    req.rawBody = buf.toString();
  }
}));
WebApp.handlers.use(bodyParser.urlencoded({
  limit: '50mb',
  extended: true,
  verify: function(req, res, buf) {
    req.rawBody = buf.toString();
  }
}));

// =============================================================================
// CORS Preflight
// Registered at module load, before the route manifest below, so it runs ahead
// of every /baseR4 handler and the catch-all (express registration order).
// Configured via Meteor.settings.private.cors — see server/lib/Cors.js
// =============================================================================

WebApp.handlers.use("/" + fhirPath, corsMiddleware());

WebApp.handlers.post("/" + fhirPath + "/ping", async (req, res) => {

  log.debug("POST /" + fhirPath + "ping");

  res.setHeader('Content-type', 'application/json');
  res.setHeader("Access-Control-Allow-Origin", "*");

  res.setHeader('Content-type', 'application/json');
  res.setHeader("Access-Control-Allow-Methods", "PUT, POST, GET, DELETE, PATCH, OPTIONS");

  const gotToken = limiter.tryRemoveTokens(1);
  if (!gotToken) {
    res.status(429).json({message: "Too Many Requests - your IP is being rate limited'"});
  } else {
    let returnPayload = {
      code: 200,
      data: "PONG!!!"
    }
    log.trace('return payload', returnPayload);
    res.json(returnPayload);
  }
});


//==========================================================================================
// Route Manifest  

// If no settings file is provided, we will default to a Public Health Server with no PHI
let serverRouteManifest = get(Meteor, 'settings.private.fhir.rest', {
  "MeasureReport": {
    "interactions": ["read", "create", "update", "delete"]
  },
  "Measure": {
    "interactions": ["read", "create", "update", "delete"]
  },
  "Location": {
    "interactions": ["read", "create", "update", "delete"],
    "search": true
  },
  "Organization": {
    "interactions": ["read", "create", "update", "delete"]
  }
});


// checking if we're in strict validation mode, or if we're promiscuous
let schemaValidationConfig = get(Meteor, 'settings.private.fhir.schemaValidation', {});

// Shared search-query fallback used by BOTH the GET search handler and the
// POST [type]/_search handler when the SearchParametersEngine is not compiled.
// Builds Mongo clauses from the SearchParameters collection via
// RestHelpers.fhirPathToMongo (which reads only req.query, so a shim suffices).
// Keeping one implementation guarantees GET and POST return identical results
// (US Core / Inferno (g)(10) requires count parity between the two methods).
async function buildSearchParameterFallbackQuery(routeResourceType, params, baseQuery){
  let mongoQuery = baseQuery || {};
  const shimReq = { query: params };

  const searchParametersList = await SearchParameters.find({base: routeResourceType}).fetchAsync();
  searchParametersList.forEach(function(searchParameter){
    Object.keys(params).forEach(function(queryKey){
      if(Object.hasOwnProperty(queryKey) && (Object[queryKey] === "")){
        let fieldExistsQuery = {};
        fieldExistsQuery[queryKey] = {$exists: true};
        Object.assign(mongoQuery, fieldExistsQuery);
      } else if(get(searchParameter, 'code') === queryKey){
        let newQueryPart = RestHelpers.fhirPathToMongo(searchParameter, queryKey, shimReq);

        if (mongoQuery.$or && newQueryPart.$or) {
          if (!mongoQuery.$and) {
            mongoQuery.$and = [{ $or: mongoQuery.$or }];
            delete mongoQuery.$or;
          }
          mongoQuery.$and.push({ $or: newQueryPart.$or });
          log.debug('Combined two $or clauses with $and');
        } else if (newQueryPart.$or && Object.keys(mongoQuery).length > 0) {
          let existingConditions = { ...mongoQuery };
          Object.keys(existingConditions).forEach(function(k) { delete mongoQuery[k]; });
          mongoQuery.$and = [existingConditions, { $or: newQueryPart.$or }];
          log.debug('Wrapped existing conditions with new $or in $and');
        } else if (mongoQuery.$or && Object.keys(newQueryPart).length > 0 && !newQueryPart.$or) {
          let existingOr = mongoQuery.$or;
          delete mongoQuery.$or;
          mongoQuery.$and = [{ $or: existingOr }, newQueryPart];
          log.debug('Wrapped existing $or with new conditions in $and');
        } else {
          Object.assign(mongoQuery, newQueryPart);
        }
      }
    })

    log.debug('SearchParameters::mongoQuery', mongoQuery);
  })

  return mongoQuery;
}

if(typeof serverRouteManifest === "object"){
  log.debug('==========================================================================================');
  log.debug('Initializing FHIR Server.');
  log.info('FHIR REST CORS', getCorsConfig());
  Object.keys(serverRouteManifest).forEach(async function(routeResourceType){

    let collectionName = FhirUtilities.pluralizeResourceName(routeResourceType);
    log.debug('Setting up routes for the ' + collectionName + ' collection.');

    // console.log('FhirServer is initializing search parameters...')
    SearchParameters.find({'base': routeResourceType}).forEach(function(parameter){
      log.debug('  SearchParameter: ' + get(parameter, 'id'));
    })

    if(Array.isArray(serverRouteManifest[routeResourceType].interactions)){
      
      // vread 
      // https://www.hl7.org/fhir/http.html#vread
      if(serverRouteManifest[routeResourceType].interactions.includes('vread')){
        

        WebApp.handlers.get("/" + fhirPath + "/" + routeResourceType + "/:id/_history/:versionId", async (req, res) => {
          log.debug('> GET /' + fhirPath + '/' + routeResourceType + '/' + req.params.id + '/_history/' + + req.params.versionId);
  
          logToInboundQueue(req);

          res.setHeader("content-type", 'application/fhir+json;charset=utf-8');
          res.setHeader("ETag", fhirVersion);

          const gotToken = limiter.tryRemoveTokens(1);
          if (!gotToken) {
            res.status(429).json({message: "429 Too Many Requests - your IP is being rate limited"});
          } else {
            let authorizationContext = await parseUserAuthorization(req)
            if (await isAuthorized(authorizationContext)){
              log.debug('Security checks completed');
  
              log.debug('req.query', req.query);
              log.debug('req.params', req.params);
  
              let record = await Collections[collectionName].findOneAsync({
                'id': get(req, 'params.id'), 
                'meta.versionId': get(req, 'params.versionId')
              });            
              log.trace('record', record);

              // Security sweep 2026-12-22: a version read is a read of the
              // record, so it gets the same scope and patient-compartment
              // checks. A miss still answers 404 below.
              if(record && !fhirReadAllowed(res, authorizationContext, routeResourceType, record)){
                return;
              }
              
              if(get(record, 'meta.lastUpdated')){
                res.setHeader("Last-Modified", moment(get(record, 'meta.lastUpdated')).toDate().toUTCString());
              }
              
              if(record){
                // Success
                res.status(200).json(RestHelpers.prepForFhirTransfer(record));
              } else {
                // Not Found
                res.status(404).json();

              }
            } else {
              // Unauthorized
              res.status(401).json();
            }
          }   
        });


      } else {
        WebApp.handlers.get("/" + fhirPath + "/" + routeResourceType + "/:id/_history/:versionId", async (req, res) => {
          res.setHeader('Content-type', 'application/fhir+json;charset=utf-8');
          res.setHeader("ETag", fhirVersion);
          
          const gotToken = limiter.tryRemoveTokens(1);
          if (!gotToken) {
            res.status(429).json({message: "429 Too Many Requests - your IP is being rate limited"});
          } else {
            res.status(501).json();
          }
        });

      }

      // read
      // https://www.hl7.org/fhir/http.html#read
      if(serverRouteManifest[routeResourceType].interactions.includes('read')){
        // read 
        WebApp.handlers.get("/" + fhirPath + "/" + routeResourceType + "/:id", async (req, res) => {
          log.debug('GET /' + fhirPath + '/' + routeResourceType + '/' + req.params.id);
  
          logToInboundQueue(req);

          res.setHeader("content-type", 'application/fhir+json;charset=utf-8');
          res.setHeader("ETag", fhirVersion);

          const gotToken = limiter.tryRemoveTokens(1);
          if (!gotToken) {
            res.status(429).json({message: "429 Too Many Requests - your IP is being rate limited"});
          } else {
            // is this person authorized?
            let authorizationContext = await parseUserAuthorization(req)
            if (await isAuthorized(authorizationContext)){
              log.debug('Security checks completed');

              // ONC g(10) DAT-PAT-9: Check if resource type is in authorized scopes
              if (!isResourceScopeAuthorized(authorizationContext, routeResourceType)) {
                res.setHeader("content-type", 'application/fhir+json;charset=utf-8');
                res.status(403).json({
                  resourceType: "OperationOutcome",
                  issue: [{
                    severity: "error",
                    code: "forbidden",
                    diagnostics: `Access to ${routeResourceType} is not authorized by the granted scopes`
                  }]
                });
                return;
              }

              // the person is authorized and known; but do they have permission to access?
              let userRole = get(authorizationContext, 'role', 'PAT');

              // TODO:  if logged in, user role becomes 'healthcare provider' etc.

              let records;
              let lastModified = moment().subtract(100, 'years');
              let hasVersionedLastModified = false;

              log.debug('req.query', req.query);
              log.debug('req.params', req.params);

              // AUTHENTICATION NEEDED:  BULK DATA ACCESS
              if((req.params.id === "$export") && (authorizationContextToExport)){

                log.debug(collectionName + " records: " + await Collections[collectionName].find().countAsync());
                
                if(["json", "application/json", "application/fhir+json", "bundle", "Bundle"].includes(get(req, 'query._outputFormat'))){
                  let jsonPayload = [];

                  await Collections[collectionName].find(defaultQuery, defaultOptions).forEach(function(record){

                    // check for security labels; otherwise assume normal access patterns
                    let recordSecurityLevel = get(record, 'meta.security[0].display', 'normal');
                    let accessGranted = false;
                    let permission;
    
                    if (get(Meteor, 'settings.private.fhir.disableAccessControl') === true) {
                      accessGranted = true;
                    } else {
                      permission = acl.can(userRole).execute('access').with({'securityLevel': recordSecurityLevel}).sync().on(routeResourceType);
                      log.debug('permission.granted: ' + permission.granted);
    
                      accessGranted = permission.granted;
                    }
    

                    if(accessGranted){
                      jsonPayload.push({
                        fullUrl: routeResourceType + '/' + get(record, 'id'),
                        resource: RestHelpers.prepForFhirTransfer(record)
                      });  
                    } 
                  });
    
                  log.debug('jsonPayload', jsonPayload);

                  res.setHeader('Content-disposition', 'attachment; filename=' + collectionName + ".fhir");
                  await setProvenanceHeader(res, jsonPayload);

                  // Success
                  res.status(200).json(Bundle.generate(jsonPayload));
                  
                } else {

                  // BULK DATA EXPORT 
                  // what are security access patterns for bulk data?  

                  let ndJsonPayload = "[";

                  res.setHeader("content-type", 'application/ndjson');
                  res.setHeader('Content-disposition', 'attachment; filename=' + collectionName + ".ndjson");
                  
                  await Collections[collectionName].find().forEach(function(record, index){
                    res.write( JSON.stringify(RestHelpers.prepForFhirTransfer(record)) + "\n" );                  
                  });  

                  // Success
                  res.status(202).json(Bundle.generate(jsonPayload));
                }
              } else {

                // not exporting; just a regular read

                records = await Collections[collectionName].find({id: req.params.id}, defaultOptions).fetch();

                // CR-3 (security audit 2026-07-01): patient-compartment enforcement
                // on instance read. The record was fetched by id alone; deny (403)
                // when it belongs to a different patient's compartment. A genuine
                // miss (records empty) falls through to the 404 path below, so this
                // does NOT disclose existence of resources outside the compartment.
                // Mirrors the granular-scope 403 denial a few lines down and the
                // search handler's authQuery role gate.
                if (Array.isArray(records) && records.length > 0) {
                  const acDisabled = get(Meteor, 'settings.private.fhir.disableAccessControl') === true;
                  const practitionerFullAccess = get(Meteor, 'settings.private.accessControl.practitionerFullAccess', true);
                  if (!acDisabled && !isCompartmentExempt({ role: userRole, resourceType: routeResourceType, practitionerFullAccess: practitionerFullAccess })) {
                    if (!recordMatchesCompartment(records[0], authorizationContext, routeResourceType)) {
                      log.phi('Instance read denied - resource outside patient compartment', null, { action: 'read', resourceType: routeResourceType });
                      res.status(403).json({
                        resourceType: "OperationOutcome",
                        issue: [{
                          severity: "error",
                          code: "forbidden",
                          diagnostics: `Access to this ${routeResourceType} resource is not authorized`
                        }]
                      });
                      return;
                    }
                  }
                }

                // plain ol regular approach
                log.debug('records', records);

                // ONC g(10): Apply granular scope filtering for reads
                // If the client has granular scopes (e.g., patient/Condition.rs?category=encounter-diagnosis),
                // the read should fail if the resource doesn't match the allowed categories
                const granularFilters = getGranularFiltersForResource(authorizationContext, routeResourceType);
                if (granularFilters.length > 0 && records.length > 0) {
                  log.debug('[GranularScope] Checking read access for ' + routeResourceType + ' with ' + granularFilters.length + ' filters', { routeResourceType: routeResourceType, filterCount: granularFilters.length });
                  records = applyGranularScopeFilters(records, granularFilters);
                  if (records.length === 0) {
                    log.debug('[GranularScope] Read denied - resource does not match granular scope filters');
                    res.status(403).json({
                      resourceType: "OperationOutcome",
                      issue: [{
                        severity: "error",
                        code: "forbidden",
                        diagnostics: `Access to this ${routeResourceType} resource is not authorized by the granted granular scopes`
                      }]
                    });
                    return;
                  }
                }

                // could we find it?
                if(Array.isArray(records)){
                  if(records.length === 0){
                    // Special handling for Provenance: generate on-demand if ID matches pattern
                    if(collectionName === "Provenances" && req.params.id && req.params.id.startsWith("provenance-")){
                      // Extract the target resource ID from the Provenance ID
                      let targetResourceId = req.params.id.replace("provenance-", "");
                      log.debug("Provenance read: generating on-demand for target ID:", targetResourceId);

                      // Try to find the target resource in any collection
                      let targetResource = null;
                      let targetResourceType = null;

                      // Search through patient-accessible collections for the target resource
                      const searchCollections = ['Patients', 'Observations', 'Conditions', 'Procedures',
                        'Encounters', 'MedicationRequests', 'Immunizations', 'DiagnosticReports',
                        'DocumentReferences', 'CarePlans', 'CareTeams', 'Goals', 'AllergyIntolerances',
                        'Devices', 'ServiceRequests', 'Coverages', 'MedicationDispenses', 'Specimens'];

                      for(let searchCollName of searchCollections){
                        if(Collections[searchCollName]){
                          let found = await Collections[searchCollName].findOneAsync({id: targetResourceId});
                          if(found){
                            targetResource = found;
                            targetResourceType = searchCollName.replace(/s$/, ''); // Remove trailing 's'
                            // Handle special plurals
                            if(searchCollName === 'Coverages') targetResourceType = 'Coverage';
                            if(searchCollName === 'Allergies') targetResourceType = 'AllergyIntolerance';
                            break;
                          }
                        }
                      }

                      if(targetResource){
                        // Find an Organization to reference in Provenance agent
                        // Try to find one with US Core profile for best compatibility
                        let provenanceOrg = await Organizations.findOneAsync({
                          'meta.profile': 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-organization'
                        });
                        // Fall back to any Organization if no US Core profile found
                        if(!provenanceOrg){
                          provenanceOrg = await Organizations.findOneAsync({});
                        }

                        let orgReference = provenanceOrg ? {
                          reference: "Organization/" + get(provenanceOrg, 'id'),
                          display: get(provenanceOrg, 'name', get(Meteor, 'settings.public.title', 'Honeycomb EHR'))
                        } : {
                          display: get(Meteor, 'settings.public.title', 'Honeycomb EHR')
                        };

                        // Generate the Provenance dynamically
                        let provenance = {
                          resourceType: "Provenance",
                          id: req.params.id,
                          meta: {
                            profile: ["http://hl7.org/fhir/us/core/StructureDefinition/us-core-provenance"],
                            lastUpdated: get(targetResource, 'meta.lastUpdated') || new Date().toISOString()
                          },
                          target: [{
                            reference: targetResourceType + "/" + targetResourceId
                          }],
                          recorded: get(targetResource, 'meta.lastUpdated') || new Date().toISOString(),
                          agent: [
                            {
                              type: {
                                coding: [{
                                  system: "http://terminology.hl7.org/CodeSystem/provenance-participant-type",
                                  code: "author",
                                  display: "Author"
                                }]
                              },
                              who: orgReference,
                              onBehalfOf: orgReference
                            },
                            {
                              type: {
                                coding: [{
                                  system: "http://hl7.org/fhir/us/core/CodeSystem/us-core-provenance-participant-type",
                                  code: "transmitter",
                                  display: "Transmitter"
                                }]
                              },
                              who: orgReference,
                              onBehalfOf: orgReference
                            }
                          ]
                        };

                        res.setHeader("Content-type", 'application/fhir+json');
                        res.setHeader("Last-Modified", new Date(get(targetResource, 'meta.lastUpdated') || Date.now()).toUTCString());
                        res.status(200).json(RestHelpers.prepForFhirTransfer(provenance));
                        return;
                      }
                    }

                    // no content
                    res.status(204).json()
                  } else if (records.length === 1){
                    res.setHeader("Content-type", 'application/fhir+json');
                    if(get(records[0], 'meta.lastUpdated')){
                      res.setHeader("Last-Modified", new Date(get(records[0], 'meta.lastUpdated')).toUTCString());
                    }

                    // check for security labels; otherwise assume normal access patterns
                    let recordSecurityLevel = get(records[0], 'meta.security[0].display', 'normal');
                    let accessGranted = false;
                    let permission;
    
                    if (get(Meteor, 'settings.private.fhir.disableAccessControl') === true) {
                      accessGranted = true;
                    } else {
                      log.debug('DEBUG - Checking ACL permissions:');
                      log.debug('  userRole:', userRole);
                      log.debug('  userRole type:', typeof userRole);
                      log.debug('  recordSecurityLevel:', recordSecurityLevel);
                      log.debug('  routeResourceType:', routeResourceType);
                      log.debug('  accessControlList length:', accessControlList.length);
                      
                      try {
                        // Check if role exists first
                        const roles = acl.getRoles();
                        log.debug('Available roles:', roles);
                        log.debug('Checking if role exists:', roles.includes(userRole));
                        
                        if(roles.includes(userRole)) {
                          // Pass the record's actual security label so confidentiality
                          // clearance is enforced against this record (not a default).
                          permission = acl.can(userRole).execute('access').with({securityLabel: recordSecurityLevel}).sync().on(routeResourceType);
                          accessGranted = permission.granted;
                          log.debug('Permission check details:');
                          log.debug('  - Role:', userRole);
                          log.debug('  - Action:', 'access');
                          log.debug('  - Resource:', routeResourceType);
                          log.debug('  - Permission object:', permission);
                          log.debug('  - Granted:', permission.granted);
                          log.debug('  - Attributes:', permission.attributes);
                          
                          // Let's also check what permissions this role has
                          const roleGrants = acl.getGrants();
                          log.debug('All grants:', roleGrants);
                        } else {
                          log.debug('Role not found in ACL, defaulting to denied');
                          accessGranted = false;
                        }
                      } catch (error) {
                        log.error('ACL Error:', error.message);
                        log.error('ACL Error Stack:', error.stack);
                        accessGranted = false;
                      }
                    }
    
                    log.debug('accessGranted: ' + accessGranted);
                    if(accessGranted){
                      // The header embeds the record, so it is sent only with the record.
                      await setProvenanceHeader(res, records[0]);
                      res.status(200).json(RestHelpers.prepForFhirTransfer(records[0]));
                    } else {
                      res.status(403).json();
                    }
                  } else if (records.length > 1){
                    // Success
                    res.setHeader("Content-type", 'application/fhir+json');

                    let mostRecentRecord;

                    // TODO: verify the correctness of the following logic
                    // Handle ID collision case: multiple records with same FHIR id but different _id
                    // This can happen when Synthea data (where _id = id) coexists with
                    // app-created records (where _id is ObjectId). Per CLAUDE.md anti-pattern docs,
                    // this is a data integrity issue that should be fixed, but we handle gracefully here.
                    // Log warning and use first record as fallback if versioning is not enabled.
                    if(get(Meteor, 'settings.private.fhir.rest.' + routeResourceType + '.versioning') !== "versioned"){
                      log.warn('WARNING: Found ' + records.length + ' records with same FHIR id "' + req.params.id + '" but versioning is not enabled for ' + routeResourceType + '. This may indicate ID collision. Using first record.');
                      mostRecentRecord = records[0];
                    }

                    if(get(Meteor, 'settings.private.fhir.rest.' + routeResourceType + '.versioning') === "versioned"){

                      log.trace('records', records);

                      // and generate a Bundle payload
                      payload = [];

                      // loop through each matching version
                      records.forEach(function(recordVersion){
                        log.debug('recordVersion', recordVersion);

                        // look for a meta.versionId that is equal to the number of records
                        // this should be the most-recent record
                        // NOTE:  this algorithm breaks if we ever delete a version from history
                        if(parseInt(get(recordVersion, 'meta.versionId')) === records.length){
                            mostRecentRecord = recordVersion;

                            if(get(recordVersion, 'meta.lastUpdated')){
                              hasVersionedLastModified = true;
                              if(moment(get(recordVersion, 'meta.lastUpdated')) > moment(lastModified)){
                                lastModified = moment(get(recordVersion, 'meta.lastUpdated')).toDate();
                              }
                            } 
                        }                       
                      });  
                      
                      if(hasVersionedLastModified){
                        res.setHeader("Last-Modified", new Date(lastModified).toUTCString());
                      }
                    }

                    // check for security labels on the most recent record
                    let recordSecurityLevel = get(mostRecentRecord, 'meta.security[0].display', 'normal');
                    let accessGranted = false;
                    let permission;
    
                    if (get(Meteor, 'settings.private.fhir.disableAccessControl') === true) {
                      accessGranted = true;
                    } else {
                      // TODO: verify the correctness of the following logic
                      // Wrap ACL check in try/catch to prevent 500 errors when role doesn't exist
                      // This mirrors the error handling pattern used in the single-record case above
                      try {
                        const roles = acl.getRoles();
                        if (roles.includes(userRole)) {
                          permission = acl.can(userRole).execute('access').with({'securityLevel': recordSecurityLevel}).sync().on(routeResourceType);
                          log.debug('permission.granted: ' + permission.granted);
                          accessGranted = permission.granted;
                        } else {
                          log.debug('Role not found in ACL - defaulting to denied (versioned read)', { userRole: userRole });
                          accessGranted = false;
                        }
                      } catch (aclError) {
                        log.error('ACL Error at versioned read:', aclError.message);
                        accessGranted = false;
                      }
                    }

                    if(accessGranted){
                      await setProvenanceHeader(res, mostRecentRecord);
                      res.status(200).json(RestHelpers.prepForFhirTransfer(mostRecentRecord));
                    } else {
                      res.status(403).json();
                    }
                  }
                  
                } else {
                  // search didn't find an error; something is broken
                  // Not Found
                  res.status(404).json();
                }
              }
      
            } else {

              // Unauthorized
              res.status(401).json();
            }
          }
        });



        // Search Interaction
        WebApp.handlers.get("/" + fhirPath + "/" + routeResourceType, async (req, res) => {
          log.debug('-------------------------------------------------------');
          log.debug('>> GET ' + fhirPath + "/" + routeResourceType, req.query);

          if(get(Meteor, 'settings.private.debug') === true) { 
            log.debug('Resource Type: ' + routeResourceType);               
          }

          const gotToken = limiter.tryRemoveTokens(1);
          if (!gotToken) {
            res.status(429).json({message: "429 Too Many Requests - your IP is being rate limited"});
          } else {

            let mongoQuery = {}
            let chainedIds;

            // first scan the query for any chained queries
            log.debug('--------------------------------------');
            log.debug('Checking for chained queries (GET)....');
            log.debug('req.query', req.query);

            Object.keys(req.query).forEach(async function(key){
              let queryParts = key.split(".");
              if(Array.isArray(queryParts)){
                let isChained = false;
                log.trace("queryParts.length", queryParts.length);
                if(queryParts.length === 2){
                  isChained = true;
                  let newQueryUrl = "";
                  // console.log('queryParts[0]', queryParts[0])
                  let softTarget = capitalize(queryParts[0]);
                  if(queryParts[0] === "providedBy"){
                    softTarget = "Organization";
                  } 
                  let chainedCollectionName = FhirUtilities.pluralizeResourceName(softTarget)
                  newQueryUrl = softTarget + "?" + queryParts[1] + "=" + req.query[key]
                  log.debug('newQueryUrl', newQueryUrl);

                  // look up search parameter for chained query
                  let chainQuery = {code: queryParts[1], target: softTarget};
                  log.debug('chainQuery', chainQuery);

                  let chainedSearchParams = await SearchParameters.findOneAsync(chainQuery);
                  if(chainedSearchParams){
                    if(chainedSearchParams){
                      log.debug('chainedSearchParams.expression', chainedSearchParams.expression);
                      log.debug('chainedSearchParams.xpath', chainedSearchParams.xpath);
                      log.debug('chainedCollectionName', chainedCollectionName);
                    }
    
                    if(Collections[chainedCollectionName]){
                      let chainedQuery = {};
                      chainedQuery[chainedSearchParams.xpath] = req.query[key]
                      log.debug('chainedQuery', chainedQuery);
                      
                      // map the ids of any records that are found into an array
                      chainedIds = await Collections[chainedCollectionName].find(chainedQuery).map(function(record){
                        return softTarget + "/" + record.id;
                      })
    
                      // the create the JOIN equivalent by matching the chain reference 
                      // to any of the ids included in the array
                      mongoQuery[queryParts[0] + ".reference"] = {$in: chainedIds}
                    }
    
                  }
                }
              }
            })

            log.trace('chainedIds', chainedIds);

            // now search through the query for regular run-of-the-mill queries
            // Use SearchParametersEngine if enabled (default), otherwise fallback to MongoDB
            log.debug('========== SearchParametersEngine State ==========');
            log.debug('Engine enabled:', SearchParametersEngine.isEnabled());
            log.debug('Engine compiled:', SearchParametersEngine.isCompiled());
            log.debug('Resource type:', routeResourceType);
            log.debug('Params for this resource:', SearchParametersEngine.getParamsForResource(routeResourceType));
            log.debug('=================================================');

            if (SearchParametersEngine.isEnabled() && SearchParametersEngine.isCompiled()) {
              // ENGINE-BASED QUERY BUILDING (default)
              log.debug('Using SearchParametersEngine for query building');

              Object.keys(req.query).forEach(function(queryKey) {
                // Skip special FHIR parameters (handled separately)
                if (queryKey.startsWith('_')) return;

                // Skip empty values
                const queryValue = req.query[queryKey];
                if (!queryValue || queryValue === '') {
                  let fieldExistsQuery = {};
                  fieldExistsQuery[queryKey] = {$exists: true};
                  Object.assign(mongoQuery, fieldExistsQuery);
                  return;
                }

                // Build query using engine
                const newQueryPart = SearchParametersEngine.buildMongoQuery(routeResourceType, queryKey, queryValue);
                log.debug('Query for ' + queryKey + '=' + queryValue + ' →', newQueryPart);

                if (newQueryPart) {
                  log.debug('Engine built query for ' + queryKey + ':', newQueryPart);

                  // Smart query combination: properly combine $or clauses with $and
                  if (mongoQuery.$or && newQueryPart.$or) {
                    if (!mongoQuery.$and) {
                      mongoQuery.$and = [{ $or: mongoQuery.$or }];
                      delete mongoQuery.$or;
                    }
                    mongoQuery.$and.push({ $or: newQueryPart.$or });
                    log.debug('Combined two $or clauses with $and');
                  } else if (newQueryPart.$or && Object.keys(mongoQuery).length > 0) {
                    let existingConditions = { ...mongoQuery };
                    Object.keys(existingConditions).forEach(function(k) { delete mongoQuery[k]; });
                    mongoQuery.$and = [existingConditions, { $or: newQueryPart.$or }];
                    log.debug('Wrapped existing conditions with new $or in $and');
                  } else if (mongoQuery.$or && Object.keys(newQueryPart).length > 0 && !newQueryPart.$or) {
                    let existingOr = mongoQuery.$or;
                    delete mongoQuery.$or;
                    mongoQuery.$and = [{ $or: existingOr }, newQueryPart];
                    log.debug('Wrapped existing $or with new conditions in $and');
                  } else {
                    Object.assign(mongoQuery, newQueryPart);
                  }
                } else {
                  log.debug('No engine param for ' + routeResourceType + '.' + queryKey);
                }
              });

              log.debug('========== FINAL ENGINE QUERY ==========');
              log.debug('SearchParametersEngine::mongoQuery', mongoQuery);
              log.debug('=========================================');

            } else {
              // FALLBACK: MongoDB-based lookup (when DISABLE_SP_ENGINE=true or engine not compiled)
              // Shared with the POST [type]/_search handler for GET/POST result parity.
              log.warn('Using MongoDB fallback for SearchParameters (engine disabled or not compiled)');

              mongoQuery = await buildSearchParameterFallbackQuery(routeResourceType, req.query, mongoQuery);
            }

            // Handle built-in FHIR search parameters not in SearchParameters collection
            // _id is a special parameter that exists for all FHIR resources
            if (get(req, 'query._id')) {
              let searchId = get(req, 'query._id').trim();
              // Strip resource type prefix if present (e.g., "Patient/abc" → "abc")
              if (searchId.includes('/')) {
                searchId = searchId.split('/').pop();
              }
              mongoQuery['id'] = searchId;
              log.debug('Built-in _id search parameter applied:', searchId);
            }

            // Log the final mongoQuery after ALL SearchParameters have been processed
            log.debug('========== AFTER SearchParameters Processing ==========');
            log.debug('Final mongoQuery after SearchParameters:', mongoQuery);
            log.debug('mongoQuery keys:', Object.keys(mongoQuery));
            log.debug('=====================================================');

            // Fallback: If no SearchParameters matched but we have a patient query param,
            // use the existing FhirUtilities.addPatientFilterToQuery() helper
            // This handles cases where SearchParameters aren't initialized in the database
            if (Object.keys(mongoQuery).length === 0 && get(req, 'query.patient')) {
              let patientId = get(req, 'query.patient').replace(/^Patient\//, '');
              console.log('No SearchParameters matched - using FhirUtilities.addPatientFilterToQuery() fallback');  // phi-audit: ok
              log.debug('Patient ID:', patientId);
              mongoQuery = FhirUtilities.addPatientFilterToQuery(patientId, mongoQuery);
              log.debug('Fallback mongoQuery:', mongoQuery);
            }

            log.debug('Original Url:  ' + req.originalUrl);
            log.debug('Generated Mongo query: ', mongoQuery);
            log.debug('--------------------------------------');

            logToInboundQueue(req);

            // res.setHeader("Access-Control-Allow-Origin", "*");
            res.setHeader('Content-type', 'application/fhir+json;charset=utf-8');
            res.setHeader("ETag", fhirVersion);
            
            let authorizationContext = await parseUserAuthorization(req);
            
            // If no valid auth context but OAuth is disabled, use default
            if (!authorizationContext && get(Meteor, 'settings.private.fhir.disableOauth') === true) {
              authorizationContext = {
                role: 'noauth',
                userId: null
              };
            } else if (!authorizationContext) {
              // Default to citizen for public access
              authorizationContext = {
                role: 'citizen',
                userId: null
              };
            }

            if (await isAuthorized(authorizationContext)){

              // ONC g(10) DAT-PAT-9: Check if resource type is in authorized scopes
              if (!isResourceScopeAuthorized(authorizationContext, routeResourceType)) {
                res.setHeader("content-type", 'application/fhir+json;charset=utf-8');
                res.status(403).json({
                  resourceType: "OperationOutcome",
                  issue: [{
                    severity: "error",
                    code: "forbidden",
                    diagnostics: `Access to ${routeResourceType} is not authorized by the granted scopes`
                  }]
                });
                return;
              }

              let userRole = get(authorizationContext, 'role', 'PAT');


              log.debug('authorizationContext', authorizationContext);
              log.debug('CollectionName: ' + collectionName);
              log.debug('userRole: ' + userRole);



              if(userRole){
                let hipaaAccess = {};
                
                // Handle noauth, SYSTEM, and citizen roles even when no consent records exist
                if(userRole === "noauth" || userRole === "SYSTEM"){
                  // authorization is disabled or system access; grant access
                  hipaaAccess = {
                    granted: true
                  }
                } else if(userRole === "citizen"){
                  // citizen role - check if resource is public
                  const publicResources = ['Practitioner', 'PractitionerRole', 'Organization', 
                                          'Location', 'HealthcareService', 'Endpoint'];
                  if(publicResources.includes(routeResourceType)){
                    hipaaAccess = {
                      granted: true
                    }
                  } else {
                    hipaaAccess = {
                      granted: false
                    }
                  }
                } else if(accessControlList.length > 0){
                  // For other roles, check ACL permissions
                  hipaaAccess = acl.can(userRole).execute('access').with({securityLabel: 'normal'}).sync().on(routeResourceType);    
                } else {
                  // console.log('acl', acl)
                  // console.log('Access Control List initialized with ' + accessControlList.length + ' records.')
                  res.status(501).json({message: 'Access control lists not initialized.  Have the administrator initialize some Consent records to allow access to the repository.  INITIALIZE_CONSENT_ENGINE environment variable may be of help.'})
                  return;
                }
                
                log.debug(routeResourceType + '.publish().permission', hipaaAccess);
                log.debug(routeResourceType + '.publish().permission.granted', hipaaAccess.granted);
                
                // Store the search query built from SearchParameters before applying authorization filters
                let searchQuery = Object.assign({}, mongoQuery);
                
                if(get(Meteor, 'settings.private.debug') === true) { 
                  log.debug('========== STORING SearchQuery ==========');
                  log.debug('searchQuery (copy of mongoQuery):', JSON.stringify(searchQuery, null, 2));
                  log.debug('searchQuery keys:', Object.keys(searchQuery));
                  log.debug('=========================================');
                }
                
                if(hipaaAccess.granted){
                  // CR-3 (security audit 2026-07-01): the role gate and the
                  // patient-compartment query now come from the shared module
                  // (server/lib/patientCompartment.js) — the SAME definition the
                  // instance read/delete/patch handlers enforce as a predicate, so
                  // search and instance access can never diverge. isCompartmentExempt
                  // folds the former inline practitioner-full-access / reference-
                  // resource / system / noauth bypasses into one gate.
                  const practitionerFullAccess = get(Meteor, 'settings.private.accessControl.practitionerFullAccess', true);

                  if (isCompartmentExempt({ role: userRole, resourceType: routeResourceType, practitionerFullAccess: practitionerFullAccess })) {
                    // System / practitioner-full-access / reference resource — no
                    // patient compartment filter (scope was already verified upstream).
                    mongoQuery = searchQuery;
                    log.debug('Compartment-exempt request - no patient authorization filter applied');
                  } else {
                    // Apply the patient-compartment authorization filter.
                    let authQuery = buildPatientCompartmentQuery(authorizationContext, routeResourceType);

                    // Merge authorization query with search query
                    if(get(Meteor, 'settings.private.debug') === true) {
                      log.debug('========== MERGING AUTH WITH SEARCH ==========');
                      log.debug('searchQuery keys:', Object.keys(searchQuery));
                      log.debug('searchQuery:', searchQuery);
                      log.debug('authQuery:', authQuery);
                    }

                    if(Object.keys(searchQuery).length > 0){
                      // If we have search criteria, combine it with auth criteria using $and
                      mongoQuery = {
                        $and: [searchQuery, authQuery]
                      }
                      if(get(Meteor, 'settings.private.debug') === true) {
                        log.debug('MERGED with $and - mongoQuery:', mongoQuery);
                      }
                    } else {
                      // No search criteria, just use auth query
                      mongoQuery = authQuery
                      if(get(Meteor, 'settings.private.debug') === true) {
                        log.debug('NO SEARCH QUERY - using authQuery only');
                      }
                    }

                    if(get(Meteor, 'settings.private.debug') === true) {
                      log.debug('==============================================');
                    }
                  }
                }    

                if(userRole === "noauth" || userRole === "SYSTEM"){
                  // For noauth/SYSTEM, use the search query as-is (no auth restrictions)
                  mongoQuery = searchQuery
                  log.debug('========== NOAUTH/SYSTEM OVERRIDE ==========');
                  log.debug('Using searchQuery as-is for noauth/SYSTEM role');
                  log.debug('mongoQuery:', mongoQuery);
                  log.debug('============================================');
                }
                
                let databaseOptions = RestHelpers.generateMongoSearchOptions(req.query, routeResourceType);

                let payload = [];
    
                log.debug('mongoQuery', mongoQuery);
                log.debug('mongoQuery.compressed', mongoQuery);
                log.debug('databaseOptions', databaseOptions);
                // time to use the generated mongo query and go fetch actual records
                if(Collections[collectionName]){
    
                  let selectedPatientId = get(authorizationContext, 'userId');
                  // let totalMatches = await Collections[collectionName].find(mongoQuery).countAsync();
                  let records;
                  
                  log.debug('========== BEFORE DATABASE QUERY ==========');
                  log.debug('Collection:', collectionName);
                  log.debug('Final mongoQuery being passed to find():', mongoQuery);
                  log.debug('mongoQuery type:', typeof mongoQuery);
                  log.debug('mongoQuery keys:', Object.keys(mongoQuery));
                  if(mongoQuery.$and) {
                    log.debug('$and array length:', mongoQuery.$and.length);
                    mongoQuery.$and.forEach((condition, index) => {
                      log.debug(`$and[${index}]:`, condition);
                    });
                  }
                  log.debug('databaseOptions:', databaseOptions);
                  log.debug('==========================================');
                  
                  records = await Collections[collectionName].find(mongoQuery, databaseOptions).fetch();

                  // SMART 2.x Granular Scopes: Filter results based on scope parameters
                  // e.g., patient/Condition.rs?category=health-concern
                  const granularFilters = getGranularFiltersForResource(authorizationContext, routeResourceType);
                  if (granularFilters.length > 0) {
                    log.debug('[GranularScope] Applying ' + granularFilters.length + ' filters to ' + records.length + ' ' + routeResourceType + ' records', { filterCount: granularFilters.length, recordCount: records.length, routeResourceType: routeResourceType });
                    records = applyGranularScopeFilters(records, granularFilters);
                    log.debug('[GranularScope] After filtering: ' + records.length + ' records remain', { recordCount: records.length });
                  }

                  log.debug('records', records);
                  // if(collectionName === "Patients"){
                  //   records = await Collections[collectionName].find(mongoQuery, databaseOptions).fetch();
                  // } else {
                  //   records = await Collections[collectionName].find(FhirUtilities.addPatientFilterToQuery(selectedPatientId, mongoQuery), databaseOptions).fetch();
                  // }
                  
                  // if(get(Meteor, 'settings.private.debug') === true) { console.log('Found ' + records.length + ' records matching the query on the ' + routeResourceType + ' endpoint.'); }
                  log.debug('Found ' + records.length + ' records matching the query on the ' + routeResourceType + ' endpoint.'); 
    
                  log.debug('AccessControlLists - Current userRole: ' + userRole);
                  // payload entries
                  for (let record of records) {
                    // Resolve conditional references for CareTeam (e.g., Practitioner?identifier=...)
                    if (routeResourceType === 'CareTeam') {
                      record = await RestHelpers.resolveConditionalReferences(record);
                    }

                    // check for security labels; otherwise assume normal access patterns
                    let recordSecurityLabel = get(record, 'meta.security[0].display', 'normal');
                    log.trace('---------------------------------------------------');
                      log.trace('routeResourceType:   ' + routeResourceType);
                      log.trace('authorization.role:  ' + get(authorizationContext, 'role'));
                      log.trace('recordSecurityLabel: ' + recordSecurityLabel);
    
                    
                    let accessGranted = false;
                    let permission;
    
                    if (get(authorizationContext, 'role') === 'noauth' || get(authorizationContext, 'role') === 'SYSTEM') { 
                      accessGranted = true;
                    } else {
                      permission = acl.can(get(authorizationContext, 'role', 'citizen')).execute('access').with({'securityLabel': recordSecurityLabel}).sync().on(routeResourceType);
                      log.trace('permission.granted:  ' + permission.granted);
    
                      accessGranted = permission.granted;
                    }
    
                    if(accessGranted){
                      let newEntry = {
                        fullUrl: routeResourceType + "/" + get(record, 'id'),
                        resource: RestHelpers.prepForFhirTransfer(record),
                        search: {
                          mode: "match"
                        }
                      }
                      payload.push(newEntry);
                    } 
    
                    
                    // Handle _include (similar pattern to _revInclude below)
                    let includeParam = get(req, 'query._include');
                    if(includeParam){
                      let includes = Array.isArray(includeParam) ? includeParam : [includeParam];

                      for(let _includeRef of includes){
                        let includeParts = _includeRef.split(":");

                        if(includeParts.length >= 2){
                          let sourceResource = includeParts[0];  // e.g., "MedicationRequest"
                          let searchParamName = includeParts[1]; // e.g., "medication"

                          // Map search parameter name to actual field path
                          // Example: "medication" -> "medicationReference" for MedicationRequest
                          let fieldPath = searchParamName;
                          if(includeFieldMappings[sourceResource] && includeFieldMappings[sourceResource][searchParamName]){
                            fieldPath = includeFieldMappings[sourceResource][searchParamName];
                          }

                          let referenceValue = get(record, fieldPath + ".reference");
                          if(referenceValue){
                            log.debug("_include reference: ", referenceValue);

                            let includeReferenceParts = referenceValue.split("/");
                            if(includeReferenceParts.length === 2){
                              let referencedResourceType = includeReferenceParts[0];
                              let referencedResourceId = includeReferenceParts[1];

                              let pluralizedResourceType = FhirUtilities.pluralizeResourceName(referencedResourceType);
                              log.debug('_include pluralizedResourceType', pluralizedResourceType);

                              if(Collections[pluralizedResourceType]){
                                let _includeReferenceRecord = await Collections[pluralizedResourceType].findOneAsync({id: referencedResourceId});
                                if(_includeReferenceRecord){
                                  payload.push({
                                    fullUrl: referencedResourceType + "/" + referencedResourceId,
                                    resource: RestHelpers.prepForFhirTransfer(_includeReferenceRecord),
                                    search: {
                                      mode: "include"
                                    }
                                  });
                                } else {
                                  log.warn('_include: Referenced resource not found:', referenceValue);
                                }
                              } else {
                                log.warn('_include: Collection not found for:', pluralizedResourceType);
                              }
                            }
                          }
                        }
                      }
                    }
                  }

                  // Handle _revInclude (reverse include)
                  // For Provenance:target, generate Provenance on-demand using resource metadata
                  let revIncludeParam = get(req, 'query._revinclude') || get(req, 'query._revInclude');
                  if(revIncludeParam){
                    let revIncludes = Array.isArray(revIncludeParam) ? revIncludeParam : [revIncludeParam];

                    for(let _revIncludeRef of revIncludes){
                      let revIncludeParts = _revIncludeRef.split(":");

                      if(revIncludeParts.length >= 2 && revIncludeParts[0] === "Provenance" && revIncludeParts[1] === "target"){
                        // Find an Organization to reference in Provenance agent (lookup once, use for all)
                        let provenanceOrg = await Organizations.findOneAsync({
                          'meta.profile': 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-organization'
                        });
                        if(!provenanceOrg){
                          provenanceOrg = await Organizations.findOneAsync({});
                        }

                        let orgReference = provenanceOrg ? {
                          reference: "Organization/" + get(provenanceOrg, 'id'),
                          display: get(provenanceOrg, 'name', get(Meteor, 'settings.public.title', 'Honeycomb EHR'))
                        } : {
                          display: get(Meteor, 'settings.public.title', 'Honeycomb EHR')
                        };

                        // Generate Provenance for each matched record (just-in-time)
                        for(let matchedRecord of records){
                          let provenanceId = "provenance-" + get(matchedRecord, 'id');

                          let provenance = {
                            resourceType: "Provenance",
                            id: provenanceId,
                            meta: {
                              profile: ["http://hl7.org/fhir/us/core/StructureDefinition/us-core-provenance"]
                            },
                            target: [{
                              reference: routeResourceType + "/" + get(matchedRecord, 'id')
                            }],
                            recorded: get(matchedRecord, 'meta.lastUpdated') || new Date().toISOString(),
                            agent: [
                              {
                                type: {
                                  coding: [{
                                    system: "http://terminology.hl7.org/CodeSystem/provenance-participant-type",
                                    code: "author",
                                    display: "Author"
                                  }]
                                },
                                who: orgReference,
                                onBehalfOf: orgReference
                              },
                              {
                                type: {
                                  coding: [{
                                    system: "http://hl7.org/fhir/us/core/CodeSystem/us-core-provenance-participant-type",
                                    code: "transmitter",
                                    display: "Transmitter"
                                  }]
                                },
                                who: orgReference,
                                onBehalfOf: orgReference
                              }
                            ]
                          };

                          payload.push({
                            fullUrl: "Provenance/" + provenanceId,
                            resource: provenance,
                            search: {
                              mode: "include"
                            }
                          });
                        }
                      }
                    }
                  }


                  // add some pagination logic
                  let links = [];
                  links.push({
                    "relation": "self",
                    "url": req.originalUrl
                  });  
    
                  // // if matches are greater than _count?
                  // if(totalMatches > payload.length){
                  //   links.push({
                  //     "relation": "next",
                  //     "url": fhirPath + "/" + '?_skip=' + (parseInt(databaseOptions.skip) + payload.length)
                  //   });  
                  // }
    
                  // Success
                  res.status(200).json(Bundle.generate(payload, "searchset", payload.length, links));                  

                  // res.end(Bundle.generate(payload, "searchset", payload.length, links));
                } else {
                  // Not Implemented
                  res.status(501).json();
                } 
              } else {
                
                // Unauthorized
                res.status(418).json();
              }
            } else {
              log.debug('User not authorized...');
              // enable public access unclassified data
              if(get(Meteor, 'settings.private.enablePublicUnrestrictedData')){
                log.debug('Providing public unrestricted data instead...');
                let records = await Collections[collectionName].find({'meta.security.display': {$eq: 'unrestricted'}});

                let payload = [];
                records.forEach(function(record){
                  payload.push({
                    fullUrl: routeResourceType + "/" + get(record, 'id'),
                    resource: RestHelpers.prepForFhirTransfer(record),
                    search: {
                      mode: "match"
                    }
                  });
                })      
                let links = [];
                links.push({
                  "relation": "self",
                  "url": req.originalUrl
                });          

                res.status(200).json(Bundle.generate(payload, "searchset", payload.length, links));
              } else {
                // Unauthorized
                res.status(401).json();
              }
            }
          }
        });
      } else {
        // NOT IMPLEMENTED
        WebApp.handlers.get("/" + fhirPath + "/" + routeResourceType + "/:id", async (req, res) => {
          res.setHeader('Content-type', 'application/fhir+json;charset=utf-8');
          res.setHeader("ETag", fhirVersion);
          
          res.status(501).json();
        });

        // NOT IMPLEMENTED
        WebApp.handlers.get("/" + fhirPath + "/" + routeResourceType, async (req, res) => {
          res.setHeader('Content-type', 'application/fhir+json;charset=utf-8');
          res.setHeader("ETag", fhirVersion);

          res.status(501).json();
        });
      }

      // History-instance
      // https://www.hl7.org/fhir/http.html#history-instance
      if(serverRouteManifest[routeResourceType].interactions.includes('history-instance')){
        // history-instance
        WebApp.handlers.get("/" + fhirPath + "/" + routeResourceType + "/:id/_history", async (req, res) => {
          log.debug('GET /' + fhirPath + '/' + routeResourceType + '/' + req.params.id + '/_history');
  
          log.trace('req', req);
          logToInboundQueue(req);

          res.setHeader("content-type", 'application/fhir+json;charset=utf-8');
          res.setHeader("ETag", fhirVersion);

          const gotToken = limiter.tryRemoveTokens(1);
          if (!gotToken) {
            res.status(429).json({message: "429 Too Many Requests - your IP is being rate limited"});
          } else {
            let authorizationContext = await parseUserAuthorization(req)
            if (await isAuthorized(authorizationContext)){
              log.debug('Security checks completed');
  
              let record;
              let lastModified = moment().subtract(100, 'years');
              let hasVersionedLastModified = false;
  
              log.debug('req.query', req.query);
              log.debug('req.params', req.params);
  
              let records = await Collections[collectionName].find({id: req.params.id}).fetchAsync();
              log.trace('records', records);

              // Security sweep 2026-12-22: every version returned is a read of
              // the record, so each gets the scope and patient-compartment
              // checks the instance read applies.
              for (const recordVersion of records) {
                if (!fhirReadAllowed(res, authorizationContext, routeResourceType, recordVersion)) {
                  return;
                }
              }
  
              // and generate a Bundle payload
              const payload = [];
  
              records.forEach(function(recordVersion){
                payload.push({
                  fullUrl: routeResourceType + "/" + get(recordVersion, 'id'),
                  resource: RestHelpers.prepForFhirTransfer(recordVersion),
                  request: {
                    method: "GET",
                    url: '/' + fhirPath + '/' + routeResourceType + '/' + req.params.id + '/_history'
                  },
                  response: {
                    status: "200"
                  }
                });
                if(get(recordVersion, 'meta.lastUpdated')){
                  hasVersionedLastModified = true;
                  if(moment(get(recordVersion, 'meta.lastUpdated')) > lastModified){
                    lastModified = moment(get(recordVersion, 'meta.lastUpdated'));
                  }
                } 
              });  
  
              res.setHeader("content-type", 'application/fhir+json');
              if(hasVersionedLastModified){
                res.setHeader("Last-Modified", lastModified.toDate().toUTCString());
              }
              
              // res.setHeader('Content-type', 'application/fhir+json;charset=utf-8');
  
              // Success
              res.status(200).json(Bundle.generate(payload, "history"));
            } else {
              // Unauthorized
              res.status(401).json();
            }
          }
        });      
      }

      // Update-create 
      // https://www.hl7.org/fhir/http.html#create
      if(serverRouteManifest[routeResourceType].interactions.includes('create')){
        WebApp.handlers.post("/" + fhirPath + "/" + routeResourceType, async (req, res) => {
          log.debug('================================================================');
          log.debug('POST /' + fhirPath + '/' + routeResourceType);

          log.trace('req', req);
          logToInboundQueue(req);
          
          res.setHeader('Content-type', 'application/fhir+json;charset=utf-8');
          res.setHeader("ETag", fhirVersion);          

          const gotToken = limiter.tryRemoveTokens(1);
          if (!gotToken) {
            res.status(429).json({message: "429 Too Many Requests - your IP is being rate limited"});
          } else {
            let accessTokenStr = get(req, 'params.access_token') || get(req, 'params.access_token');

            let authorizationContext = await parseUserAuthorization(req)
            if (await isAuthorized(authorizationContext)){

              // Security sweep 2026-12-22 (C-3): decide whether this caller
              // may create this record BEFORE anything is stored, the
              // x-provenance header included. The body is checked as it will
              // be stored: after meta.security governance.
              const proposedRecord = get(req, 'body');
              if (!proposedRecord || typeof proposedRecord !== 'object' || Array.isArray(proposedRecord)) {
                // No body; Unprocessable Entity
                res.status(422).json();
                return;
              }
              if (!get(proposedRecord, 'resourceType')) {
                sendBadRequest(res, 'The request body has no resourceType');
                return;
              }
              if (get(proposedRecord, 'resourceType') !== routeResourceType) {
                // Unsupported Media Type
                res.status(415).json({message: 'Wrong FHIR Resource.  Please check your endpoint.'});
                return;
              }
              const createPrivileged = isPrivilegedFhirWriter(authorizationContext, routeResourceType, 'create');
              const governedProposal = governSecurityLabels(cloneDeep(proposedRecord), { existingRecord: null, callerMaySetSecurity: createPrivileged });
              if (!fhirWriteAllowed(res, authorizationContext, routeResourceType, 'create', governedProposal, null)) {
                return;
              }
  
              //------------------------------------------------------------------------------------------------
  
              // An x-provenance request header is stored only when it is a
              // Provenance whose signature verifies against a trusted key
              // (server/lib/provenanceVerification.js). Anything else is
              // ignored; the request itself carries on.
              if(get(req, 'headers.x-provenance')){
                let xProvenance = null;
                try {
                  xProvenance = JSON.parse(get(req, 'headers.x-provenance'));
                } catch (parseError) {
                  log.warn('x-provenance header ignored: not JSON');
                }

                if(xProvenance){
                  const headerCheck = provenanceVerification.verifyProvenanceSignature(
                    xProvenance,
                    trustedProvenanceKeys()
                  );
                  if(headerCheck.verified && Collections["Provenances"]){
                    log.debug("Received a signed x-provenance record.  Writing it to the Provenances collection....");
                    let verifiedProvenance = RestHelpers.toMongo(xProvenance);
                    verifiedProvenance.resourceType = 'Provenance';
                    delete verifiedProvenance._id;
                    await Collections["Provenances"].insertAsync(verifiedProvenance);
                  } else {
                    log.warn('x-provenance header ignored', { reason: headerCheck.verified ? 'Provenances collection not available' : headerCheck.reason });
                  }
                }
              }
  
              if (get(req, 'body')) {
                let newRecord = req.body;
                log.trace('req.body', req.body);

                // CR-4 (security audit 2026-07-01): the client cannot set its own
                // meta.security access labels on create — labeling a resource
                // 'unrestricted' would make PHI world-readable (the compartment
                // filter treats 'unrestricted' as public). Privileged (system /
                // clinician / administrator) writers may label legitimately.
                newRecord = governSecurityLabels(newRecord, { existingRecord: null, callerMaySetSecurity: createPrivileged });

  
                let newlyAssignedId = Random.id();
  
                // https://www.hl7.org/fhir/http.html#create            
  
                if(get(newRecord, 'meta.versionId')){
                  set(newRecord, 'meta.versionId', (parseInt(newRecord.meta.versionId) + 1).toString());
                } else {
                  set(newRecord, 'meta.versionId', "1");
                }
                if(get(newRecord, 'meta.lastUpdated')){
                  set(newRecord, 'meta.lastUpdated', new Date());
                }
  
  
                if(get(newRecord, 'resourceType')){
                  if(get(newRecord, 'resourceType') !== routeResourceType){
                    // Unsupported Media Type
                    res.status(415).json({message: 'Wrong FHIR Resource.  Please check your endpoint.'});
                  } else {
                    newRecord.resourceType = routeResourceType;
                    newRecord._id = newlyAssignedId;

                    // Server MUST assign id on create (ignore client-provided id per FHIR spec)
                    newRecord.id = newlyAssignedId;
                    
      
                    newRecord = RestHelpers.toMongo(newRecord);
                    newRecord = RestHelpers.prepForUpdate(newRecord);
      
                    log.debug('newRecord', newRecord);
      
                    
                    if(! await Collections[collectionName].findOneAsync({id: newlyAssignedId})){
                      log.debug('No ' + routeResourceType + ' found.  Creating one.');

                      try {
                        const result = await Collections[collectionName].insertAsync(newRecord);

                        log.trace('result', result);
                        res.setHeader("Last-Modified", new Date().toUTCString());
                        res.setHeader("ETag", fhirVersion);

                        // Now that the record is written; if it was a Provenance, lets check the payload
                        if(collectionName === "Provenances"){

                          // The signed payload is stored only when the
                          // signature verifies against a trusted key and the
                          // payload is a directory resource
                          // (server/lib/provenanceVerification.js). A decode
                          // alone proves nothing about who signed it.
                          const provenanceCheck = provenanceVerification.verifyProvenanceSignature(
                            newRecord,
                            trustedProvenanceKeys()
                          );
                          const provenancePayload = provenanceCheck.verified ? provenanceCheck.payload : null;
                          const provenancePayloadResourceType = provenanceVerification.payloadInsertTarget(provenancePayload);

                          if(!provenanceCheck.verified){
                            log.warn('Provenance stored, but its signed payload was not acted on', { reason: provenanceCheck.reason });
                          } else if(!provenancePayloadResourceType){
                            log.warn('Provenance signature verified, but its payload is not a resource type that may be created this way', { resourceType: get(provenancePayload, 'resourceType') });
                          } else {
                            let provenanceCollectionName = FhirUtilities.pluralizeResourceName(provenancePayloadResourceType)
                            if(Collections[provenanceCollectionName]){
                              log.debug('Adding a new ' + provenancePayloadResourceType + ' from a verified Provenance signature payload.');
                              if(! await Collections[provenanceCollectionName].findOneAsync({id: provenancePayload.id})){
                                let payloadRecord = RestHelpers.toMongo(provenancePayload);
                                payloadRecord.resourceType = provenancePayloadResourceType;
                                delete payloadRecord._id;
                                await Collections[provenanceCollectionName].insertAsync(payloadRecord)
                              } else {
                                log.debug('A ' + provenancePayloadResourceType + ' with that id already exists; not replaced.');
                              }
                            } else {
                              log.warn('No collection for a verified Provenance payload', { resourceType: provenancePayloadResourceType });
                            }
                          }
                        }

                        // Re-enable the following for Abacus & SANER
                        // But document accordingly, and need to include Provenance stamping
                        // res.setHeader("MeasureReport", fhirPath + "/MeasureReport/" + result);
                        // res.setHeader("Location", "/MeasureReport/" + result);

                        // Fetch the created resource (use _id which is always set to newlyAssignedId)
                        const createdRecord = await Collections[collectionName].findOneAsync({_id: newlyAssignedId});

                        if (createdRecord) {
                          // Set Location header per FHIR spec (use record's FHIR id, not MongoDB _id)
                          res.setHeader("Location", `/${fhirPath}/${routeResourceType}/${get(createdRecord, 'id', newlyAssignedId)}`);

                          if(get(Meteor, 'settings.private.trace') === true) {
                            log.debug("Created resource:", createdRecord);
                          }

                          // Return the created resource directly (FHIR compliant - all versions)
                          res.status(201).json(RestHelpers.prepForFhirTransfer(createdRecord));
                        } else {
                          // Resource was inserted but couldn't be retrieved - server error
                          log.error(`POST /${fhirPath}/${routeResourceType} - Resource created but not found: ${newlyAssignedId}`);
                          res.status(500).json({
                            resourceType: "OperationOutcome",
                            issue: [{
                              severity: "error",
                              code: "exception",
                              details: { text: "Resource created but could not be retrieved" }
                            }]
                          });
                        }
                      } catch (error) {
                        log.trace('POST /fhir/' + routeResourceType + ' [error]', error);
                        log.error('POST /fhir/' + routeResourceType + ' error:', error.message);
                        // Bad Request
                        res.status(400).json({message: error.message});
                      }
                    } else {
                      // Already Exists
                      res.status(412).json();
                    }
                  } 
                }
              } else {
                // No body; Unprocessable Entity
                res.status(422).json();
              }
            } else {
              // Unauthorized
              res.status(401).json();
            }            
          }
        });
      }

      // Update 
      // https://www.hl7.org/fhir/http.html#update
      if(serverRouteManifest[routeResourceType].interactions.includes('update')){
        WebApp.handlers.put("/" + fhirPath + "/" + routeResourceType + "/:id", async (req, res) => {
          log.debug('================================================================');
          log.debug('PUT /' + fhirPath + '/' + routeResourceType + '/' + req.params.id);
        
          log.trace('req', req);
          logToInboundQueue(req);
          
          res.setHeader('Content-type', 'application/fhir+json;charset=utf-8');
          res.setHeader("ETag", fhirVersion);

          const gotToken = limiter.tryRemoveTokens(1);
          if (!gotToken) {
            res.status(429).json({message: "429 Too Many Requests - your IP is being rate limited"});
          } else {
            let accessTokenStr = (req.params && req.params.access_token) || (req.query && req.query.access_token);
          
            let authorizationContext = await parseUserAuthorization(req)
            
            if (await isAuthorized(authorizationContext)){
        
              if (req.body) {
                let newRecord = cloneDeep(req.body);

                log.trace('req.body', req.body);

                if (!newRecord || typeof newRecord !== 'object' || Array.isArray(newRecord)) {
                  sendBadRequest(res, 'The request body is not a resource');
                  return;
                }

                // The id in the URL is the record being written. A body that
                // names a different id is refused rather than allowed to
                // re-identify the stored record (security sweep 2026-12-22, C-3).
                const bodyId = get(newRecord, 'id');
                if (bodyId !== undefined && bodyId !== null && bodyId !== req.params.id) {
                  sendBadRequest(res, 'The resource id in the body does not match the id in the URL');
                  return;
                }
                newRecord.id = req.params.id;

                // CR-3 follow-up + CR-4 (security audit 2026-07-01) and security
                // sweep 2026-12-22 (C-3): on PUT, (a) govern client-supplied
                // meta.security (preserve the server's existing labels on update,
                // strip on create), then (b) authorize the write. An update must
                // be allowed for the stored record AND for the record as it will
                // be afterwards, so a record cannot be taken over or moved onto
                // another patient; with no stored record this is a create.
                {
                  const existingRecord = await Collections[collectionName].findOneAsync({ id: req.params.id });
                  const putInteraction = existingRecord ? 'update' : 'create';
                  const callerPrivileged = isPrivilegedFhirWriter(authorizationContext, routeResourceType, putInteraction);

                  newRecord = governSecurityLabels(newRecord, { existingRecord: existingRecord, callerMaySetSecurity: callerPrivileged });

                  const resultingRecord = existingRecord ? writeAuthorization.previewUpdate(existingRecord, newRecord) : newRecord;
                  if (!fhirWriteAllowed(res, authorizationContext, routeResourceType, putInteraction, resultingRecord, existingRecord)) {
                    return;
                  }
                }

                newRecord.resourceType = routeResourceType;
                newRecord = RestHelpers.toMongo(newRecord);
        
        
                newRecord = RestHelpers.prepForUpdate(newRecord);
        
                log.debug('-----------------------------------------------------------');
                log.trace('Received a new record to PUT into the database', newRecord);
        

                if(typeof Collections[collectionName] === "object"){
                  let numRecordsToUpdate = await Collections[collectionName].find({id: req.params.id}).countAsync();

                  log.debug('Number of records found matching the id: ', numRecordsToUpdate); 
                  
                  let newlyAssignedId;
          
                  if(numRecordsToUpdate > 0){
                    log.debug('Found existing records; this is an update interaction, not a create interaction');
                    log.debug(numRecordsToUpdate + ' records found...');
    
                    // don't need to send internal _ids
                    unset(newRecord, '_id');

                    // versioned, means we have prior versions and need to add a new one
                    if(get(Meteor, 'settings.private.fhir.rest.' + routeResourceType + ".versioning") === "versioned"){
                    // if(get(Meteor, 'settings.private.recordVersioningEnabled')){
                      log.debug('Versioned Collection: Trying to add another versioned record to the main Task collection.');
    
                      log.debug("Lets set a new version ID");
                      // Server MUST ignore client meta.versionId and assign its own (FHIR spec)
                      set(newRecord, 'meta.versionId', (numRecordsToUpdate + 1).toString());
                      set(newRecord, 'meta.lastUpdated', new Date());
        
                      log.debug("And add it to the history");

                      try {
                        const resultId = await Collections[collectionName].insertAsync(newRecord);

                        log.trace('resultId', resultId);

                        // this MeasureReport header was used in the SANER specification, I think
                        // don't remove, but it needs a conditional statement so it's not included on everything else
                        // res.setHeader("MeasureReport", fhirPath + "/" + routeResourceType + "/" + resultId);
                        res.setHeader("Last-Modified", new Date().toUTCString());


                        let updatedRecord = await Collections[collectionName].findOneAsync({_id: resultId});

                        log.trace("updatedRecord", updatedRecord);

                        let operationOutcome = {
                          "resourceType": "OperationOutcome",
                          "issue" : [{ // R!  A single issue associated with the action
                            "severity" : "information", // R!  fatal | error | warning | information
                            "code" : "informational", // R!  Error or warning code
                            "details" : {
                              "text": resultId,
                              "coding": [{
                                "system": "http://terminology.hl7.org/CodeSystem/operation-outcome",
                                "code": "MSG_UPDATED",
                                "display": "existing resource updated",
                                "userSelected": false
                              }]
                            }
                          }]
                        }

                        if(updatedRecord){
                          // success!
                          res.status(200).json(RestHelpers.prepForFhirTransfer(updatedRecord));
                        } else {
                          // success!
                          res.status(400).json();
                        }
                      } catch (error) {
                        log.trace('PUT /fhir/' + routeResourceType + '/' + req.params.id + "[error]", error);
                        log.error('PUT /fhir/' + routeResourceType + '/' + req.params.id + ' error:', error.message);
                        // Bad Request
                        res.status(400).json({message: error.message});
                      }
                    } else {
                      log.debug("There's existing records, but we're not a versioned collection");
                      log.debug("So we just need to update the record");

                      log.debug('Nonversioned Collection: Trying to update the existing record.');

                      // Get existing record's versionId to increment it
                      const existingRecord = await Collections[collectionName].findOneAsync({id: req.params.id});
                      const currentVersion = parseInt(get(existingRecord, 'meta.versionId', '0'));

                      // Server MUST ignore client meta.versionId and assign its own (FHIR spec)
                      set(newRecord, 'meta.versionId', (currentVersion + 1).toString());
                      set(newRecord, 'meta.lastUpdated', new Date());

                      try {
                        const result = await Collections[collectionName].updateAsync({id: req.params.id}, {$set: newRecord });

                        log.trace('result', result);
                        // keep the following; needed for SANER
                        // needs a conditional clause
                        // res.setHeader("MeasureReport", fhirPath + "/" + routeResourceType + "/" + result);
                        res.setHeader("Last-Modified", new Date().toUTCString());
                        res.setHeader("ETag", fhirVersion);

                        // this isn't a versioned collection, so we expect only a single record
                        let updatedRecord = await Collections[collectionName].findOneAsync({id: req.params.id});

                        if(updatedRecord){
                          log.trace("updatedRecord", updatedRecord);

                          // success!
                          res.status(200).json(RestHelpers.prepForFhirTransfer(updatedRecord));
                        } else {
                          // record not found after update
                          res.status(500).json({message: 'Record not found after update'});
                        }
                      } catch (error) {
                        log.trace('PUT /fhir/' + routeResourceType + '/' + req.params.id + "[error]", error);
                        log.error('PUT /fhir/' + routeResourceType + '/' + req.params.id + ' error:', error.message);
                        // Bad Request
                        res.status(400).json({message: error.message});
                      }
                    }
                    
                  // no existing records found, this is a create interaction
                  } else {        
                    log.debug('No matching records found.  Creating one.');
    
                    if(get(Meteor, 'settings.private.fhir.rest.' + routeResourceType + '.versioning') === "versioned"){
                      set(newRecord, 'meta.versionId', "1")
                    }

                    log.trace('newRecord', newRecord);

                    try {
                      const resultId = await Collections[collectionName].insertAsync(newRecord);

                      log.trace('resultId', resultId);
                      res.setHeader("MeasureReport", fhirPath + "/" + routeResourceType + "/" + resultId);
                      res.setHeader("Last-Modified", new Date().toUTCString());
                      res.setHeader("ETag", fhirVersion);

                      let updatedRecord = await Collections[collectionName].findOneAsync({_id: resultId});

                      // Created!
                      res.status(201).json(RestHelpers.prepForFhirTransfer(updatedRecord));
                    } catch (error) {
                      log.trace('PUT /fhir/' + routeResourceType + '/' + req.params.id + "[error]", error);
                      log.error('PUT /fhir/' + routeResourceType + '/' + req.params.id + ' error:', error.message);
                      // Bad Request
                      res.status(400).json({message: error.message});
                    }

                  }  
                } else {
                  log.debug(collectionName + ' collection not found.');
                }
              } else {
                // no body; Unprocessable Entity
                res.status(422).json();
              }
            } else {
              // Unauthorized
              res.status(401).json();
            }
          }
        });
      }

      // Patch Interaction
      // https://www.hl7.org/fhir/http.html#update
      // https://stackoverflow.com/questions/31683075/how-to-do-a-deep-comparison-between-2-objects-with-lodash  

      if(serverRouteManifest[routeResourceType].interactions.includes('patch')){
        WebApp.handlers.patch("/" + fhirPath + "/" + routeResourceType + "/:id", async (req, res) => {
          log.debug('================================================================'); 
          log.debug('PATCH /' + fhirPath + '/' + routeResourceType + '/' + req.params.id); 
        
          log.trace('req', req);
          logToInboundQueue(req);

          res.setHeader('Content-type', 'application/fhir+json;charset=utf-8');
          res.setHeader("ETag", fhirVersion);

          const gotToken = limiter.tryRemoveTokens(1);
          if (!gotToken) {
            res.status(429).json({message: "429 Too Many Requests - your IP is being rate limited"});
          } else {
            let accessTokenStr = (req.params && req.params.access_token) || (req.query && req.query.access_token);
        
            let authorizationContext = await parseUserAuthorization(req)
            if (await isAuthorized(authorizationContext)){
  
              if (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) {
                log.trace('req.body', req.body);
                log.debug('-----------------------------------------------------------');

                if(typeof Collections[collectionName] === "object"){
                  // The fields to patch are named in the query string; their
                  // new values are read from the same paths in the body.
                  const patchKeys = Object.keys(req.query || {}).filter(function(key){ return key !== 'access_token'; });
                  if (patchKeys.length === 0) {
                    sendBadRequest(res, 'Name the fields to patch in the query string');
                    return;
                  }
                  // Security sweep 2026-12-22 (C-3): the record's identity and
                  // type, Mongo operators and prototype paths are never patched.
                  // (The handler used to update whichever record the body's _id
                  // named.)
                  const forbiddenKeys = writeAuthorization.forbiddenPatchKeys(patchKeys);
                  if (forbiddenKeys.length > 0) {
                    log.warn('PATCH refused: forbidden field paths', { resourceType: routeResourceType, count: forbiddenKeys.length });
                    sendBadRequest(res, 'These fields cannot be patched: ' + forbiddenKeys.join(', '));
                    return;
                  }

                  // A versioned collection keeps several records under one id.
                  const targetRecords = await Collections[collectionName].find({id: req.params.id}).fetchAsync();
                  log.debug('Number of records found matching the id: ', targetRecords.length);
                  if (targetRecords.length === 0) {
                    res.status(404).json();
                    return;
                  }

                  // CR-4 (security audit 2026-07-01): a non-privileged writer
                  // cannot patch server-owned meta.security access labels. Drop
                  // any meta.security-targeting patch key (and the security
                  // sub-field of a wholesale meta patch) unless the caller is a
                  // privileged (system / clinician / administrator) writer.
                  const patchMaySetSecurity = isPrivilegedFhirWriter(authorizationContext, routeResourceType, 'update');
                  const setObjectPatch = {};
                  patchKeys.forEach(function(key){
                    setObjectPatch[key] = cloneDeep(get(req.body, key));
                  });
                  if (!patchMaySetSecurity) {
                    Object.keys(setObjectPatch).forEach(function(key){
                      if (key.indexOf('meta.security') === 0) {
                        delete setObjectPatch[key];
                      } else if (key === 'meta' && setObjectPatch[key] && typeof setObjectPatch[key] === 'object') {
                        delete setObjectPatch[key].security;
                      }
                    });
                  }
                  const missingValues = Object.keys(setObjectPatch).filter(function(key){ return setObjectPatch[key] === undefined; });
                  if (missingValues.length > 0) {
                    sendBadRequest(res, 'The body has no value for: ' + missingValues.join(', '));
                    return;
                  }
                  if (Object.keys(setObjectPatch).length === 0) {
                    sendBadRequest(res, 'Nothing to patch');
                    return;
                  }
                  log.debug('setObjectPatch', setObjectPatch);

                  // CR-3 (security audit 2026-07-01) and security sweep
                  // 2026-12-22 (C-3): the write must be allowed for each stored
                  // record AND for that record as it would be after the patch,
                  // so a patch cannot reach another patient's record or move a
                  // record onto another patient.
                  for (const targetRecord of targetRecords) {
                    const patchedPreview = writeAuthorization.previewPatch(targetRecord, setObjectPatch);
                    if (!fhirWriteAllowed(res, authorizationContext, routeResourceType, 'update', patchedPreview, targetRecord)) {
                      return;
                    }
                  }

                  // Update exactly the records that were authorized, by _id.
                  const targetIds = targetRecords.map(function(record){ return record._id; });
                  try {
                    const result = await Collections[collectionName].updateAsync({_id: {$in: targetIds}}, {$set: setObjectPatch}, {multi: true});
                    res.setHeader("Last-Modified", new Date().toUTCString());
                    if (targetRecords.length === 1) {
                      const patchedRecord = await Collections[collectionName].findOneAsync({_id: targetIds[0]});
                      res.status(200).json(RestHelpers.prepForFhirTransfer(patchedRecord));
                    } else {
                      res.status(200).json({message: result + " record(s) updated."});
                    }
                  } catch (patchError) {
                    log.error('PATCH /' + fhirPath + '/' + routeResourceType + ' failed', { message: patchError.message });
                    // Bad Request
                    res.status(400).json({message: patchError.message});
                  }
                } else {
                  log.debug(collectionName + ' collection not found.');
                  res.status(500).json({message: collectionName + ' collection not found.'});
                }
              } else {
                // no body; Unprocessable Entity
                res.status(422).json();
              }
            } else {
              // Unauthorized
              res.status(401).json();
            }            
          }
        });
      } else {
        WebApp.handlers.patch("/" + fhirPath + "/" + routeResourceType + "/:id", async (req, res) => {
          res.setHeader('Content-type', 'application/fhir+json;charset=utf-8');
          res.setHeader("ETag", fhirVersion);
          
          res.status(501).json();
        });
      }

      // Delete Interaction
      // https://www.hl7.org/fhir/http.html#delete
      if(serverRouteManifest[routeResourceType].interactions.includes('delete')){
        WebApp.handlers.delete("/" + fhirPath + "/" + routeResourceType + "/:id", async (req, res) => {
          log.debug('================================================================');
          log.debug('DELETE /' + fhirPath + '/' + routeResourceType + '/' + req.params.id);

          log.trace('req', req);
          logToInboundQueue(req);
          
          res.setHeader('Content-type', 'application/fhir+json;charset=utf-8');
          res.setHeader("ETag", fhirVersion);     
          
          const gotToken = limiter.tryRemoveTokens(1);
          if (!gotToken) {
            res.status(429).json({message: "429 Too Many Requests - your IP is being rate limited"});
          } else {
            let authorizationContext = await parseUserAuthorization(req)
            if (await isAuthorized(authorizationContext)){
              if(get(Meteor, 'settings.private.trace') === true) { 
                log.debug('Searching ' + collectionName + ' for ' + req.params.id, Collections[collectionName].find({_id: req.params.id}).countAsync()); 
              }
  
              if (await Collections[collectionName].find({id: req.params.id}).countAsync() === 0) {

                // Not Found
                res.status(404).json();

              } else {
                // CR-3 (security audit 2026-07-01) and security sweep 2026-12-22
                // (C-3): authorize the delete against every stored record with
                // this id (a versioned collection keeps several) before removing
                // anything. The record is known to exist here (count > 0), so a
                // refusal is 403 (not 404) and matches the instance-read denial.
                const targetRecords = await Collections[collectionName].find({id: req.params.id}).fetchAsync();
                for (const targetRecord of targetRecords) {
                  if (!fhirWriteAllowed(res, authorizationContext, routeResourceType, 'delete', undefined, targetRecord)) {
                    return;
                  }
                }
                try {
                  await Collections[collectionName].removeAsync({id: req.params.id});
                  // No Content
                  res.status(204).end();
                } catch (removeError) {
                  log.error('DELETE /' + fhirPath + '/' + routeResourceType + ' failed', { message: removeError.message });
                  // Conflict
                  res.status(409).json();
                }
              }
            } else {
              // Unauthorized
              res.status(401).json();
            }            
          }
        });
      }  else {
        WebApp.handlers.delete("/" + fhirPath + "/" + routeResourceType + "/:id", async (req, res) => {
          res.setHeader('Content-type', 'application/fhir+json;charset=utf-8');
          res.setHeader("ETag", fhirVersion);
          
          res.status(501).json();
        });
      }

      // Search Interaction
      // https://www.hl7.org/fhir/http.html#search
      if(serverRouteManifest[routeResourceType].search){
        WebApp.handlers.post("/" + fhirPath + "/" + routeResourceType + "/:param", async (req, res) => {
          // Always log POST requests to debug body parsing issues
          log.debug('================================================================');
          log.debug('POST /' + fhirPath + '/' + routeResourceType + '/:param');
          log.debug('POST req.params.param:', req.params.param);
          log.debug('POST req.body:', req.body);
          log.debug('POST req.body type:', typeof req.body);
          log.debug('POST req.rawBody:', req.rawBody);
          log.debug('POST content-type:', req.headers['content-type']);

          logToInboundQueue(req);

          log.debug('---------------------------------------');
          log.debug('Checking for chained queries (POST)....');
          log.debug('req.query', req.query);

          const gotToken = limiter.tryRemoveTokens(1);
          if (!gotToken) {
            res.status(429).json({message: "429 Too Many Requests - your IP is being rate limited"});
          } else {
            Object.keys(req.query).forEach(function(key){
              let result = 0;
              let queryParts = key.split(".");
              if(Array.isArray(queryParts)){
                result = queryParts.length;
                if(queryParts.length === 2){
                  
                }
              }
  
              return result;
            })
  
            res.setHeader('Content-type', 'application/fhir+json;charset=utf-8');
            res.setHeader("ETag", fhirVersion);
  
            let authorizationContext = await parseUserAuthorization(req)
            if (await isAuthorized(authorizationContext)){

              // The same scope check GET search applies (ONC g(10) DAT-PAT-9);
              // POST _search and $match used to skip it.
              if (!isResourceScopeAuthorized(authorizationContext, routeResourceType)) {
                res.status(403).json({
                  resourceType: "OperationOutcome",
                  issue: [{
                    severity: "error",
                    code: "forbidden",
                    diagnostics: `Access to ${routeResourceType} is not authorized by the granted scopes`
                  }]
                });
                return;
              }

              let matchingRecords = [];
              let payload = [];
              let searchLimit = 1000; // Match GET handler default from RestHelpers.generateMongoSearchOptions

              if (get(req, 'query._count') || get(req, 'body._count')) {
                searchLimit = parseInt(get(req, 'query._count') || get(req, 'body._count'));
              }

              if (req.params.param.includes('_search')) {
                // Debug: Log what we're receiving in the POST body
                log.debug('================================================================');
                log.debug('POST _search DEBUG - routeResourceType:', routeResourceType);
                log.debug('POST _search DEBUG - req.body:', req.body);
                log.debug('POST _search DEBUG - req.body type:', typeof req.body);
                log.debug('POST _search DEBUG - req.body length:', typeof req.body === 'string' ? req.body.length : (req.body ? Object.keys(req.body).length : 0));
                log.debug('POST _search DEBUG - req.query:', req.query);
                log.debug('POST _search DEBUG - req.rawBody:', req.rawBody);
                log.debug('POST _search DEBUG - content-type:', req.headers['content-type']);
                log.debug('POST _search DEBUG - content-length:', req.headers['content-length']);
                log.debug('POST _search DEBUG - transfer-encoding:', req.headers['transfer-encoding']);

                // Body parsing for POST _search
                // bodyParser middleware should have already parsed the body, but we add fallbacks
                let parsedBody = {};

                // First, try to use req.body if it was parsed by bodyParser as an object with content
                if (req.body && typeof req.body === 'object' && Object.keys(req.body).length > 0) {
                  parsedBody = req.body;
                  log.debug('POST _search DEBUG - using req.body from bodyParser (object):', parsedBody);
                }
                // Second, try to use req.body if it's a string (from bodyParser.text())
                else if (req.body && typeof req.body === 'string' && req.body.length > 0) {
                  try {
                    parsedBody = querystring.parse(req.body);
                    log.debug('POST _search DEBUG - parsed req.body string:', parsedBody);
                  } catch (parseErr) {
                    log.error('POST _search DEBUG - error parsing req.body string:', parseErr);
                  }
                }
                // Third, try to use rawBody if available (from verify callback)
                // This is the most reliable method since it captures the raw buffer
                if (Object.keys(parsedBody).length === 0 && req.rawBody && req.headers['content-type']?.includes('application/x-www-form-urlencoded')) {
                  try {
                    parsedBody = querystring.parse(req.rawBody);
                    log.debug('POST _search DEBUG - parsed from rawBody:', parsedBody);
                  } catch (parseErr) {
                    log.error('POST _search DEBUG - error parsing rawBody:', parseErr);
                  }
                }
                // Fourth, try to read from stream as last resort
                if (Object.keys(parsedBody).length === 0 && req.readable && req.headers['content-type']?.includes('application/x-www-form-urlencoded')) {
                  try {
                    const chunks = [];
                    for await (const chunk of req) {
                      chunks.push(chunk);
                    }
                    const rawBody = Buffer.concat(chunks).toString();
                    if (rawBody) {
                      parsedBody = querystring.parse(rawBody);
                      log.debug('POST _search DEBUG - parsed from stream:', parsedBody);
                    }
                  } catch (parseErr) {
                    log.error('POST _search DEBUG - error reading stream:', parseErr);
                  }
                }

                // Log if no body params were found
                if (Object.keys(parsedBody).length === 0) {
                  log.warn('POST _search WARNING - No body params found! Check body-parser middleware.');
                  log.warn('POST _search WARNING - req.body:', req.body);
                  log.warn('POST _search WARNING - req.rawBody:', req.rawBody);
                  log.warn('POST _search WARNING - content-type:', req.headers['content-type']);
                }

                // Merge URL query params with POST body params (FHIR allows both for POST _search)
                let searchParams = Object.assign({}, req.query, parsedBody);
                log.debug('POST _search DEBUG - merged searchParams:', searchParams);

                // Use SearchParametersEngine like GET handler does (instead of legacy generateMongoSearchQuery)
                let searchQuery = {};

                if (SearchParametersEngine.isEnabled() && SearchParametersEngine.isCompiled()) {
                  Object.keys(searchParams).forEach(function(queryKey) {
                    if (queryKey.startsWith('_')) return; // Skip special params like _count

                    const queryValue = searchParams[queryKey];
                    const newQueryPart = SearchParametersEngine.buildMongoQuery(routeResourceType, queryKey, queryValue);

                    if (newQueryPart) {
                      // Smart combination of $or clauses with $and (same logic as GET handler)
                      if (searchQuery.$or && newQueryPart.$or) {
                        if (!searchQuery.$and) {
                          searchQuery.$and = [{ $or: searchQuery.$or }];
                          delete searchQuery.$or;
                        }
                        searchQuery.$and.push({ $or: newQueryPart.$or });
                      } else if (newQueryPart.$or) {
                        searchQuery.$or = newQueryPart.$or;
                      } else {
                        Object.assign(searchQuery, newQueryPart);
                      }
                    }
                  });
                  log.debug('POST _search: Using SearchParametersEngine, query:', searchQuery);

                  // Handle patient parameter if not handled by SearchParametersEngine
                  // (some resources don't have explicit patient SearchParameter definitions)
                  // Note: Coverage uses beneficiary.reference, so we must check for it too
                  if (get(searchParams, 'patient') && !searchQuery['subject.reference'] && !searchQuery['beneficiary.reference'] && !searchQuery.$or && !searchQuery.$and) {
                    let patientId = get(searchParams, 'patient').replace(/^Patient\//, '');
                    console.log('POST _search: Adding patient filter via FhirUtilities.addPatientFilterToQuery()');  // phi-audit: ok
                    searchQuery = FhirUtilities.addPatientFilterToQuery(patientId, searchQuery);
                  } else if (get(searchParams, 'patient')) {
                    // If there's already a query, we need to combine with patient filter using $and
                    let patientId = get(searchParams, 'patient').replace(/^Patient\//, '');
                    let patientQuery = FhirUtilities.addPatientFilterToQuery(patientId, {});
                    if (Object.keys(patientQuery).length > 0) {
                      // Check if patient filter wasn't already handled by the engine
                      // Include beneficiary.reference check for Coverage resources
                      let queryStr = JSON.stringify(searchQuery);
                      if (!queryStr.includes('subject.reference') && !queryStr.includes('patient.reference') && !queryStr.includes('beneficiary.reference')) {
                        console.log('POST _search: Combining existing query with patient filter');  // phi-audit: ok
                        searchQuery = { $and: [searchQuery, patientQuery] };
                      }
                    }
                  }

                  // Handle status parameter if not handled by SearchParametersEngine
                  // (many resources have 'status' but may not have explicit SearchParameter definitions)
                  if (get(searchParams, 'status') && !searchQuery['status']) {
                    let statusValue = get(searchParams, 'status');
                    let queryStr = JSON.stringify(searchQuery);
                    if (!queryStr.includes('"status"')) {
                      log.debug('POST _search: Adding status filter directly');
                      if (searchQuery.$and) {
                        searchQuery.$and.push({ 'status': statusValue });
                      } else if (Object.keys(searchQuery).length > 0) {
                        searchQuery = { $and: [searchQuery, { 'status': statusValue }] };
                      } else {
                        searchQuery['status'] = statusValue;
                      }
                    }
                  }
                } else {
                  // Fallback: same SearchParameters-collection query builder as the GET
                  // handler, so GET and POST _search return identical result sets
                  // (US Core / Inferno (g)(10) count-parity requirement). The legacy
                  // generateMongoSearchQuery dropped status/category/intent and
                  // mis-built system|code tokens.
                  searchQuery = await buildSearchParameterFallbackQuery(routeResourceType, searchParams);
                  log.debug('POST _search: Using shared SearchParameters fallback (engine not ready)', searchQuery);
                }

                log.debug('POST _search DEBUG - generated searchQuery:', searchQuery);

                // TEMPORARY DIAGNOSTIC - Remove after debugging test 12.43.02
                // Adds diagnostic info to response header for debugging without server logs
                log.debug('=== DIAGNOSTIC OUTPUT ===');
                const diagnostic = {
                  timestamp: new Date().toISOString(),
                  resourceType: routeResourceType,
                  body: {
                    reqBody: req.body,
                    reqBodyType: typeof req.body,
                    rawBody: req.rawBody ? req.rawBody.substring(0, 200) : null,  // Truncate for header
                    contentType: req.headers['content-type'],
                    contentLength: req.headers['content-length']
                  },
                  parsing: {
                    parsedBody: parsedBody,
                    parsedBodyKeys: Object.keys(parsedBody),
                    searchParams: searchParams,
                    searchParamsKeys: Object.keys(searchParams)
                  },
                  query: {
                    searchQuery: searchQuery,
                    searchQueryKeys: Object.keys(searchQuery),
                    engineEnabled: SearchParametersEngine.isEnabled(),
                    engineCompiled: SearchParametersEngine.isCompiled()
                  }
                };
                log.debug('DIAGNOSTIC:', diagnostic);
                // Diagnostic header exposes query internals - only emit when the
                // deployment explicitly opts in via settings.private.debug
                if (get(Meteor, 'settings.private.debug') === true) {
                  // Note: Headers can be max ~8KB, so we truncate the diagnostic
                  try {
                    res.setHeader('X-Debug-Diagnostic', JSON.stringify(diagnostic));
                  } catch (headerErr) {
                    log.error('Could not set diagnostic header:', headerErr.message);
                  }
                }

                // Apply authorization filter (same as GET search)
                let userRole = get(authorizationContext, 'role', 'PAT');
                let mongoQuery = searchQuery;

                // Check if healthcare practitioner/provider with full access
                const isPractitioner = (userRole === 'healthcare practitioner' || userRole === 'healthcare provider');
                const practitionerFullAccess = get(Meteor, 'settings.private.accessControl.practitionerFullAccess', true);

                // Reference resources that don't belong to patient compartment per FHIR R4 spec
                // These are organizational resources accessible with appropriate scope without patient references
                const referenceResources = ['Location', 'Practitioner', 'PractitionerRole',
                                            'Organization', 'HealthcareService', 'Endpoint', 'Medication'];
                const isReferenceResource = referenceResources.includes(routeResourceType);

                if (userRole === "noauth" || userRole === "SYSTEM") {
                  // For noauth/SYSTEM, use the search query as-is (no auth restrictions)
                  mongoQuery = searchQuery;
                  log.debug('POST _search: NOAUTH/SYSTEM - no auth filter applied');
                } else if (isPractitioner && practitionerFullAccess) {
                  // Healthcare practitioner with full access - use search query as-is
                  mongoQuery = searchQuery;
                  log.debug('POST _search: Practitioner full access - no auth filter applied');
                } else if (isReferenceResource) {
                  // Reference resources bypass patient compartment filtering
                  // The scope check (isResourceScopeAuthorized) already verified access
                  mongoQuery = searchQuery;
                  log.phi('POST _search: Reference resource - no patient compartment filter applied for:', null, { action: 'search' });
                } else {
                  // Apply authorization filters
                  let authQuery = {$or: [
                    {'meta.security.display': {$eq: 'unrestricted'}}
                  ]};

                  if(routeResourceType === "Patient"){
                    if(get(authorizationContext, 'patientId')){
                      authQuery.$or.push({'id': get(authorizationContext, 'patientId')});
                    }
                  } else {
                    // FHIR resources use different reference paths for patients:
                    // - Some use 'subject.reference' (Observation, Condition, Procedure, DiagnosticReport, etc.)
                    // - Some use 'patient.reference' (AllergyIntolerance, CarePlan, CareTeam, Encounter, Immunization, MedicationRequest, etc.)
                    // - Coverage uses 'beneficiary.reference'
                    // References may be stored as: Patient/uuid, urn:uuid:uuid, or just uuid
                    if(get(authorizationContext, 'patientId')){
                      let patientId = get(authorizationContext, 'patientId');
                      let patientRefs = [
                        patientId,
                        'Patient/' + patientId,
                        'urn:uuid:' + patientId
                      ];
                      authQuery.$or.push({'subject.reference': { $in: patientRefs }});
                      authQuery.$or.push({'patient.reference': { $in: patientRefs }});
                      authQuery.$or.push({'beneficiary.reference': { $in: patientRefs }});
                    }
                  }

                  // Merge authorization query with search query
                  if(Object.keys(searchQuery).length > 0){
                    mongoQuery = { $and: [searchQuery, authQuery] };
                  } else {
                    mongoQuery = authQuery;
                  }

                  if(get(Meteor, 'settings.private.debug') === true) {
                    log.debug('POST _search mongoQuery with auth:', mongoQuery);
                  }
                }

                log.debug('POST _search DEBUG - final mongoQuery:', mongoQuery);
                matchingRecords = await Collections[collectionName].find(mongoQuery, {limit: searchLimit}).fetch();
                log.debug('POST _search DEBUG - matchingRecords count:', matchingRecords.length);
                log.debug('matchingRecords', matchingRecords);

                for (let record of matchingRecords) {
                  // Resolve conditional references for CareTeam (e.g., Practitioner?identifier=...)
                  if (routeResourceType === 'CareTeam') {
                    record = await RestHelpers.resolveConditionalReferences(record);
                  }

                  // check for security labels; otherwise assume normal access patterns
                  let recordSecurityLevel = get(record, 'meta.security[0].display', 'normal');
  
                  let accessGranted = false;
                  let permission;
  
                  if (get(Meteor, 'settings.private.fhir.disableAccessControl') === true) {
                    accessGranted = true;
                  } else {
                    permission = acl.can(userRole).execute('access').with({'securityLevel': recordSecurityLevel}).sync().on(routeResourceType);
                    log.debug('permission.granted: ' + permission.granted);
  
                    accessGranted = permission.granted;
                  }
  
                  if(accessGranted){                  
                      payload.push({
                      fullUrl: routeResourceType + "/" + get(record, 'id'),
                      resource: RestHelpers.prepForFhirTransfer(record),
                      request: {
                        method: "POST",
                        url: '/' + fhirPath + '/' + routeResourceType + '/' + JSON.stringify(req.query)
                      },
                      response: {
                        status: "200"
                      }
                    });
                  }
                }

                log.debug('payload', payload);
  
                // Success
                res.status(200).json(Bundle.generate(payload));
  
              //==============================================================================
              // this is operator logic, and will probably need to go into a switch statement
  
              // post /Organization/$match
              } else if (req.params.param.includes('$match')) {
                log.debug("$MATCH!!!!");
  
                log.debug('req.body.name', get(req, 'body.name'));
  
                let generatedQuery = {};
                let weighting = 0;
  
                // The name is matched as text. It used to be passed to Mongo as
                // a regular expression, so a caller could match everything.
                // full name - weighting: .50
                if(typeof get(req, 'body.name') === "string" && get(req, 'body.name').length > 0){
                  weighting = .5;
                  generatedQuery["name"] = {$regex: escapeRegExp(get(req, 'body.name'))}
                }               
  
                // full name - weighting: .50
                if(typeof get(req, 'body.name[0].text') === "string" && get(req, 'body.name[0].text').length > 0){
                  weighting = .5;
                  generatedQuery["name.text"] = {$regex: escapeRegExp(get(req, 'body.name[0].text'))}
                }               
  
                // NPI number - weighting: .99
                if(typeof get(req, 'body.identifier[0].value') === "string"){
                  weighting = .99;
                  generatedQuery["identifier.value"] = get(req, 'body.identifier[0].value')
                } 
                
  
                // With nothing to match on, the query would return the whole
                // collection.
                if(Object.keys(generatedQuery).length === 0){
                  sendBadRequest(res, '$match needs a name or an identifier to match on');
                  return;
                }

                // Security sweep 2026-12-22: $match is a search, so it gets the
                // role and patient-compartment limits search applies. It used
                // to return any patient's record to any signed-in caller.
                {
                  const matchRole = get(authorizationContext, 'role', 'PAT');
                  const acDisabled = get(Meteor, 'settings.private.fhir.disableAccessControl') === true;
                  const practitionerFullAccess = get(Meteor, 'settings.private.accessControl.practitionerFullAccess', true);
                  if (!acDisabled && !isCompartmentExempt({ role: matchRole, resourceType: routeResourceType, practitionerFullAccess: practitionerFullAccess })) {
                    if (!roleHasAccessTo(matchRole, routeResourceType)) {
                      res.status(403).json({
                        resourceType: "OperationOutcome",
                        issue: [{ severity: "error", code: "forbidden", diagnostics: `Access to ${routeResourceType} is not authorized` }]
                      });
                      return;
                    }
                    generatedQuery = { $and: [generatedQuery, buildPatientCompartmentQuery(authorizationContext, routeResourceType)] };
                  }
                }

                log.debug('generatedQuery', generatedQuery);
                matchingRecords = await Collections[collectionName].find(generatedQuery, {limit: searchLimit}).fetchAsync();
                log.debug('matchingRecords.length', matchingRecords.length);
  
                let payload = [];
  
                if(matchingRecords.length === 0 ){
                  res.status(400).json({
                    "resourceType": "OperationOutcome",
                    "severity": "warning",
                    "code": "invalid",
                    "details": {
                      "text": "No Resource found matching the query",
                      "coding": {
                        "system": "http://terminology.hl7.org/CodeSystem/operation-outcome",
                        "value": "MSG_NO_MATCH",
                        "display": "No Resource found matching the query"
                      }
                    }                
                  });
                } else {
                  matchingRecords.forEach(function(record){
                    // console.log('record', get(record, 'name'))
  
                    record.extension = [{
                      url: "https://build.fhir.org/ig/HL7/fhir-directory-attestation/match-quality",
                      valueDecimal: weighting
                    }];
  
                    delete record.text;
  
  
                    payload.push({
                      fullUrl: routeResourceType + "/" + get(record, 'id'),
                      resource: RestHelpers.prepForFhirTransfer(record),
                      request: {
                        method: "POST",
                        url: '/' + fhirPath + '/' + routeResourceType + '/' + JSON.stringify(req.query)
                      },
                      response: {
                        status: "200"
                      }
                    });
                  });
    
                  log.debug('payload', payload);
  
                  let payloadBundle = Bundle.generate(payload);
                  
    
                  // Success
                  res.status(200).json(payloadBundle)
                }
              } 

            } else {
              // Unauthorized
              res.status(401).json()
            }            
          }
        });

        // (A GET /:param search route used to be registered here. The instance
        // read route above, GET /:id, takes every such request first, and the
        // handler referenced an undefined variable, so it was removed.)
      }

      
    }
  });

  // Special FHIR Operations
  // Patient/$everything operation
  // https://www.hl7.org/fhir/patient-operation-everything.html
  WebApp.handlers.get("/" + fhirPath + "/Patient/:id/$everything", async (req, res) => {
    if(get(Meteor, 'settings.private.debug') === true) { 
      log.phi('> GET /' + fhirPath + '/Patient/' + req.params.id + '/$everything', null, { action: 'read' }); 
    }

    logToInboundQueue(req);

    res.setHeader("content-type", 'application/fhir+json;charset=utf-8');
    res.setHeader("ETag", fhirVersion);

    const gotToken = limiter.tryRemoveTokens(1);
    if (!gotToken) {
      res.status(429).json({message: "429 Too Many Requests - your IP is being rate limited"});
      return;
    }

    try {
      // Parse authorization
      let authorizationContext = await parseUserAuthorization(req);
      // isAuthorized is async: without the await this test was always false
      // and an unrecognised caller was never turned away here.
      if (!(await isAuthorized(authorizationContext))) {
        res.status(403).json({
          resourceType: "OperationOutcome",
          issue: [{
            severity: "error",
            code: "forbidden",
            diagnostics: "Access denied"
          }]
        });
        return;
      }

      const patientId = get(req, 'params.id');
      
      // First, verify the patient exists
      const patient = await Collections.Patients.findOneAsync({id: patientId});
      if (!patient) {
        res.status(404).json({
          resourceType: "OperationOutcome",
          issue: [{
            severity: "error",
            code: "not-found",
            diagnostics: `Patient with id ${patientId} not found`
          }]
        });
        return;
      }

      // Check if user has access to this patient
      const userRole = get(authorizationContext, 'role');
      const userId = get(authorizationContext, 'userId');
      const userPatientId = get(authorizationContext, 'patientId');
      
      // Access control: user can only access their own patient record unless they have elevated privileges
      const elevatedRoles = ['noauth', 'healthcare provider', 'healthcare practitioner', 'SYSTEM', 'admin'];
      const hasElevatedAccess = elevatedRoles.includes(userRole);
      
      if (!hasElevatedAccess && userPatientId !== patientId) {
        res.status(403).json({
          resourceType: "OperationOutcome",
          issue: [{
            severity: "error",
            code: "forbidden",
            diagnostics: "You can only access your own patient record"
          }]
        });
        return;
      }
      
      // Log HIPAA audit event for non-patient access
      if (hasElevatedAccess && userPatientId !== patientId) {
        const practitionerId = get(authorizationContext, 'practitionerId');
        log.debug(`[HIPAA AUDIT] $everything access: User ${userId} (role: ${userRole}, practitioner: ${practitionerId}) accessed Patient/${patientId}`);
        
        // Create formal AuditEvent record
        try {
          const auditEvent = {
            resourceType: "AuditEvent",
            type: {
              system: "http://terminology.hl7.org/CodeSystem/audit-event-type",
              code: "rest",
              display: "RESTful Operation"
            },
            subtype: [{
              system: "http://hl7.org/fhir/restful-interaction",
              code: "operation",
              display: "$everything"
            }],
            action: "R", // Read
            recorded: new Date().toISOString(),
            outcome: "0", // Success
            agent: [{
              type: {
                coding: [{
                  system: "http://terminology.hl7.org/CodeSystem/v3-ParticipationType",
                  code: userRole === 'healthcare practitioner' ? "PROV" : "CST",
                  display: userRole === 'healthcare practitioner' ? "Provider" : "Custodian"
                }]
              },
              who: {
                reference: practitionerId ? `Practitioner/${practitionerId}` : `User/${userId}`,
                display: `${userRole} user`
              },
              requestor: true
            }],
            source: {
              observer: {
                display: "Honeycomb FHIR Server"
              }
            },
            entity: [{
              what: {
                reference: `Patient/${patientId}`
              },
              type: {
                system: "http://terminology.hl7.org/CodeSystem/audit-entity-type",
                code: "1",
                display: "Person"
              },
              role: {
                system: "http://terminology.hl7.org/CodeSystem/object-role",
                code: "1",
                display: "Patient"
              }
            }]
          };
          
          // Store audit event asynchronously (don't block the response)
          if (AuditEvents) {
            AuditEvents.insertAsync(auditEvent).catch(err => {
              log.error('[HIPAA AUDIT] Failed to store AuditEvent:', err);
            });
          }
        } catch (error) {
          log.error('[HIPAA AUDIT] Error creating AuditEvent:', error);
        }
      }

      // ── Link-aware READ fan-out (design v2 PR8) ──────────────────────────
      // For an INTERACTIVE logged-in Meteor user (NOT an OAuth/SMART token) with
      // the patientSetFanOut setting enabled, widen the $everything search
      // across the account's link-resolved PatientSet — but ONLY when the target
      // patient is actually a member of that set. This never widens
      // authorization (the compartment/own-record check above already authorized
      // the target); it only expands the SEARCH to the sibling records the
      // interactive user legitimately owns. Token requests and the setting-off
      // path resolve to [patientId] → byte-for-byte identical to pre-PR8.
      let everythingPatientIds = [patientId];
      try {
        const isTokenAuthorized = patientSetFanOut.isTokenAuthorizedContext(authorizationContext);
        const fanOutSettingEnabled = get(Meteor, 'settings.private.accessControl.patientSetFanOut', false) === true;
        if (!isTokenAuthorized && fanOutSettingEnabled && userId) {
          const patientSet = await resolvePatientSet(userId);
          const decision = patientSetFanOut.shouldFanOut({
            isTokenAuthorized: isTokenAuthorized,
            settingEnabled: fanOutSettingEnabled,
            targetPatientId: patientId,
            memberPatientIds: get(patientSet, 'memberPatientIds', [])
          });
          if (decision.fanOut && Array.isArray(decision.patientIds) && decision.patientIds.length > 0) {
            everythingPatientIds = decision.patientIds;
            log.debug('Patient/$everything fan-out across link-resolved PatientSet', {
              targetPatientId: patientId,
              memberCount: everythingPatientIds.length,
              source: get(patientSet, 'source')
            });
          }
        }
      } catch (fanOutError) {
        // Fail safe: any resolver error falls back to the single-id path.
        log.warn('Patient/$everything fan-out resolution failed — using single-id path', { error: fanOutError && fanOutError.message });
        everythingPatientIds = [patientId];
      }

      // Initialize the bundle
      const bundle = {
        resourceType: "Bundle",
        type: "searchset",
        timestamp: new Date().toISOString(),
        total: 0,
        link: [{
          relation: "self",
          url: `${get(Meteor, 'settings.public.fhirUrl', 'http://localhost:3000')}/${fhirPath}/Patient/${patientId}/$everything`
        }],
        entry: []
      };

      // Add the patient resource first
      bundle.entry.push({
        fullUrl: `${get(Meteor, 'settings.public.fhirUrl', 'http://localhost:3000')}/${fhirPath}/Patient/${patientId}`,
        resource: RestHelpers.prepForFhirTransfer(patient),
        search: {
          mode: "match"
        }
      });

      // Define the collections to search and their patient reference paths
      const collectionsToSearch = [
        { collection: 'AllergyIntolerances', paths: ['patient.reference'] },
        { collection: 'Observations', paths: ['subject.reference'] },
        { collection: 'Conditions', paths: ['subject.reference'] },
        { collection: 'Procedures', paths: ['subject.reference'] },
        { collection: 'Encounters', paths: ['subject.reference', 'patient.reference'] },
        { collection: 'MedicationOrders', paths: ['patient.reference'] },
        { collection: 'MedicationStatements', paths: ['subject.reference'] },
        { collection: 'Immunizations', paths: ['patient.reference'] },
        { collection: 'CarePlans', paths: ['subject.reference', 'for.reference'] },
        { collection: 'Goals', paths: ['subject.reference', 'for.reference'] },
        { collection: 'DiagnosticReports', paths: ['subject.reference'] },
        { collection: 'DocumentReferences', paths: ['subject.reference'] },
        { collection: 'CareTeams', paths: ['subject.reference', 'patient.reference'] },
        { collection: 'ServiceRequests', paths: ['subject.reference'] },
        { collection: 'RiskAssessments', paths: ['subject.reference'] },
        { collection: 'ClinicalImpressions', paths: ['subject.reference'] },
        { collection: 'FamilyMemberHistories', paths: ['patient.reference'] },
        { collection: 'DeviceUseStatements', paths: ['subject.reference'] },
        { collection: 'Coverages', paths: ['beneficiary.reference'] },
        { collection: 'ExplanationOfBenefits', paths: ['patient.reference'] }
      ];

      // Search all collections in parallel
      const searchPromises = collectionsToSearch.map(async ({ collection, paths }) => {
        if (!Collections[collection]) {
          log.debug(`Collection ${collection} not found, skipping...`);
          return [];
        }

        // Build query for all possible patient reference paths. everythingPatientIds
        // is [patientId] on the single-id (default / token / setting-off) path and
        // the full link-resolved set only when fan-out is authorized above. The
        // reference-variant shapes per id are unchanged from the historical form.
        const referenceValues = [];
        everythingPatientIds.forEach(pid => {
          referenceValues.push(`Patient/${pid}`);
          referenceValues.push(`${get(Meteor, 'settings.public.fhirUrl', 'http://localhost:3000')}/${fhirPath}/Patient/${pid}`);
          referenceValues.push(pid);  // Some references might just have the ID
        });
        const orQueries = paths.map(path => {
          const query = {};
          query[path] = { $in: referenceValues };
          return query;
        });

        try {
          // Use find() with fetch() for now until we confirm the async pattern
          const resources = await Collections[collection].find(
            { $or: orQueries },
            { limit: 100 }  // Limit results per resource type
          ).fetch();

          return resources.map(resource => ({
            fullUrl: `${get(Meteor, 'settings.public.fhirUrl', 'http://localhost:3000')}/${fhirPath}/${resource.resourceType}/${resource.id}`,
            resource: RestHelpers.prepForFhirTransfer(resource),
            search: {
              mode: "include"
            }
          }));
        } catch (error) {
          log.error(`Error searching ${collection}:`, error);
          return [];
        }
      });

      // Wait for all searches to complete
      const searchResults = await Promise.all(searchPromises);
      
      // Flatten and add to bundle
      searchResults.forEach(results => {
        bundle.entry.push(...results);
      });

      // Update total
      bundle.total = bundle.entry.length;

      // Add metadata
      bundle.meta = {
        lastUpdated: new Date().toISOString()
      };

      log.phi(`Patient/$everything returned ${bundle.total} resources for patient ${patientId}`, null, { action: 'read' });
      
      res.status(200).json(bundle);

    } catch (error) {
      log.phi('Error in Patient/$everything', null, { action: 'read', error: error && error.message });
      res.status(500).json({
        resourceType: "OperationOutcome",
        issue: [{
          severity: "error",
          code: "exception",
          diagnostics: "Internal server error processing $everything operation"
        }]
      });
    }
  });

  // =============================================================================
  // BULK DATA EXPORT OPERATIONS
  // =============================================================================
  // Bulk Data endpoints are implemented in server/BulkData.js
  // See that file for: Group/$export, status polling, file download, cancellation
  // =============================================================================

  // Catch-all handler for unmatched FHIR routes
  // This prevents falling through to the Meteor app HTML
  WebApp.handlers.use("/" + fhirPath + "/", async (req, res, next) => {
    // Check if this request has already been handled
    if (res.headersSent) {
      return next();
    }
    
    // Extract the resource type from the URL
    const urlParts = req.url.split('/').filter(part => part);
    const resourceType = urlParts[0]?.split('?')[0]; // Remove query params

    if (req.method === 'OPTIONS') {
      log.warn('CORS preflight reached the catch-all (CORS disabled or misconfigured)', {
        url: req.url,
        origin: req.headers.origin,
        requestedHeaders: req.headers['access-control-request-headers'],
        hint: 'Check Meteor.settings.private.cors — see server/lib/Cors.js'
      });
    }

    log.debug(`Unhandled FHIR request: ${req.method} ${req.url}`);
    
    res.setHeader('Content-Type', 'application/fhir+json;charset=utf-8');
    res.statusCode = 404;
    res.end(JSON.stringify({
      resourceType: "OperationOutcome",
      issue: [{
        severity: "error",
        code: "not-found",
        details: {
          text: resourceType 
            ? `Resource type '${resourceType}' is not supported or not configured on this server`
            : `Invalid FHIR endpoint: ${req.url}`
        },
        diagnostics: "This endpoint is not available. Check the server's CapabilityStatement for supported resources and operations."
      }]
    }, null, 2));
  });

  log.debug('FHIR Server is online.');
} else {
  log.debug('FHIR Server is offline.  Settings file and route manifest not available.');
  WebApp.handlers.get("/" + fhirPath + "/" + routeResourceType, async (req, res) => {
    res.status(501).json();
  });
}
