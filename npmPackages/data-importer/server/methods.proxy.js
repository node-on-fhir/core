/* xlsx.js (C) 2013-present  SheetJS -- http://sheetjs.com */
import { Meteor } from 'meteor/meteor';
import { check } from 'meteor/check';
import { get } from 'lodash';
import importWriteRules from '../lib/importWriteRules.js';
import { methodAccess, describeImporter, dropUnreachablePatientLinks, mayCreateRecord } from './importAccess.js';

const FhirUtilities = Meteor.FhirUtilities;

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
  if(typeof global !== 'undefined'){
    Collections = global.Collections;
  }
  // Collections.AllergyIntolerances = AllergyIntolerances;
  // Collections.Bundles = Bundles;
  // Collections.CarePlans = CarePlans;
  // Collections.Conditions = Conditions;
  // Collections.Communications = Communications;
  // Collections.CommunicationRequests = CommunicationRequests;
  // Collections.CommunicationResponses = CommunicationResponses;
  // Collections.Devices = Devices;  
  // Collections.Encounters = Encounters;
  // Collections.Immunizations = Immunizations;
  // Collections.Lists = Lists;
  // Collections.Locations = Locations;
  // Collections.Medications = Medications;
  // Collections.MedicationOrders = MedicationOrders;
  // Collections.MedicationStatements = MedicationStatements;
  // Collections.MessageHeaders = MessageHeaders;
  // Collections.Measures = Measures;
  // Collections.MeasureReports = MeasureReports;
  // Collections.Organizations = Organizations;
  // Collections.Observations = Observations;
  // Collections.Patients = Patients;
  // Collections.Procedures = Procedures;
  // Collections.Questionnaires = Questionnaires;
  // Collections.QuestionnaireResponses = QuestionnaireResponses;
  // Collections.Tasks = Tasks;
}

function pluralizeResourceName(resourceType){
  let pluralized = '';
  switch (resourceType) {
    case 'Binary':          
      pluralized = 'Binaries';
      break;
    case 'Library':      
      pluralized = 'Libraries';
      break;
    case 'SupplyDelivery':      
      pluralized = 'SupplyDeliveries';
      break;
    case 'ImagingStudy':      
      pluralized = 'ImagingStudies';
      break;        
    case 'FamilyMemberHistory':      
      pluralized = 'FamilyMemberHistories';
      break;        
    case 'ResearchStudy':      
      pluralized = 'ResearchStudies';
      break;        
    default:
      pluralized = resourceType + 's';
      break;
  }

  return pluralized;
};



// ServerMethods registry (rpc migration). The one live method here
// (saveUnknownResourceType) had NO auth guard historically; requireAuth now
// applies (default true). Renamed to the canonical dotted
// 'dataImporter.saveUnknownResourceType' with the bare legacy name as an alias
// for existing DDP call sites. phi:true — inserts patient clinical resources.
// Uses the global Meteor.ServerMethods per the npmPackages exemplar.
//
// CareCommons security assessment 2026-12-23 (NF-6): the body used to hand the
// client's object to a synchronous `<Collection>.insert` on bare globals, with
// no check of who the record was about. It is now an insert-only write through
// the same per-record rules as the warehouse import (server/importAccess.js):
// one of the nine resource types below, no operator keys, never over a stored
// record, and for a non-clinician only a record about a patient they can reach.
const SAVEABLE_COLLECTIONS = {
  AllergyIntolerance: 'AllergyIntolerances',
  Condition: 'Conditions',
  CarePlan: 'CarePlans',
  Encounter: 'Encounters',
  Immunization: 'Immunizations',
  MedicationStatement: 'MedicationStatements',
  Observation: 'Observations',
  Patient: 'Patients',
  Procedure: 'Procedures'
};

Meteor.ServerMethods.define('dataImporter.saveUnknownResourceType', {
  allow: 'authenticated',
  description: 'Insert a parsed FHIR resource into its collection by resourceType during data import',
  aliases: ['saveUnknownResourceType'],
  phi: true,
  positionalParams: ['unknownResourceTypeObject'],
  schemaObject: { type: 'object' }
}, async function(params, context){
    const resource = params;
    const resourceType = get(resource, 'resourceType');

    if (typeof resourceType !== 'string' || !Object.prototype.hasOwnProperty.call(SAVEABLE_COLLECTIONS, resourceType)) {
      context.log.warn('saveUnknownResourceType refused: unsupported resourceType');
      throw new Meteor.Error('invalid-params', 'That resource type cannot be saved here.');
    }

    const collectionName = SAVEABLE_COLLECTIONS[resourceType];
    const collection = get(global, 'Collections.' + collectionName);
    if (!collection || typeof collection.insertAsync !== 'function') {
      context.log.error('saveUnknownResourceType: collection not registered', { collectionName: collectionName });
      throw new Meteor.Error('collection-not-found', 'Collection not found: ' + collectionName);
    }

    if (resource._id !== undefined && (typeof resource._id !== 'string' || resource._id.length === 0 || resource._id.length > 256)) {
      throw new Meteor.Error('invalid-params', '_id must be a plain string.');
    }
    const unsafeKey = importWriteRules.findUnsafeKey(resource);
    if (unsafeKey) {
      throw new Meteor.Error('invalid-params', 'The resource may not contain the key "' + String(unsafeKey).slice(0, 60) + '".');
    }

    const access = methodAccess();
    const importer = await describeImporter(context);

    // Insert only: a stored record is never replaced through this method.
    if (resource._id) {
      const existing = await collection.findOneAsync({ _id: resource._id }, { fields: { _id: 1 } });
      if (existing) {
        throw new Meteor.Error('already-exists', 'A ' + resourceType + ' with that _id is already stored.');
      }
    }

    const decision = await mayCreateRecord(importer, resource);
    if (!decision.allowed) {
      context.log.warn('saveUnknownResourceType refused', { resourceType: resourceType, reason: decision.reason });
      throw new Meteor.Error('not-authorized', 'This ' + resourceType + ' was not saved: ' + decision.reason + '.');
    }
    if (resourceType === 'Patient') {
      const droppedLinks = await dropUnreachablePatientLinks(importer, resource);
      if (droppedLinks > 0) {
        context.log.warn('saveUnknownResourceType dropped patient links the caller cannot reach', { count: droppedLinks });
      }
    }

    const resultId = await collection.insertAsync(resource);

    // The same proof patients.insert leaves (imports/api/patients/patientOwnership.js):
    // this account created this Patient record, by its Mongo _id.
    if (resourceType === 'Patient' && resultId) {
      await Meteor.users.updateAsync({ _id: importer.userId }, { $addToSet: { createdPatientIds: String(resultId) } });
    }

    await access.audit(context, {
      method: 'dataImporter.saveUnknownResourceType',
      action: 'create',
      patientId: resourceType === 'Patient' ? String(resultId) : (access.patientIdOfRecord(resource) || undefined),
      resourceType: resourceType,
      resourceId: String(resultId),
      description: 'Saved one ' + resourceType + ' from the data importer'
    });

    context.log.info('Saved resource', { resourceType: resourceType, resultId: resultId });
    return resultId;
});

//   /* read the data and return the workbook object to the frontend */
//   proxyInsert: function(proxiedInsertRequest){
//     check(proxiedInsertRequest, Object);

//     if(get(proxiedInsertRequest, 'resourceType') === "Bundle"){
//       console.log('Received a Bundle to proxy insert.')
//       if(Array.isArray(proxiedInsertRequest.entry)){
//         // looping through each of the Bundle entries
//         proxiedInsertRequest.entry.forEach(function(proxyInsertEntry){
//           if(get(proxyInsertEntry, 'resource')){
//             // we are running this, assuming that PubSub is in place and synchronizing data cursors
//             console.log('ProxyInsert - Received a proxy request for a ' + get(proxyInsertEntry, 'resource.resourceType'))

//             let response = false;
//             // console.log('Collections', Collections)
            
//             // console.log('pluralizeResourceName: ' + pluralizeResourceName(get(proxyInsertEntry, 'resource.resourceType')))
//             // the cursor appears to exist
//             if(typeof Collections[pluralizeResourceName(get(proxyInsertEntry, 'resource.resourceType'))] === "object"){

//               // there doesnt seem to be a pre-existing record
//               if(!Collections[pluralizeResourceName(get(proxyInsertEntry, 'resource.resourceType'))].findOne({_id: proxyInsertEntry.resource._id})){
//                 console.log('Couldnt find record.  Inserting.')

//                 // lets try to insert the record
//                 response = Collections[pluralizeResourceName(get(proxyInsertEntry, 'resource.resourceType'))].insert(proxyInsertEntry.resource, {validate: false, filter: false}, function(error){
//                   if(error) {
//                     console.log('window(pluralizeResourceName(resource.resourceType)).insert.error', error)
//                   }                    
//                 });   
//               } else {
//                 console.log('Found a pre-existing copy of the record.  Thats weird and probably shouldnt be happening.');
//               }  
//             } else {
//               console.log('Cursor doesnt appear to exist');
//             }

//             return response;  
//           } else {
//             console.log('Received a request for a proxy insert, but no FHIR resource was attached to the received parameters object!');
//           }
//         })
//       } else {
//         console.log("Bundle does not seem to have an array of entries.")
//       }
//     } else {
//       // just a single resource, no need to loop through anything

//       if(typeof Collections[pluralizeResourceName(get(proxiedInsertRequest, 'resource.resourceType'))] === "object"){

//         // there doesnt seem to be a pre-existing record
//         if(!Collections[pluralizeResourceName(get(proxiedInsertRequest, 'resource.resourceType'))].findOne({_id: proxiedInsertRequest.resource._id})){
//           console.log('Couldnt find record; add a ' + pluralizeResourceName(get(proxiedInsertRequest, 'resource.resourceType')) + ' to the database.')

//           // lets try to insert the record
//           response = Collections[pluralizeResourceName(get(proxiedInsertRequest, 'resource.resourceType'))].insert(proxiedInsertRequest.resource, {validate: false, filter: false}, function(error){
//             if(error) {
//               console.log('window(pluralizeResourceName(resource.resourceType)).insert.error', error)
//             }                    
//           });   
//         } else {
//           console.log('Found a pre-existing copy of the record.  Thats weird and probably shouldnt be happening.');
//         }  
//       } else {
//         console.log('Cursor doesnt appear to exist');
//       }
//     }
    
//   },
//   /* read the data and return the workbook object to the frontend */
//   proxyInsertResource: function(proxiedInsertRequest){
//     check(proxiedInsertRequest, Object);

//     if (get(Meteor, 'settings.private.allowUnsafeProxy')) {
//       if(proxiedInsertRequest){
//         // we are running this, assuming that PubSub is in place and synchronizing data cursors
//         console.log('ProxyInsert - Received a proxiedInsertRequest to add to the distributed database.', proxiedInsertRequest)
          
//         let response = false;
//         // console.log('Collections', Collections)

//         // console.log('pluralizeResourceName: ' + pluralizeResourceName(get(proxiedInsertRequest, 'resource.resourceType')))
//         // the cursor appears to exist
//         if(typeof Collections[pluralizeResourceName(get(proxiedInsertRequest, 'resourceType'))] === "object"){

//           // there doesnt seem to be a pre-existing record
//           if(!Collections[pluralizeResourceName(get(proxiedInsertRequest, 'resourceType'))].findOne({_id: proxiedInsertRequest._id})){
//             console.log('Couldnt find record; attempting to add one to the database.')

//             // lets try to insert the record
//             response = Collections[pluralizeResourceName(get(proxiedInsertRequest, 'resourceType'))].insert(proxiedInsertRequest, {validate: false, filter: false}, function(error){
//               if(error) {
//                 console.log('window(pluralizeResourceName(resourceType)).insert.error', error)
//               }                    
//             });   
//           } else {
//             console.log('Found a pre-existing copy of the record.  Thats weird and probably shouldnt be happening.');
//           }  
//         } else {
//           console.log('Cursor doesnt appear to exist');
//         }

//         return response;
//       } else {
//         console.log('Received a request for a proxy insert, but received no FHIR resource!');
//       }
//     } else {
//       console.log('Received a request for a proxy insert, but user was not logged in!');
//       return "User not logged in!"
//     }




//   }