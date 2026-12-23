// packages/admin-tools/server/methods.js

import { Meteor } from 'meteor/meteor';
import { check, Match } from 'meteor/check';
import { get } from 'lodash';
import { methodAccess } from './methodAccess.js';

const log = (Meteor.Logger ? Meteor.Logger.for('methods') : console);

// List of known FHIR resource types
const FHIR_RESOURCE_TYPES = [
  'Patients', 'Practitioners', 'Organizations', 'Locations',
  'Observations', 'Conditions', 'Procedures', 'Encounters',
  'MedicationRequests', 'Medications', 'AllergyIntolerances',
  'Immunizations', 'DiagnosticReports', 'DocumentReferences',
  'CarePlans', 'CareTeams', 'Goals', 'ServiceRequests',
  'Devices', 'Substances', 'Specimens', 'ImagingStudies',
  'Compositions', 'Lists', 'Questionnaires', 'QuestionnaireResponses',
  'Tasks', 'Consents', 'Provenances', 'AuditEvents',
  'RelatedPersons', 'Persons', 'Groups', 'HealthcareServices',
  'Endpoints', 'Schedules', 'Slots', 'Appointments',
  'NutritionOrders', 'NutritionProducts', 'BodyStructures',
  'Communications', 'CommunicationRequests', 'Measures', 'MeasureReports'
];

// -----------------------------------------------------------------------------
// ServerMethods registry (rpc-migration). Bodies converted inline. These methods
// historically had their auth guards COMMENTED OUT (guard-less by intent — the
// admin dashboard is operator-facing). They are database-admin / destructive
// (dropCollection) operations, so requireAuth now defaults to true (behavior
// change noted: previously callable without login). The checkXSetting methods
// were requireAuth:false (see below for what they are now).
//
// CareCommons security assessment 2026-12-23 (NF-5): requireAuth alone let any
// signed-in account (a self-registered patient included) read and empty any
// collection. Every method here is now `allow: 'admin'` (admin / sysadmin),
// enforced by the pipeline before the handler runs. The three checkXSetting
// probes return one boolean each and are `allow: 'authenticated'`: the pages
// that call them sit behind sign-in, and Meteor.rpc sends the stored login
// token on mount, so nothing here needs to be public.

// Run another registered method as the calling user, through the full
// ServerMethods pipeline (sign-in, the target's own `allow`, param validation,
// PHI audit). Meteor.callAsync is not used: nested inside a handler it inherits
// the caller's userId only when the outer call arrived over DDP; when the outer
// call arrived over /api/rpc there is no DDP invocation to inherit from, so the
// target runs with userId null and no connection (inProcess). Neither is a
// dependable way to carry the caller's identity, so the identity is passed
// explicitly. A name that is not in the ServerMethods registry is refused.
async function invokeAsCaller(methodName, methodParams, context) {
  if (typeof methodName !== 'string' || methodName.length === 0 || methodName.length > 200) {
    throw new Meteor.Error('invalid-params', 'methodName must be a plain string.');
  }
  const entry = Meteor.ServerMethods.get(methodName);
  if (!entry) {
    throw new Meteor.Error('not-found', 'Method ' + methodName + ' is not defined');
  }
  return await Meteor.ServerMethods.invoke(methodName, methodParams || {}, {
    userId: context.userId,
    role: context.role,
    scopes: context.scopes || [],
    ip: context.ip,
    userAgent: context.userAgent
  });
}

Meteor.ServerMethods.define('adminTools.getCollectionStats', {
  allow: 'admin',
  description: 'Get document counts and FHIR flags for all registered collections'
}, async function(params, context) {
    const stats = [];

    // Get collections from global.Collections (set in server/main.js)
    const collections = global.Collections || Meteor.Collections || {};

    for (const [name, collection] of Object.entries(collections)) {
      if (collection && typeof collection.find === 'function') {
        try {
          let count = 0;

          // Use async count for Meteor v3
          if (typeof collection.countDocuments === 'function') {
            count = await collection.countDocuments({});
          } else if (typeof collection.find === 'function') {
            const cursor = collection.find({});
            if (typeof cursor.countAsync === 'function') {
              count = await cursor.countAsync();
            } else if (typeof cursor.count === 'function') {
              count = cursor.count();
            }
          }

          stats.push({
            name: name,
            count: count,
            isFhir: FHIR_RESOURCE_TYPES.includes(name)
          });
        } catch (error) {
          console.warn('[adminTools.getCollectionStats] Error counting ' + name + ':', error.message);
          stats.push({
            name: name,
            count: 0,
            isFhir: FHIR_RESOURCE_TYPES.includes(name),
            error: error.message
          });
        }
      }
    }

    // Sort by name
    stats.sort(function(a, b) {
      return a.name.localeCompare(b.name);
    });

    context.log.info('Returning collection stats', { count: stats.length });
    return stats;
});

/**
 * Get sample documents from a collection
 */
Meteor.ServerMethods.define('adminTools.getCollectionDocuments', {
  allow: 'admin',
  phi: true,
  description: 'Fetch sample documents from a named collection',
  positionalParams: ['collectionName', 'options'],
  schemaObject: {
    type: 'object',
    properties: {
      collectionName: { type: 'string' },
      options: {
        type: 'object',
        properties: { limit: { type: 'number' }, skip: { type: 'number' } }
      }
    },
    required: ['collectionName']
  }
}, async function(params, context) {
    const collectionName = params.collectionName;
    const options = params.options;

    const collections = global.Collections || Meteor.Collections || {};
    const collection = Object.prototype.hasOwnProperty.call(collections, collectionName) ? collections[collectionName] : null;

    if (!collection) {
      throw new Meteor.Error('collection-not-found', 'Collection not found: ' + collectionName);
    }

    // Clamp what the client asked for; never hand client options to Mongo.
    const requestedLimit = Number(get(options, 'limit', 5));
    const requestedSkip = Number(get(options, 'skip', 0));
    const queryOptions = {
      limit: Number.isInteger(requestedLimit) && requestedLimit > 0 ? Math.min(requestedLimit, 100) : 5,
      skip: Number.isInteger(requestedSkip) && requestedSkip > 0 ? requestedSkip : 0,
      sort: { _id: -1 }  // Most recent first
    };

    try {
      let documents = [];
      const cursor = collection.find({}, queryOptions);

      if (typeof cursor.fetchAsync === 'function') {
        documents = await cursor.fetchAsync();
      } else if (typeof cursor.fetch === 'function') {
        documents = cursor.fetch();
      }

      context.log.info('Returning documents', { count: documents.length, collectionName });
      await methodAccess().audit(context, {
        method: 'adminTools.getCollectionDocuments',
        action: 'read',
        resourceType: collectionName,
        count: documents.length,
        description: 'Administrator read raw documents from ' + collectionName
      });
      return documents;
    } catch (error) {
      context.log.error('getCollectionDocuments error', { message: error.message });
      throw new Meteor.Error('fetch-error', 'Error fetching documents: ' + error.message);
    }
});

/**
 * Get server-side session/connection info. Administrator-only diagnostic: it
 * returns the request headers the server saw, and nothing in the client calls
 * it before sign-in.
 */
Meteor.ServerMethods.define('adminTools.getConnectionInfo', {
  allow: 'admin',
  description: 'Report the caller server-side connection and session info'
}, function(params, context) {
    return {
      connectionId: context.connection ? context.connection.id : null,
      clientAddress: context.ip || (context.connection ? context.connection.clientAddress : null),
      httpHeaders: context.connection ? context.connection.httpHeaders : null,
      userId: context.userId
    };
});

/**
 * Drop all documents from a collection (destructive)
 */
Meteor.ServerMethods.define('adminTools.dropCollection', {
  allow: 'admin',
  description: 'Remove every document from a named collection',
  positionalParams: ['collectionName'],
  schemaObject: {
    type: 'object',
    properties: { collectionName: { type: 'string' } },
    required: ['collectionName']
  }
}, async function(params, context) {
    const collectionName = params.collectionName;

    const collections = global.Collections || Meteor.Collections || {};
    const collection = Object.prototype.hasOwnProperty.call(collections, collectionName) ? collections[collectionName] : null;

    if (!collection) {
      throw new Meteor.Error('collection-not-found', 'Collection not found: ' + collectionName);
    }

    try {
      // Get count before dropping
      let countBefore = 0;
      const cursor = collection.find({});
      if (typeof cursor.countAsync === 'function') {
        countBefore = await cursor.countAsync();
      } else if (typeof cursor.count === 'function') {
        countBefore = cursor.count();
      }

      // Remove all documents
      let result;
      if (typeof collection.removeAsync === 'function') {
        result = await collection.removeAsync({});
      } else if (typeof collection.remove === 'function') {
        result = collection.remove({});
      }

      context.log.info('Dropped documents', { count: countBefore, collectionName });
      await methodAccess().audit(context, {
        method: 'adminTools.dropCollection',
        action: 'delete',
        resourceType: collectionName,
        count: countBefore,
        description: 'Administrator removed every document from ' + collectionName
      });

      return {
        success: true,
        collection: collectionName,
        documentsRemoved: countBefore
      };
    } catch (error) {
      context.log.error('dropCollection error', { message: error.message });
      await methodAccess().audit(context, {
        method: 'adminTools.dropCollection',
        action: 'delete',
        resourceType: collectionName,
        success: false,
        description: 'Removing every document from ' + collectionName + ' failed'
      });
      throw new Meteor.Error('drop-error', 'Error dropping collection: ' + error.message);
    }
});

/**
 * Execute a registered admin method by name. Allows packages to define their
 * own admin methods that can be called generically.
 */
Meteor.ServerMethods.define('adminTools.executeMethod', {
  allow: 'admin',
  description: 'Invoke another registered admin method by name',
  positionalParams: ['methodName', 'params'],
  schemaObject: {
    type: 'object',
    properties: { methodName: { type: 'string' }, params: { type: 'object' } },
    required: ['methodName']
  }
}, async function(params, context) {
    const methodName = params.methodName;
    const methodParams = params.params;

    context.log.info('Executing method', { methodName });

    // Recorded before the target runs, so an attempt is on the trail even when
    // the target refuses or fails. Method name only, never the params.
    await methodAccess().audit(context, {
      method: 'adminTools.executeMethod',
      action: 'execute',
      description: 'Administrator ran ' + String(methodName).slice(0, 200) + ' from the database admin page'
    });

    try {
      // The target runs as the calling user through the normal pipeline, so its
      // own access rule still applies (see invokeAsCaller above).
      const result = await invokeAsCaller(methodName, methodParams, context);

      context.log.info('Method completed', { methodName });

      return {
        success: true,
        methodName: methodName,
        result: result
      };
    } catch (error) {
      context.log.error('executeMethod error', { methodName, message: error.message });
      // A refusal by the target's own gate stays a refusal for the caller.
      if (error && (error.error === 'not-authorized' || error.error === 'not-found' || error.error === 'invalid-params')) {
        throw error;
      }
      throw new Meteor.Error('method-error', 'Error executing method: ' + error.message);
    }
});

/**
 * Initialize a collection with sample data. Generic initializer — packages can
 * override with specific implementations.
 */
Meteor.ServerMethods.define('adminTools.initializeCollection', {
  allow: 'admin',
  description: 'Run the resource-specific initializer for a named collection',
  positionalParams: ['collectionName'],
  schemaObject: {
    type: 'object',
    properties: { collectionName: { type: 'string' } },
    required: ['collectionName']
  }
}, async function(params, context) {
    const collectionName = params.collectionName;

    const collections = global.Collections || Meteor.Collections || {};
    const collection = Object.prototype.hasOwnProperty.call(collections, collectionName) ? collections[collectionName] : null;

    if (!collection) {
      throw new Meteor.Error('collection-not-found', 'Collection not found: ' + collectionName);
    }

    // Check if there's a specific initialize method for this collection
    const specificMethodName = collectionName.toLowerCase() + '.initialize';

    try {
      // Try to call the specific initializer if it exists
      const result = await invokeAsCaller(specificMethodName, {}, context);
      context.log.info('Called initializer', { specificMethodName });
      await methodAccess().audit(context, {
        method: 'adminTools.initializeCollection',
        action: 'execute',
        resourceType: collectionName,
        description: 'Administrator ran ' + specificMethodName
      });
      return {
        success: true,
        collection: collectionName,
        method: specificMethodName,
        result: result
      };
    } catch (error) {
      // If specific method doesn't exist, return info
      if (error.error === 404 || error.error === 'not-found' || String(error.message || '').includes('not found')) {
        context.log.info('No specific initializer', { collectionName });
        return {
          success: false,
          collection: collectionName,
          message: 'No initializer method found for this collection. Expected: ' + specificMethodName
        };
      }
      throw error;
    }
});

/**
 * Check whether patient archival is allowed via server-side private settings.
 * Any signed-in account: returns one boolean, nothing else.
 */
Meteor.ServerMethods.define('adminTools.checkArchivalSetting', {
  description: 'Report whether patient archival is enabled in server settings',
  allow: 'authenticated'
}, async function() {
    const allowArchival = get(Meteor, 'settings.private.allowPatientArchival', false);
    log.debug('adminTools.checkArchivalSetting allowPatientArchival', { allowArchival });
    return { allowPatientArchival: allowArchival };
});

/**
 * Check whether patient renaming is allowed via server-side private settings.
 * Any signed-in account: returns one boolean, nothing else.
 */
Meteor.ServerMethods.define('adminTools.checkRenameSetting', {
  description: 'Report whether patient renaming is enabled in server settings',
  allow: 'authenticated'
}, async function() {
    const allowRename = get(Meteor, 'settings.private.allowPatientRename', false);
    log.debug('adminTools.checkRenameSetting allowPatientRename', { allowRename });
    return { allowPatientRename: allowRename };
});

/**
 * Check whether patient anonymization is allowed via server-side private settings.
 * Any signed-in account: returns one boolean, nothing else.
 */
Meteor.ServerMethods.define('adminTools.checkAnonymizationSetting', {
  description: 'Report whether patient anonymization is enabled in server settings',
  allow: 'authenticated'
}, async function() {
    const allowAnonymization = get(Meteor, 'settings.private.allowPatientAnonymization', false);
    log.debug('adminTools.checkAnonymizationSetting allowPatientAnonymization', { allowAnonymization });
    return { allowPatientAnonymization: allowAnonymization };
});
