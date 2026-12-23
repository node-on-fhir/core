// packages/order-catalog/server/methods.js

// rpc-migration: Meteor.methods -> Meteor.ServerMethods.define (npmPackages
// exemplar — GLOBAL Meteor.ServerMethods). Names were already dotted-canonical
// (orderCatalog.*), so no renames/aliases. submitOrders had a `this.userId`
// guard -> requireAuth (default true); phi: true (patient FHIR orders).
// checkDrugInteractions / getCatalogItems were guard-less; checkDrugInteractions
// takes only medication codes (no patient data) -> requireAuth: false, phi: false;
// getCatalogItems returns a global catalog (no patient data) -> requireAuth: false.
//
// CareCommons security assessment 2026-12-23, NF-11: submitOrders placed
// ServiceRequest / MedicationRequest records against whatever patientId any
// signed-in user sent. Ordering is now limited to clinicians and
// administrators, the patient id is bound to the caller (requirePatientAccess),
// the order list is bounded and may not carry Mongo operators, and each
// submission is audited. checkDrugInteractions and getCatalogItems now require
// sign-in: every route that could call them does, and nothing calls them
// signed out.
import { Meteor } from 'meteor/meteor';
import { check, Match } from 'meteor/check';
import { Random } from 'meteor/random';
import { get } from 'lodash';

import {
  flattenCatalogPlanDefinition,
  CATALOG_USE_CONTEXTS
} from '../lib/CatalogPlanDefinitionBuilder.js';
import { methodAccess } from './methodAccess.js';

const log = (Meteor.Logger ? Meteor.Logger.for('methods') : console);

const MAX_ORDERS_PER_SUBMISSION = 100;

// =============================================================================
// SERVER METHODS
// =============================================================================

// ---------------------------------------------------------------------------
// SUBMIT ORDERS - ONC Compliant
// ---------------------------------------------------------------------------

Meteor.ServerMethods.define('orderCatalog.submitOrders', {
  description: 'Submit CPOE orders (lab/medication/radiology) as FHIR ServiceRequest/MedicationRequest resources with audit events',
  phi: true,
  allow: 'clinician',
  positionalParams: ['orderData'],
  schemaObject: {
    type: 'object',
    properties: {
      orderData: {
        type: 'object',
        properties: {
          patientId: { type: 'string' },
          orders: { type: 'array', items: { type: 'object' } },
          orderType: { type: 'string' },
          authorId: { type: 'string' },
          encounterId: { type: 'string' }
        },
        required: ['patientId', 'orders', 'orderType', 'authorId']
      }
    },
    required: ['orderData']
  }
}, async function(params, context){
    const orderData = params.orderData || {};
    context.log.info('orderCatalog.submitOrders');

    // Who may order, and for whom. The patient id the client sent must be a
    // plain string naming a patient this caller may reach.
    const access = methodAccess();
    await access.requireClinician(context, 'Placing orders');
    await access.requirePatientAccess(context, orderData.patientId);
    if (typeof orderData.orderType !== 'string' || orderData.orderType.length === 0 || orderData.orderType.length > 64) {
      throw new Meteor.Error('invalid-params', 'orderType must be a short string.');
    }
    if (!Array.isArray(orderData.orders) || orderData.orders.length === 0 || orderData.orders.length > MAX_ORDERS_PER_SUBMISSION) {
      throw new Meteor.Error('invalid-params', 'orders must be a list of 1 to ' + MAX_ORDERS_PER_SUBMISSION + ' orders.');
    }
    orderData.orders.forEach(function(order) {
      if (!order || typeof order !== 'object' || Array.isArray(order)) {
        throw new Meteor.Error('invalid-params', 'Each order must be an object.');
      }
    });
    // Order fields are copied into the stored resources
    access.assertNoOperators(orderData.orders, 'orders');
    if (orderData.encounterId !== undefined && orderData.encounterId !== null) {
      access.assertPlainId(orderData.encounterId, 'encounterId');
    }

    // FHIR ServiceRequest.encounter / MedicationRequest.encounter are 0..1.
    // Reference the active encounter when the client supplied one; otherwise
    // omit the field entirely (Session is client-only — never read it here).
    const encounterReference = orderData.encounterId
      ? { reference: `Encounter/${orderData.encounterId}` }
      : undefined;
    
    try {
      // Get FHIR collections
      const ServiceRequests = await global.Collections.ServiceRequests;
      const MedicationRequests = await global.Collections.MedicationRequests;
      const AuditEvents = await global.Collections.AuditEvents;
      const Patients = await global.Collections.Patients;
      
      // Verify patient exists.
      // Session may hold either the MongoDB _id or the FHIR id (for imported
      // patients these differ — selectedPatientId is typically the FHIR id).
      // Look up by _id first, then fall back to the FHIR id. Sequential
      // fallback only — never $or/|| (see .claude/rules/anti-patterns/id-lookup.md).
      let patient = null;
      let patientFhirId = orderData.patientId;
      let patientDisplay = 'Unknown Patient';

      if (Patients) {
        patient = await Patients.findOneAsync({ _id: orderData.patientId });
        if (!patient) {
          patient = await Patients.findOneAsync({ id: orderData.patientId });
        }
        if (!patient) {
          throw new Meteor.Error('patient-not-found', 'Patient not found.');
        }
        // Get FHIR id for reference
        patientFhirId = get(patient, 'id', orderData.patientId);

        // Assemble patient display name using FhirUtilities.
        // FhirUtilities is exposed on the SERVER as global.FhirUtilities
        // (server/main.js); Meteor.FhirUtilities is client-only (App.jsx).
        // Guard the host global per the load-order rule (npmPackages/CLAUDE.md),
        // with a small inline fallback so a missing global degrades gracefully.
        if (patient.name && patient.name.length > 0) {
          const FhirUtilities = global.FhirUtilities || Meteor.FhirUtilities;
          patientDisplay = (FhirUtilities && typeof FhirUtilities.assembleName === 'function')
            ? FhirUtilities.assembleName(patient.name[0])
            : [
                get(patient, 'name[0].given[0]', ''),
                get(patient, 'name[0].family', get(patient, 'name[0].text', ''))
              ].join(' ').trim() || 'Unknown Patient';
        }

        log.phi('Patient found', { patientId: patient._id, fhirId: patientFhirId, display: patientDisplay }, { action: 'read' });
      }

      // Get current user for practitioner display
      const currentUser = await Meteor.users.findOneAsync({ _id: context.userId });
      let practitionerDisplay = 'Unknown Provider';

      // Try to get name from user profile
      if (currentUser) {
        if (get(currentUser, 'profile.name')) {
          practitionerDisplay = get(currentUser, 'profile.name');
        } else if (get(currentUser, 'username')) {
          practitionerDisplay = get(currentUser, 'username');
        }
      }

      log.debug('Practitioner resolved for order submission', { userId: context.userId });
      
      const results = [];
      const timestamp = new Date().toISOString();
      
      // Process each order
      for (const order of orderData.orders) {
        let resource = null;
        let collection = null;
        
        if (orderData.orderType === 'laboratory') {
          // Create FHIR ServiceRequest for lab orders
          resource = {
            resourceType: 'ServiceRequest',
            id: Random.id(),
            status: 'active',
            intent: 'order',
            priority: order.priority || 'routine',
            code: {
              coding: [{
                system: 'http://loinc.org',
                code: order.code,
                display: order.display
              }],
              text: order.display
            },
            subject: {
              reference: `Patient/${patientFhirId}`,
              display: patientDisplay
            },
            encounter: encounterReference,
            occurrenceDateTime: timestamp,
            authoredOn: timestamp,
            requester: {
              reference: `Practitioner/${context.userId}`,
              display: practitionerDisplay
            },
            category: [{
              coding: [{
                system: 'http://snomed.info/sct',
                code: '108252007',
                display: 'Laboratory procedure'
              }]
            }],
            note: order.notes ? [{
              text: order.notes,
              time: timestamp,
              authorReference: {
                reference: `Practitioner/${context.userId}`
              }
            }] : undefined
          };
          
          collection = ServiceRequests;
          
        } else if (orderData.orderType === 'medication') {
          // Create FHIR MedicationRequest for medication orders
          resource = {
            resourceType: 'MedicationRequest',
            id: Random.id(),
            status: 'active',
            intent: 'order',
            priority: order.priority || 'routine',
            medicationCodeableConcept: {
              coding: [{
                system: 'http://www.nlm.nih.gov/research/umls/rxnorm',
                code: order.code,
                display: order.display
              }],
              text: order.display
            },
            subject: {
              reference: `Patient/${patientFhirId}`,
              display: patientDisplay
            },
            encounter: encounterReference,
            authoredOn: timestamp,
            requester: {
              reference: `Practitioner/${context.userId}`,
              display: practitionerDisplay
            },
            dosageInstruction: [{
              text: `${order.quantity || 1} ${order.form || 'unit'} ${order.frequency || 'daily'} for ${order.duration || 'as directed'}`,
              timing: {
                repeat: {
                  frequency: order.frequency === 'daily' ? 1 : 
                           order.frequency === 'bid' ? 2 :
                           order.frequency === 'tid' ? 3 :
                           order.frequency === 'qid' ? 4 : 1,
                  period: 1,
                  periodUnit: 'd'
                }
              },
              route: {
                coding: [{
                  system: 'http://snomed.info/sct',
                  code: order.route === 'PO' ? '26643006' :
                        order.route === 'IV' ? '47625008' :
                        order.route === 'IM' ? '78421000' :
                        order.route === 'SubQ' ? '34206005' : '26643006',
                  display: order.route || 'Oral'
                }]
              },
              doseAndRate: [{
                doseQuantity: {
                  value: parseFloat(order.strength) || 0,
                  unit: 'mg',
                  system: 'http://unitsofmeasure.org'
                }
              }]
            }],
            dispenseRequest: {
              quantity: {
                value: parseInt(order.quantity) || 30,
                unit: order.form || 'tablet'
              },
              expectedSupplyDuration: {
                value: parseInt(order.duration) || 30,
                unit: 'days',
                system: 'http://unitsofmeasure.org'
              }
            },
            note: order.notes ? [{
              text: order.notes,
              time: timestamp
            }] : undefined
          };

          collection = MedicationRequests;

        } else if (orderData.orderType === 'radiology') {
          // Create FHIR ServiceRequest for radiology/imaging orders
          // ONC §170.315(a)(3) - CPOE Diagnostic Imaging
          resource = {
            resourceType: 'ServiceRequest',
            id: Random.id(),
            status: 'active',
            intent: 'order',
            priority: order.priority || 'routine',

            // Main code: LOINC procedure code from RSNA Radiology Playbook
            code: {
              coding: [{
                system: 'http://loinc.org',
                code: order.code,
                display: order.display
              }],
              text: order.display
            },

            // Category: Imaging (SNOMED CT)
            category: [{
              coding: [{
                system: 'http://snomed.info/sct',
                code: '363679005',
                display: 'Imaging'
              }],
              text: 'Imaging'
            }],

            // Order detail: Modality (DICOM code)
            orderDetail: [{
              coding: [{
                system: 'http://dicom.nema.org/resources/ontology/DCM',
                code: order.modality,
                display: order.modalityDisplay
              }],
              text: order.modalityDisplay
            }],

            // Body site
            bodySite: order.bodyPart ? [{
              text: order.bodyPart,
              ...(order.bodyPartCode && {
                coding: [{
                  system: 'http://snomed.info/sct',
                  code: order.bodyPartCode,
                  display: order.bodyPart
                }]
              })
            }] : undefined,

            // Reason for order (ONC optional field for §170.315(a)(3))
            reasonCode: order.reasonForOrder ? [{
              text: order.reasonForOrder
            }] : undefined,

            // Patient reference (use FHIR id for reference)
            subject: {
              reference: `Patient/${patientFhirId}`,
              display: patientDisplay
            },

            // Encounter reference (0..1 — present only when supplied)
            encounter: encounterReference,

            // Timing
            occurrenceDateTime: timestamp,
            authoredOn: timestamp,

            // Requester (ordering provider)
            requester: {
              reference: `Practitioner/${context.userId}`,
              display: practitionerDisplay
            },

            // Supporting info: contrast, laterality, views as extensions
            extension: [],

            // Notes
            note: order.notes ? [{
              text: order.notes,
              time: timestamp,
              authorReference: {
                reference: `Practitioner/${context.userId}`
              }
            }] : undefined
          };

          // Add laterality extension if applicable
          if (order.selectedLaterality && order.selectedLaterality !== 'bilateral') {
            resource.extension.push({
              url: 'http://hl7.org/fhir/StructureDefinition/bodySite-laterality',
              valueCodeableConcept: {
                coding: [{
                  system: 'http://snomed.info/sct',
                  code: order.selectedLaterality === 'left' ? '7771000' : '24028007',
                  display: order.selectedLaterality === 'left' ? 'Left' : 'Right'
                }]
              }
            });
          }

          // Add contrast as extension
          if (order.contrast) {
            resource.extension.push({
              url: 'http://honeycomb3.io/fhir/StructureDefinition/contrast',
              valueString: order.contrast
            });
          }

          // Add views as extension
          if (order.views) {
            resource.extension.push({
              url: 'http://honeycomb3.io/fhir/StructureDefinition/views',
              valueString: order.views
            });
          }

          collection = ServiceRequests;
        } else {
          // Generic branch: registered plugin catalogs (client/catalogRegistry.js),
          // e.g. @orbital/dental. Catalog items may carry their own coding
          // system, a ServiceRequest.category Coding, and meta.profile stamps.
          resource = {
            resourceType: 'ServiceRequest',
            id: Random.id(),
            meta: Array.isArray(order.profileUrls) && order.profileUrls.length > 0
              ? { profile: order.profileUrls }
              : undefined,
            status: 'active',
            intent: 'order',
            priority: order.priority || 'routine',
            code: {
              coding: [{
                system: order.system || 'http://snomed.info/sct',
                code: order.code,
                display: order.display
              }],
              text: order.display
            },
            category: order.categoryCoding ? [{
              coding: [order.categoryCoding],
              text: order.categoryCoding.display
            }] : undefined,
            subject: {
              reference: `Patient/${patientFhirId}`,
              display: patientDisplay
            },
            encounter: encounterReference,
            occurrenceDateTime: timestamp,
            authoredOn: timestamp,
            requester: {
              reference: `Practitioner/${context.userId}`,
              display: practitionerDisplay
            },
            note: order.notes ? [{
              text: order.notes,
              time: timestamp,
              authorReference: {
                reference: `Practitioner/${context.userId}`
              }
            }] : undefined
          };

          collection = ServiceRequests;
        }

        // Insert the resource
        if (collection && resource) {
          const insertId = await collection.insertAsync(resource);
          results.push({
            id: insertId,
            resourceId: resource.id,
            resourceType: resource.resourceType
          });
          
          // Create audit event for ONC compliance
          if (AuditEvents) {
            await AuditEvents.insertAsync({
              resourceType: 'AuditEvent',
              type: {
                system: 'http://terminology.hl7.org/CodeSystem/audit-event-type',
                code: 'rest',
                display: 'RESTful Operation'
              },
              subtype: [{
                system: 'http://hl7.org/fhir/restful-interaction',
                code: 'create',
                display: 'create'
              }],
              action: 'C',
              recorded: timestamp,
              outcome: '0',
              outcomeDesc: 'Order created successfully',
              agent: [{
                who: {
                  reference: `Practitioner/${context.userId}`,
                  display: get(currentUser, 'profile.name', practitionerDisplay)
                },
                requestor: true
              }],
              source: {
                observer: {
                  display: 'Order Catalog CPOE System'
                },
                type: [{
                  system: 'http://terminology.hl7.org/CodeSystem/security-source-type',
                  code: '4',
                  display: 'Application Server'
                }]
              },
              entity: [{
                what: {
                  reference: `${resource.resourceType}/${resource.id}`
                },
                type: {
                  system: 'http://terminology.hl7.org/CodeSystem/audit-entity-type',
                  code: '2',
                  display: 'System Object'
                }
              }]
            });
          }
        }
      }
      
      // A clinician may order for any patient: the record of who did is the control.
      await access.audit(context, {
        method: 'orderCatalog.submitOrders',
        action: 'create',
        patientId: patient ? patient._id : orderData.patientId,
        resourceType: orderData.orderType === 'medication' ? 'MedicationRequest' : 'ServiceRequest',
        count: results.length,
        description: results.length + ' ' + orderData.orderType + ' order(s) placed'
      });

      log.info('Orders submitted', { count: results.length });
      return {
        success: true,
        message: `${results.length} orders submitted successfully`,
        orders: results
      };
      
    } catch (error) {
      log.error('orderCatalog.submitOrders failed', { message: error.message });
      if (error instanceof Meteor.Error && error.error === 'patient-not-found') {
        throw error;
      }
      throw new Meteor.Error('submit-failed', 'Failed to submit orders');
    }
});

// ---------------------------------------------------------------------------
// CHECK DRUG INTERACTIONS - ONC §170.315(a)(4) Compliance
// ---------------------------------------------------------------------------

Meteor.ServerMethods.define('orderCatalog.checkDrugInteractions', {
  description: 'Check a set of medication codes for known drug-drug interactions',
  // Operates on medication codes only (no patient data / no DB read). Signed-in
  // users only: the CPOE routes all require sign-in.
  allow: 'authenticated',
  phi: false,
  positionalParams: ['medicationCodes'],
  schemaObject: {
    type: 'object',
    properties: { medicationCodes: { type: 'array', items: { type: 'string' } } },
    required: ['medicationCodes']
  }
}, async function(params, context){
    const medicationCodes = (Array.isArray(params.medicationCodes) ? params.medicationCodes : []).filter(function(code) {
      return typeof code === 'string';
    }).slice(0, 200);
    context.log.info('orderCatalog.checkDrugInteractions');

    // Simplified interaction check for demonstration
    // In production, this would call a real drug interaction database
    const interactions = [];
    
    // Example known interactions
    const knownInteractions = [
      { drugs: ['308459', '312289'], severity: 'major', description: 'Increased risk of respiratory depression' },
      { drugs: ['314076', '310429'], severity: 'moderate', description: 'May increase risk of hypotension' }
    ];
    
    // Check for interactions
    knownInteractions.forEach(interaction => {
      const hasAll = interaction.drugs.every(drug => medicationCodes.includes(drug));
      if (hasAll) {
        interactions.push(interaction);
      }
    });
    
    return {
      hasInteractions: interactions.length > 0,
      interactions: interactions,
      checkedAt: new Date().toISOString()
    };
});

// ---------------------------------------------------------------------------
// GET CATALOG ITEMS
// ---------------------------------------------------------------------------

Meteor.ServerMethods.define('orderCatalog.getCatalogItems', {
  description: 'Return the orderable catalog (PlanDefinition order-sets) for a given catalog type',
  // Returns the global orderable catalog (no patient data). Signed-in users
  // only: the CPOE routes all require sign-in.
  allow: 'authenticated',
  positionalParams: ['catalogType'],
  schemaObject: {
    type: 'object',
    properties: { catalogType: { type: 'string', enum: ['laboratory', 'medication', 'procedure', 'imaging'] } },
    required: ['catalogType']
  }
}, async function(params, context){
    const catalogType = params.catalogType;
    if (typeof catalogType !== 'string' || !['laboratory', 'medication', 'procedure', 'imaging'].includes(catalogType)) {
      throw new Meteor.Error('invalid-params', 'Unknown catalog type.');
    }
    context.log.info('orderCatalog.getCatalogItems', { catalogType });

    const useContextCode = get(CATALOG_USE_CONTEXTS, catalogType, catalogType);

    const PlanDefinitions = get(global, 'Collections.PlanDefinitions');
    if (!PlanDefinitions) {
      log.warn('orderCatalog.getCatalogItems PlanDefinitions collection not available');
      return { catalogType: catalogType, items: [], lastUpdated: new Date().toISOString() };
    }

    const planDefinitions = await PlanDefinitions.find({
      'type.coding.code': 'order-set',
      'useContext.code.code': useContextCode
    }, { limit: 5000 }).fetchAsync();

    const items = planDefinitions
      .map(flattenCatalogPlanDefinition)
      .filter(function(item) { return item && item.code; });

    return {
      catalogType: catalogType,
      items: items,
      lastUpdated: new Date().toISOString()
    };
});