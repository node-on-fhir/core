
import { Meteor } from 'meteor/meteor';
import { Random } from 'meteor/random';
import { fetch } from 'meteor/fetch';
import { get, has, set } from 'lodash';

import forge from 'node-forge';

let pki = forge.pki;
import jwt from 'jsonwebtoken';
import tokenSigner from '/server/lib/TokenSigner.js';

import ndjsonParser from 'ndjson-parse';

import { FhirUtilities } from '/imports/FhirUtilities';
import { AllergyIntolerances } from '/imports/lib/schemas/SimpleSchemas/AllergyIntolerances';
import { Bundles } from '/imports/lib/schemas/SimpleSchemas/Bundles';
import { CarePlans } from '/imports/lib/schemas/SimpleSchemas/CarePlans';
import { CodeSystems } from '/imports/lib/schemas/SimpleSchemas/CodeSystems';
import { Conditions } from '/imports/lib/schemas/SimpleSchemas/Conditions';
import { Communications } from '/imports/lib/schemas/SimpleSchemas/Communications';
import { CommunicationRequests } from '/imports/lib/schemas/SimpleSchemas/CommunicationRequests';
import { Devices } from '/imports/lib/schemas/SimpleSchemas/Devices';
import { Encounters } from '/imports/lib/schemas/SimpleSchemas/Encounters';
import { Endpoints } from '/imports/lib/schemas/SimpleSchemas/Endpoints';
import { Immunizations } from '/imports/lib/schemas/SimpleSchemas/Immunizations';
import { Lists } from '/imports/lib/schemas/SimpleSchemas/Lists';
import { Locations } from '/imports/lib/schemas/SimpleSchemas/Locations';
import { Medications } from '/imports/lib/schemas/SimpleSchemas/Medications';
import { MedicationOrders } from '/imports/lib/schemas/SimpleSchemas/MedicationOrders';
import { MedicationStatements } from '/imports/lib/schemas/SimpleSchemas/MedicationStatements';
import { MessageHeaders } from '/imports/lib/schemas/SimpleSchemas/MessageHeaders';
import { Measures } from '/imports/lib/schemas/SimpleSchemas/Measures';
import { MeasureReports } from '/imports/lib/schemas/SimpleSchemas/MeasureReports';
import { Organizations } from '/imports/lib/schemas/SimpleSchemas/Organizations';
import { Observations } from '/imports/lib/schemas/SimpleSchemas/Observations';
import { Patients } from '/imports/lib/schemas/SimpleSchemas/Patients';
import { Practitioners } from '/imports/lib/schemas/SimpleSchemas/Practitioners';
import { Procedures } from '/imports/lib/schemas/SimpleSchemas/Procedures';
import { Questionnaires } from '/imports/lib/schemas/SimpleSchemas/Questionnaires';
import { QuestionnaireResponses } from '/imports/lib/schemas/SimpleSchemas/QuestionnaireResponses';
import { SearchParameters } from '/imports/lib/schemas/SimpleSchemas/SearchParameters';
import { StructureDefinitions } from '/imports/lib/schemas/SimpleSchemas/StructureDefinitions';
import { ValueSets } from '/imports/lib/schemas/SimpleSchemas/ValueSets';
import { Tasks } from '/imports/lib/schemas/SimpleSchemas/Tasks';
import {
  loadCodeSystems,
  loadValueSets,
  loadSearchParameters,
  loadStructureDefinitions
} from './terminologyLoader.js';
import { requireSysadmin } from './requireSysadmin.js';
import { Roles } from 'meteor/alanning:roles';
import { hasRole } from '../lib/roleCheck.mjs';
import { assertSafeOutboundUrl, safeOutboundFetch } from '/imports/lib/outboundUrlPolicy.js';

const log = (Meteor.Logger ? Meteor.Logger.for('methods') : console);

//---------------------------------------------------------------------------
// Collections

// this is a little hacky, but it works to access our collections.
// we use to use Mongo.Collection.get(collectionName), but in Meteor 1.3, it was deprecated
// we then started using window[collectionName], but that only works on the client
// so we now take the window and 

let Collections = {};

if(Meteor.isClient){
  Collections = window;
}
if(Meteor.isServer){
  Collections.AllergyIntolerances = AllergyIntolerances;
  Collections.Bundles = Bundles;
  Collections.CarePlans = CarePlans;
  Collections.Conditions = Conditions;
  Collections.Communications = Communications;
  Collections.CommunicationRequests = CommunicationRequests;
  // CommunicationResponses dropped — no such collection in the host app (not a FHIR resource)
  Collections.Devices = Devices;
  Collections.Encounters = Encounters;
  Collections.Immunizations = Immunizations;
  Collections.Lists = Lists;
  Collections.Locations = Locations;
  Collections.Medications = Medications;
  Collections.MedicationOrders = MedicationOrders;
  Collections.MedicationStatements = MedicationStatements;
  Collections.MessageHeaders = MessageHeaders;
  Collections.Measures = Measures;
  Collections.MeasureReports = MeasureReports;
  Collections.Organizations = Organizations;
  Collections.Observations = Observations;
  Collections.Patients = Patients;
  Collections.Practitioners = Practitioners;
  Collections.Procedures = Procedures;
  Collections.Questionnaires = Questionnaires;
  Collections.QuestionnaireResponses = QuestionnaireResponses;
  Collections.Tasks = Tasks;
}


//--------------------------------------------------------------------------------
// Meteor Methods


// Provider-directory (mitre:national-directory) defines many UDAP / FHIR-infra
// methods that the host app now provides on its own (vault-server +
// hl7-fhir-data-infrastructure were absorbed into core). Registering a duplicate
// method name throws "A method named 'X' is already defined" at startup. So we
// collect the method definitions and register only the names the app does NOT
// already provide (e.g. generateCertificate, initSearchParameters,
// sendSoftwareStatement are skipped — the core versions win).
// FHIR meta.source lineage stamps — every hydration insert tags the dataset it
// came from, so scoped cleanup tooling can clear one source's records without
// trashing data hydrated by other importers (uniform convention with the
// synthea and lantern packages; see synthea.clearResearchData's source param).
// Upstream-directory proxy inserts stamp the actual upstream base URL instead.
const HYDRATION_SOURCE = {
    lantern: 'urn:honeycomb:hydration:lantern',
    nppes: 'urn:honeycomb:hydration:nppes',
    vhdir: 'urn:honeycomb:hydration:vhdir'
};
function stampSource(resource, sourceUri){
    if(sourceUri){
        set(resource, 'meta.source', sourceUri);
    }
    return resource;
}

const __pdMethods = {
    // initUsCore moved home to @node-on-fhir/us-core (2026-11-07) — this
    // package now peer-depends on us-core for the US Core conformance seed.
    generateCertificate: async function(){
        console.log("Generate certificate...")

        let privateKeyPem = get(Meteor, 'settings.private.x509.privateKey');
        let publicKeyPem = get(Meteor, 'settings.private.x509.publicKey');

        let privateKey = pki.privateKeyFromPem(privateKeyPem)
        let publicKey = pki.publicKeyFromPem(publicKeyPem)

        var certificatePem = "";

        if(privateKey){

            let cert = pki.createCertificate();

            cert.publicKey = publicKey;
            cert.serialNumber = '01';
            cert.validity.notBefore = new Date();
            cert.validity.notAfter.setFullYear(cert.validity.notBefore.getFullYear() + 1);

            var attrs = [{
                name: 'commonName',
                value: 'mitre.org'
                }, {
                name: 'countryName',
                value: 'US'
                }, {
                shortName: 'ST',
                value: 'Illinois'
                }, {
                name: 'localityName',
                value: 'Chicago'
                }, {
                name: 'organizationName',
                value: 'MITRE'
                }, {
                shortName: 'OU',
                value: 'MITRE'
            }];
            // cert.setSubject(attrs);
            cert.setIssuer(attrs);
            // SHA-256, not forge's SHA-1 default.
            cert.sign(privateKey, forge.md.sha256.create());

            console.log('cert', cert);

            certificatePem = pki.certificateToPem(cert);
            console.log('certificatePem', certificatePem)
        }

        return certificatePem;
    },
    generateAndSignJwt: async function(jwtPayload){
        // Neither the payload, the key nor the signed token is logged.
        let result = {};

        let privateKeyPem = get(Meteor, 'settings.private.x509.privateKey');
        if (!privateKeyPem) {
            throw new Meteor.Error('feature-disabled', 'JWT signing is not configured: set Meteor.settings.private.x509.privateKey');
        }

        // Signed synchronously through the token module. (The earlier
        // callback form returned before the callback had run, so the caller
        // received an empty result.)
        try {
            result.token = tokenSigner.signJwt(jwtPayload, privateKeyPem.trim(), {
                algorithm: 'RS256',
            });
        } catch (error) {
            log.error('JWT signing failed', { message: error.message });
        }

        return result;
    },
    // hasServerKeys moved to core (imports/api/serverConfiguration/methods.js):
    // the Keys & Certs panel depends on it, and defining it only here left that
    // panel dead whenever provider-directory wasn't loaded. Load order matters —
    // the workflow server-loader runs BEFORE core method files, so a copy here
    // would register first and make core's Meteor.methods() throw on collision.
    syncLantern: async function(){
        console.log("Scanning lantern file...");

        let fileContents = await Assets.getTextAsync('data/lantern/lantern_out.ndjson');
        console.log('data/lantern/lantern_out.ndjson')
        console.log(fileContents);

        const parsedNdjson = ndjsonParser(fileContents);

        if(Array.isArray(parsedNdjson)){
            for(const fhirResource of parsedNdjson){
                // console.log(get(fhirResource, 'resourceType'));
                if(get(fhirResource, 'resourceType') === "Endpoint"){
                    if(!has(fhirResource, 'id')){
                        fhirResource.id = Random.id();
                      }
                    await Endpoints.insertAsync(stampSource(fhirResource, HYDRATION_SOURCE.lantern))
                }
            }
        }
        console.log('Upload completed!')
        console.log("Endpoints count: " + await Endpoints.find().countAsync())
        
    },
    syncProviderDirectory: async function(){
        console.log("Scanning provider directory file...")

        let fileContents = await Assets.getTextAsync('data/nppes/parsed-npi-records-100k.ndjson');
        console.log('data/nppes/parsed-npi-records-100k.ndjson')
        console.log(fileContents);

        const parsedNdjson = ndjsonParser(fileContents);

        if(Array.isArray(parsedNdjson)){
            for(const fhirResource of parsedNdjson){
                //console.log(get(fhirResource, 'resourceType'));
                if(get(fhirResource, 'resourceType') === "Organization"){
                    if(!await Organizations.findOneAsync({"name": get(fhirResource, "name")})){
                        await Organizations.insertAsync(stampSource(fhirResource, HYDRATION_SOURCE.nppes))
                    }
                } else if(get(fhirResource, 'resourceType') === "Practitioner"){
                    let name = get(fhirResource, 'name[0].text');
                    //console.log(name);
                    if(!await Practitioners.findOneAsync({"name.0.text": name})){
                        await Practitioners.insertAsync(stampSource(fhirResource, HYDRATION_SOURCE.nppes), {filter: false, validate: false})
                    }

                }
            }
        }
    },
    syncUpstreamDirectory: async function(options){
        console.log("Syncing upstream directory....");

        let directoryUrl = get(Meteor, 'settings.public.interfaces.upstreamDirectory.channel.endpoint');


        let responseUrl = Meteor.absoluteUrl() + 'baseR4/Subscription';
        console.log("responseUrl", responseUrl);


        let subscriptionQuery = {};
        console.log('subscriptionQuery', subscriptionQuery);

        let payload = {
            "resourceType" : "Subscription",
            "id" : Random.id(),
            "status" : "active",
            "reason" : "Back-end subscription to updates in the Organization collection for the HL7 connectathon federated directory demo.",
            "criteria" : JSON.stringify(subscriptionQuery),
            "channel" : {
              "type" : "rest-hook",
              "endpoint" : responseUrl
            }
        };

        console.log('payload', payload);

        let subscriptionUrl = directoryUrl + '/Subscription/' + get(payload, 'id');
        console.log("subscriptionUrl", subscriptionUrl);


        try {
            const response = await fetch(subscriptionUrl, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify(payload)
            });
            const result = await response.json();
            console.log('result', result);
        } catch (error) {
            console.error('error', error);
        }        
    },
    // The four init* actions load the bundled terminology in ../data through
    // server/terminologyLoader.js (upsert by FHIR id). Role-gated in the
    // ServerMethods wrappers below.
    initCodeSystems: async function(){
        return await loadCodeSystems();
    },
    initSearchParameters: async function(){
        return await loadSearchParameters();
    },
    initStructureDefinitions: async function(){
        return await loadStructureDefinitions();
    },
    initValueSets: async function(){
        return await loadValueSets();
    },
    fetchWellKnownUdap: async function(wellKnownUdapUrl){
        // The URL is caller-supplied: no loopback, private or internal targets.
        assertSafeOutboundUrl(wellKnownUdapUrl, 'udap.fetchWellKnown');

        try {
            const response = await safeOutboundFetch(wellKnownUdapUrl, {}, 'udap.fetchWellKnown');
            return await response.json();
        } catch (error) {
            // node-fetch throws TypeError on malformed URLs; response.json()
            // throws SyntaxError on non-JSON bodies
            throw new Meteor.Error('fetch-failed', 'Unable to fetch .well-known/udap from ' + wellKnownUdapUrl + ': ' + error.message);
        }
    },
    sendSoftwareStatement: async function(options){
        // The URL is caller-supplied: no loopback, private or internal targets.
        // The statement itself is not logged.
        assertSafeOutboundUrl(get(options, 'url'), 'udap.sendSoftwareStatement');

        try {
            const response = await safeOutboundFetch(options.url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify(options.data)
            });
            return await response.json();
        } catch (error) {
            throw new Meteor.Error('fetch-failed', 'Unable to POST software statement to ' + get(options, 'url') + ': ' + error.message);
        }
    },
    fetchDefaultDirectoryQuery: async function(){

        let upstreamDirectory = get(Meteor, 'settings.public.interfaces.upstreamDirectory.channel.endpoint', '');
        let defaultDirectoryQuery = get(Meteor, 'settings.public.interfaces.upstreamDirectory.channel.path', '');

        
        async function fetchData(upstreamDirectory, path){
            try {
                const response = await fetch(upstreamDirectory + path + "&_count=10000");
                const parsedContent = await response.json();
                
                if(parsedContent){
                    log.debug('fetchDefaultDirectoryQuery Bundle total', { total: get(parsedContent, 'total') });
                    if(Array.isArray(parsedContent.entry)){
                        log.debug('fetchDefaultDirectoryQuery Bundle entry count', { count: parsedContent.entry.length });
    
                        if(get(parsedContent, 'resourceType') === "Bundle"){
                            console.log('Received a Bundle to proxy insert.') // phi-audit: ok
                            if(Array.isArray(parsedContent.entry)){
                                // looping through each of the Bundle entries
                                for(const proxyInsertEntry of parsedContent.entry){
                                    if(get(proxyInsertEntry, 'resource')){
                                        // we are running this, assuming that PubSub is in place and synchronizing data cursors
                                        log.debug('ProxyInsert received request', { resourceType: get(proxyInsertEntry, 'resource.resourceType') })
                            
                                        let response = false;
                                        // console.log('Collections', Collections)
                                        
                                        // console.log('FhirUtilities.pluralizeResourceName: ' + FhirUtilities.pluralizeResourceName(get(proxyInsertEntry, 'resource.resourceType')))
                                        // the cursor appears to exist
                                        if(typeof Collections[FhirUtilities.pluralizeResourceName(get(proxyInsertEntry, 'resource.resourceType'))] === "object"){
                            
                                            // there doesnt seem to be a pre-existing record
                                            if(!await Collections[FhirUtilities.pluralizeResourceName(get(proxyInsertEntry, 'resource.resourceType'))].findOneAsync({_id: proxyInsertEntry.resource._id})){
                                                console.log('Couldnt find record.  Inserting.')
                            
                                                // lets try to insert the record
                                                try {
                                                    response = await Collections[FhirUtilities.pluralizeResourceName(get(proxyInsertEntry, 'resource.resourceType'))].insertAsync(stampSource(proxyInsertEntry.resource, upstreamDirectory), {validate: false, filter: false});
                                                } catch(error) {
                                                    log.error('ProxyInsert insert error', { error: error?.message })
                                                }
                                            } else {
                                                console.log('Found a pre-existing copy of the record.  Thats weird and probably shouldnt be happening.');
                                            }
                                        } else {
                                            console.log('Cursor doesnt appear to exist');
                                        }
                                    } else {
                                        console.log('Received a request for a proxy insert, but no FHIR resource was attached to the received parameters object!'); // phi-audit: ok
                                    }
                                }
                            } else {
                                console.log("Bundle does not seem to have an array of entries.") // phi-audit: ok
                            }
                        } else {
                            // just a single resource, no need to loop through anything
                    
                            if(typeof Collections[FhirUtilities.pluralizeResourceName(get(parsedContent, 'resource.resourceType'))] === "object"){
                    
                                // there doesnt seem to be a pre-existing record
                                if(!await Collections[FhirUtilities.pluralizeResourceName(get(parsedContent, 'resource.resourceType'))].findOneAsync({_id: parsedContent.resource._id})){
                                    log.debug('Inserting record', { resourceType: FhirUtilities.pluralizeResourceName(get(parsedContent, 'resource.resourceType')) })
                        
                                    // lets try to insert the record
                                    try {
                                        await Collections[FhirUtilities.pluralizeResourceName(get(parsedContent, 'resource.resourceType'))].insertAsync(stampSource(parsedContent.resource, upstreamDirectory), {validate: false, filter: false});
                                    } catch(error) {
                                        log.error('ProxyInsert insert error (single resource)', { error: error?.message })
                                    }
                                } else {
                                    console.log('Found a pre-existing copy of the record.  Thats weird and probably shouldnt be happening.');
                                }
                            } else {
                                console.log('Cursor doesnt appear to exist');
                            }
                        }  
                    }  
                }
            } catch(error) {
                console.error('error', error)
            }
        }


        console.log('------------------------------------------');
        console.log('Fetch Default Query');
        console.log('');
        console.log('FHIR Server Base: ', upstreamDirectory);    
        console.log('Default Query:    ', defaultDirectoryQuery);
        console.log('');

        let paths = get(Meteor, 'settings.public.interfaces.upstreamDirectory.channel.paths');
        if(Array.isArray(paths)){
            for(const path of paths){
                await fetchData(upstreamDirectory, path);
            }
        } else {
            await fetchData(upstreamDirectory, defaultDirectoryQuery);
        }
    }
};

//--------------------------------------------------------------------------------
// ServerMethods registry (rpc-migration exemplar — Loop 1 template for large
// files: bodies stay in the legacy map above, each method gets a declarative
// Meteor.ServerMethods.define() with a canonical dotted name, its legacy name
// as an alias, and an explicit params adapter. Legacy DDP call sites keep
// working via the alias + the shim's positional adapter; new callers use
// Meteor.rpc(name, {named params}).
//
// Auth notes: the init/sync/config methods mutate server data. They require a
// signed-in user (requireAuth: true) and the sysadmin role
// (requireSysadmin, server/requireSysadmin.js).
// udap.signJwt signs with the server key, so it requires a signed-in admin or
// sysadmin (requireSigningRole below).

// Legacy alias only when the app core hasn't already claimed the name
// (core UDAP / search-parameter / vault-server methods win, as before).
// Role gate for signing with the server key: `admin` or `sysadmin`, read from
// the user document's `roles` array or from alanning:roles (an account can
// hold a role in either store).
const SIGNING_ROLES = ['admin', 'sysadmin'];
async function requireSigningRole(context){
  const userId = get(context, 'userId');
  if (userId && typeof userId === 'string') {
    const user = await Meteor.users.findOneAsync({ _id: userId }, { fields: { roles: 1 } });
    const roles = get(user, 'roles');
    if (SIGNING_ROLES.some(function(role){ return hasRole(roles, role); })) {
      return;
    }
    try {
      if ((await Roles.userIsInRoleAsync(userId, SIGNING_ROLES)) === true) {
        return;
      }
    } catch (error) {
      log.warn('role lookup through alanning:roles failed; treating as not permitted', { error: error.message });
    }
  }
  log.warn('signing refused: caller is not an admin or sysadmin', { userId: userId || null });
  throw new Meteor.Error('not-authorized', 'This action requires the admin or sysadmin role.');
}

function aliasIfFree(legacyName){
  const handlers = (Meteor.server && Meteor.server.method_handlers) || {};
  if (handlers[legacyName]) {
    console.log('[provider-directory] legacy name already defined by core, no alias:', legacyName);
    return [];
  }
  return [legacyName];
}

Meteor.ServerMethods.define('certificates.generate', {
  description: 'Generate an X.509 certificate from the configured key pair',
  aliases: aliasIfFree('generateCertificate'),
  requireAuth: true
}, async function(params, context){
  return await __pdMethods.generateCertificate();
});

Meteor.ServerMethods.define('udap.signJwt', {
  description: 'Sign a JWT payload with the server x509 key (UDAP software statements)',
  aliases: aliasIfFree('generateAndSignJwt'),
  // Signs with the server key: signed-in admin or sysadmin only.
  requireAuth: true,
  // Params (the JWT payload) are kept out of the rpc log.
  sensitive: true
}, async function(params, context){
  await requireSigningRole(context);
  return await __pdMethods.generateAndSignJwt(params);
});

Meteor.ServerMethods.define('providerDirectory.syncLantern', {
  description: 'Sync endpoint records from the Lantern service',
  aliases: aliasIfFree('syncLantern'),
  requireAuth: true
}, async function(params, context){
  await requireSysadmin(context);
  return await __pdMethods.syncLantern();
});

Meteor.ServerMethods.define('providerDirectory.sync', {
  description: 'Sync the provider directory from the configured source',
  aliases: aliasIfFree('syncProviderDirectory'),
  requireAuth: true
}, async function(params, context){
  await requireSysadmin(context);
  return await __pdMethods.syncProviderDirectory();
});

Meteor.ServerMethods.define('providerDirectory.syncUpstream', {
  description: 'Sync resources from the configured upstream FHIR directory',
  aliases: aliasIfFree('syncUpstreamDirectory'),
  requireAuth: true
}, async function(params, context){
  await requireSysadmin(context);
  return await __pdMethods.syncUpstreamDirectory(params);
});

Meteor.ServerMethods.define('codeSystems.initialize', {
  description: 'Load the bundled CodeSystem resources into the database',
  aliases: aliasIfFree('initCodeSystems'),
  requireAuth: true
}, async function(params, context){
  await requireSysadmin(context);
  return await __pdMethods.initCodeSystems();
});

Meteor.ServerMethods.define('searchParameters.initialize', {
  description: 'Load the bundled SearchParameter resources into the database',
  aliases: aliasIfFree('initSearchParameters'),
  requireAuth: true
}, async function(params, context){
  await requireSysadmin(context);
  return await __pdMethods.initSearchParameters();
});

Meteor.ServerMethods.define('structureDefinitions.initialize', {
  description: 'Load the bundled StructureDefinition resources into the database',
  aliases: aliasIfFree('initStructureDefinitions'),
  requireAuth: true
}, async function(params, context){
  await requireSysadmin(context);
  return await __pdMethods.initStructureDefinitions();
});

Meteor.ServerMethods.define('valueSets.initialize', {
  description: 'Load the bundled ValueSet resources into the database',
  aliases: aliasIfFree('initValueSets'),
  requireAuth: true
}, async function(params, context){
  await requireSysadmin(context);
  return await __pdMethods.initValueSets();
});

Meteor.ServerMethods.define('udap.fetchWellKnown', {
  description: 'Fetch a .well-known/udap document from a remote server',
  aliases: aliasIfFree('fetchWellKnownUdap'),
  requireAuth: true,
  positionalParams: ['wellKnownUdapUrl'],
  schemaObject: { type: 'object', properties: { wellKnownUdapUrl: { type: 'string' } }, required: ['wellKnownUdapUrl'] }
}, async function(params, context){
  return await __pdMethods.fetchWellKnownUdap(get(params, 'wellKnownUdapUrl'));
});

Meteor.ServerMethods.define('udap.sendSoftwareStatement', {
  description: 'Send a signed UDAP software statement to a registration endpoint',
  aliases: aliasIfFree('sendSoftwareStatement'),
  requireAuth: true
}, async function(params, context){
  return await __pdMethods.sendSoftwareStatement(params);
});

Meteor.ServerMethods.define('providerDirectory.fetchDefaultQuery', {
  description: 'Fetch the configured default query from the upstream directory',
  aliases: aliasIfFree('fetchDefaultDirectoryQuery'),
  requireAuth: true
}, async function(params, context){
  return await __pdMethods.fetchDefaultDirectoryQuery();
});