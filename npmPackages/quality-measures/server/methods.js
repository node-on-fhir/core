// packages/quality-measures/server/methods.js

import { Meteor } from 'meteor/meteor';
import { check, Match } from 'meteor/check';
import { get } from 'lodash';
import { Random } from 'meteor/random';
import { evaluatePacioMeasure } from './measure-calculator';
import { isPacioMeasure, getPacioMeasure } from '../lib/pacio-measures';
import { QualityMeasureFilterSets } from '../lib/collections';
import { methodAccess, barePatientId } from './methodAccess.js';
import { upsertBundleResource } from './measure-bundle-methods';

const log = (Meteor.Logger ? Meteor.Logger.for('methods') : console);

// Shared calculation body used by qualityMeasures.calculate and
// qualityMeasures.calculateWithFilters (no server-side Meteor.call).
// options.patientIds (optional) restricts the population loop (filtering).
export async function runCalculation(params, userId, options = {}) {
  // Fetch measure definition
  const measure = await getMeasureDefinition(params.measureId);
  if (!measure) {
    // Explain WHY it can't run (no bundle imported, no ELM, ...) rather than
    // a bare not-found — the client surfaces this reason verbatim.
    const { getMeasureComputability } = require('./fqm-engine');
    const computability = await getMeasureComputability(params.measureId);
    if (get(computability, 'reason')) {
      throw new Meteor.Error('not-computable', computability.reason);
    }
    throw new Meteor.Error('not-found', 'Measure not found: ' + params.measureId);
  }

  const engine = isPacioMeasure(params.measureId) ? 'pacio-evaluator' : 'fqm-execution';

  // An individual report without a target patient would silently fall through
  // to the population loop below — surprising and expensive. Fail loudly.
  if (params.reportType === 'individual' && !params.patientId) {
    throw new Meteor.Error('invalid-parameters',
      'Individual report requires a patientId. Use reportType "summary" for population calculation.');
  }

  // Create MeasureReport resource
  const measureReport = {
    resourceType: 'MeasureReport',
    id: Random.id(),
    meta: {
      versionId: '1',
      lastUpdated: new Date().toISOString()
    },
    status: 'complete',
    type: params.reportType,
    measure: `Measure/${get(measure, 'id', params.measureId)}`,
    date: new Date().toISOString(),
    reporter: {
      reference: `Organization/${Meteor.settings?.organizationId || 'org-1'}`
    },
    period: {
      start: params.periodStart,
      end: params.periodEnd
    },
    group: []
  };

  let evaluationResult = null;
  let patientResults = null;

  // Calculate based on report type
  if (params.reportType === 'individual' && params.patientId) {
    // Individual patient calculation
    const result = await calculateIndividualMeasure(measure, params.patientId, params.periodStart, params.periodEnd);
    evaluationResult = result;

    measureReport.subject = {
      reference: `Patient/${params.patientId}`
    };

    measureReport.group.push({
      population: [
        {
          code: { coding: [{ code: 'initial-population' }] },
          count: result.inInitialPopulation ? 1 : 0
        },
        {
          code: { coding: [{ code: 'denominator' }] },
          count: result.inDenominator ? 1 : 0
        },
        {
          code: { coding: [{ code: 'denominator-exclusion' }] },
          count: result.inDenominatorExclusion ? 1 : 0
        },
        {
          code: { coding: [{ code: 'numerator' }] },
          count: result.inNumerator ? 1 : 0
        }
      ]
    });
  } else {
    // Population summary calculation
    const result = await calculatePopulationMeasure(measure, params.periodStart, params.periodEnd, options.patientIds);
    patientResults = result.patientResults;

    measureReport.group.push({
      population: [
        {
          code: { coding: [{ code: 'initial-population' }] },
          count: result.initialPopulation
        },
        {
          code: { coding: [{ code: 'denominator' }] },
          count: result.denominator
        },
        {
          code: { coding: [{ code: 'denominator-exclusion' }] },
          count: result.denominatorExclusion
        },
        {
          code: { coding: [{ code: 'numerator' }] },
          count: result.numerator
        }
      ],
      measureScore: {
        value: result.score
      }
    });

    // Add stratifications if requested
    if (params.reportType === 'stratified') {
      measureReport.group[0].stratifier = calculateStratifications(result.patientResults);
    }
  }

  // Store MeasureReport
  let reportId;
  if (global.Collections?.MeasureReports) {
    const MeasureReports = await global.Collections.MeasureReports;
    if (MeasureReports && typeof MeasureReports.insertAsync === 'function') {
      reportId = await MeasureReports.insertAsync(measureReport);
    }
  } else {
    reportId = measureReport.id;
  }

  // Create audit event
  await logMeasureCalculation({
    userId: userId,
    measureId: params.measureId,
    reportId: reportId,
    reportType: params.reportType,
    period: `${params.periodStart} to ${params.periodEnd}`,
    timestamp: new Date()
  });

  const response = {
    success: true,
    reportId: reportId,
    measureReport: measureReport,
    engine: engine
  };
  if (evaluationResult) {
    response.evaluationResult = evaluationResult;
  }
  if (patientResults) {
    response.patientResults = patientResults;
  }
  return response;
}

// rpc-migration (Loop 1): the Meteor.methods block converted to
// Meteor.ServerMethods.define (global registry). Guards deleted in favor of
// requireAuth (default true); check() -> schemaObject; this.userId ->
// context.userId. phi:true where patient population/individual results flow;
// the terminology/config/metadata methods are NOT phi. Helper functions below
// (runCalculation, getMeasureDefinition, QRDA builders, ...) are untouched.
//
// Access (CareCommons security assessment 2026-12-23: NF-2 and the M-cluster).
// Every method declares `allow`:
//   - calculating, exporting and recording against patients is clinical work
//     across the whole population: 'clinician', with requirePatientAccess
//     where a patient id is taken, and an AuditEvent for each export,
//     per-patient calculation, population calculation and numerator write;
//   - importing is 'clinician' for measure / terminology content, and
//     administrator-only (and off in production by default) for anything
//     that lands in a clinical collection — see importFHIRBundle;
//   - measure metadata and a user's own saved filter sets are 'authenticated'.
Meteor.ServerMethods.define('qualityMeasures.calculate', {
  description: 'Calculate a quality measure for a patient or population and store a MeasureReport',
  phi: true,
  allow: 'clinician',
  positionalParams: ['params'],
  schemaObject: {
    type: 'object',
    properties: {
      params: {
        type: 'object',
        properties: {
          measureId: { type: 'string' },
          periodStart: { type: 'string' },
          periodEnd: { type: 'string' },
          reportType: { type: 'string', enum: ['individual', 'summary', 'stratified'] },
          patientId: { type: 'string' }
        },
        required: ['measureId', 'periodStart', 'periodEnd', 'reportType']
      }
    },
    required: ['params']
  }
}, async function(rpcParams, context){
  const params = get(rpcParams, 'params');
  log.debug('qualityMeasures.calculate', { measureId: params.measureId, reportType: params.reportType });
  await authorizeCalculation(context, params);
  const result = await runCalculation(params, context.userId);
  await auditCalculation(context, 'qualityMeasures.calculate', params, result);
  return result;
});

Meteor.ServerMethods.define('qualityMeasures.export', {
  description: 'Export measure reports as FHIR, QRDA I, CSV, or JSON for a reporting period',
  phi: true,
  // A bulk export: QRDA I carries each patient's name, sex and birth date.
  allow: 'clinician',
  positionalParams: ['params'],
  schemaObject: {
    type: 'object',
    properties: {
      params: {
        type: 'object',
        properties: {
          measureIds: { type: 'array', items: { type: 'string' } },
          format: { type: 'string', enum: ['fhir', 'qrda1', 'qrda3', 'csv', 'json'] },
          periodStart: { type: 'string' },
          periodEnd: { type: 'string' }
        },
        required: ['measureIds', 'format', 'periodStart', 'periodEnd']
      }
    },
    required: ['params']
  }
}, async function(rpcParams, context){
  const params = get(rpcParams, 'params');
  log.debug('qualityMeasures.export', { format: params.format });

  const reports = [];
    
    // Fetch MeasureReports
    const MeasureReports = get(global, 'Collections.MeasureReports');
    if (MeasureReports && typeof MeasureReports.find === 'function') {
      const measureReports = await MeasureReports.find({
        measure: { $in: params.measureIds.map(id => `Measure/${id}`) },
        'period.start': params.periodStart,
        'period.end': params.periodEnd
      }).fetchAsync();

      reports.push(...measureReports);
    }
    
    // Convert to requested format
    let exportData;
    switch(params.format) {
      case 'fhir':
        exportData = createFHIRBundle(reports);
        break;
      case 'qrda1':
        exportData = await convertToQRDA1(reports);
        break;
      case 'qrda3':
        exportData = await convertToQRDA3(reports);
        break;
      case 'csv':
        exportData = convertToCSV(reports);
        break;
      case 'json':
        exportData = JSON.stringify(reports, null, 2);
        break;
    }
    
    await methodAccess().audit(context, {
      method: 'qualityMeasures.export',
      action: 'read',
      resourceType: 'MeasureReport',
      count: reports.length,
      description: 'Measure reports exported as ' + params.format + ' for ' + params.measureIds.length + ' measure(s)'
        + (params.format === 'qrda1' ? ' (QRDA Category I: includes patient demographics)' : '')
    });

    return {
      success: true,
      format: params.format,
      data: exportData,
      recordCount: reports.length
    };
});

Meteor.ServerMethods.define('qualityMeasures.import', {
  description: 'Import quality data from a FHIR, QRDA I, or C-CDA payload',
  phi: true,
  // Measure / terminology content: clinicians and administrators. Clinical
  // resource types inside the bundle need an administrator and the dev/ops
  // flag (importFHIRBundle); every other resource type is refused.
  allow: 'clinician',
  positionalParams: ['importData'],
  schemaObject: {
    type: 'object',
    properties: {
      importData: {
        type: 'object',
        properties: {
          format: { type: 'string', enum: ['fhir', 'qrda1', 'c-cda'] },
          data: { type: 'string' }
        },
        required: ['format', 'data']
      }
    },
    required: ['importData']
  }
}, async function(rpcParams, context){
  const importData = get(rpcParams, 'importData');
  log.debug('qualityMeasures.import', { format: importData.format });
  const access = methodAccess();
  const caller = await access.requireClinician(context, 'Importing quality data');

  let importedData;
    switch(importData.format) {
      case 'fhir':
        importedData = await importFHIRBundle(importData.data, {
          // Clinical fixtures (patients, encounters, ...): administrators only,
          // and only where the dev/ops feature is on (off in production unless
          // settings.private.qualityMeasures.allowClinicalBundleImport is true).
          clinicalTypesAllowed: caller.isAdministrator === true
            && access.devOpsFeatureEnabled('qualityMeasures.allowClinicalBundleImport')
        });
        break;
      case 'qrda1':
        importedData = await importQRDA1(importData.data);
        break;
      case 'c-cda':
        importedData = await importCCDA(importData.data);
        break;
    }
    
    const refusedTypes = Object.keys(importedData.refusedTypes || {});
    await access.audit(context, {
      method: 'qualityMeasures.import',
      action: 'update',
      resourceType: 'Bundle',
      count: importedData.count,
      description: 'FHIR bundle imported into: ' + (Object.keys(importedData.importedTypes || {}).join(', ') || 'nothing')
        + (refusedTypes.length > 0 ? '; refused resource types: ' + refusedTypes.join(', ') : '')
    });

    let message = `Imported ${importedData.count} records`;
    if (refusedTypes.length > 0) {
      message += '. Not imported (resource types this importer does not accept from your account): ' + refusedTypes.join(', ');
    }
    if (importedData.errors && importedData.errors.length > 0) {
      message += '. ' + importedData.errors.length + ' record(s) were refused or failed.';
    }

    return {
      success: true,
      imported: importedData.count,
      refusedTypes: importedData.refusedTypes || {},
      skippedTypes: importedData.skippedTypes || {},
      errorCount: (importedData.errors || []).length,
      message: message
    };
});

Meteor.ServerMethods.define('qualityMeasures.getMeasures', {
  description: 'List available quality measures (stored + default CMS set)',
  // Measure metadata, not PHI. Signed-in callers only (it was public): the
  // only caller is the /quality-measures page, which requires sign-in.
  allow: 'authenticated'
}, async function(rpcParams, context){
  log.debug('qualityMeasures.getMeasures');

  const measures = [];

    const Measures = get(global, 'Collections.Measures');
    if (Measures && typeof Measures.find === 'function') {
      // Include draft measures — the seeded PACIO Connectathon measures are draft
      const allMeasures = await Measures.find({
        status: { $in: ['active', 'draft'] }
      }).fetchAsync();

      measures.push(...allMeasures);
    }

    // If no measures in database, return default CMS measures
    if (measures.length === 0) {
      return getDefaultCMSMeasures();
    }

    return measures;
});

Meteor.ServerMethods.define('qualityMeasures.getMeasureComputability', {
  description: 'Report per-measure computability (engine, resolved id, or reason not computable)',
  // Metadata only (no PHI). Signed-in callers only, as getMeasures.
  allow: 'authenticated',
  positionalParams: ['measureIds'],
  schemaObject: {
    type: 'object',
    properties: { measureIds: { type: 'array', items: { type: 'string' } } },
    required: ['measureIds']
  }
}, async function(rpcParams, context){
  const measureIds = get(rpcParams, 'measureIds');

  const { getMeasureComputability } = require('./fqm-engine');
  const results = [];
  for (const measureId of measureIds) {
    results.push(await getMeasureComputability(measureId));
  }
  return results;
});

Meteor.ServerMethods.define('qualityMeasures.recordNumerator', {
  description: 'Record a manual numerator observation for a patient and recalculate the measure',
  phi: true,
  // Writes an Observation into a patient's record: clinical authoring.
  allow: 'clinician',
  positionalParams: ['params'],
  schemaObject: {
    type: 'object',
    properties: {
      params: {
        type: 'object',
        properties: {
          measureId: { type: 'string' },
          patientId: { type: 'string' },
          value: { type: 'boolean' },
          reason: { type: 'string' },
          encounter: { type: 'string' }
        },
        required: ['measureId', 'patientId', 'value']
      }
    },
    required: ['params']
  }
}, async function(rpcParams, context){
  const params = get(rpcParams, 'params');
  log.debug('qualityMeasures.recordNumerator', { measureId: params.measureId });
  const access = methodAccess();
  const patientId = barePatientId(params.patientId);
  await access.requirePatientAccess(context, patientId);
  if (params.encounter !== undefined) {
    access.assertPlainId(params.encounter, 'encounter');
  }

  // Create observation for numerator recording
    const observation = {
      resourceType: 'Observation',
      id: Random.id(),
      meta: {
        profile: ['http://hl7.org/fhir/us/cqfmeasures/StructureDefinition/measure-observation']
      },
      status: 'final',
      code: {
        coding: [{
          system: 'http://terminology.hl7.org/CodeSystem/measure-population',
          code: 'numerator',
          display: 'Numerator'
        }]
      },
      subject: {
        reference: `Patient/${patientId}`
      },
      encounter: params.encounter ? {
        reference: `Encounter/${params.encounter}`
      } : undefined,
      effectiveDateTime: new Date().toISOString(),
      valueBoolean: params.value,
      note: params.reason ? [{
        text: params.reason
      }] : undefined,
      performer: [{
        reference: `Practitioner/${context.userId}`
      }]
    };

    // Store observation
    if (global.Collections?.Observations) {
      const Observations = await global.Collections.Observations;
      if (Observations && typeof Observations.insertAsync === 'function') {
        await Observations.insertAsync(observation);
      }
    }

    await access.audit(context, {
      method: 'qualityMeasures.recordNumerator',
      action: 'create',
      patientId: patientId,
      resourceType: 'Observation',
      resourceId: observation.id,
      description: 'Measure numerator observation recorded for measure ' + String(params.measureId).slice(0, 80)
    });

    // Trigger recalculation for affected measures
    await recalculateMeasure(params.measureId, patientId);

    return {
      success: true,
      observationId: observation.id,
      message: 'Numerator recorded successfully'
    };
});

Meteor.ServerMethods.define('qualityMeasures.saveFilterSet', {
  description: 'Save a named population filter set for measure calculation reuse (ONC 170.315(c)(4))',
  // The caller's own saved filters; stored under their user id.
  allow: 'authenticated',
  positionalParams: ['filterSet'],
  schemaObject: {
    type: 'object',
    properties: {
      filterSet: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          filters: { type: 'object' },
          createdAt: {}
        },
        required: ['name', 'filters', 'createdAt']
      }
    },
    required: ['filterSet']
  }
}, async function(rpcParams, context){
  const filterSet = get(rpcParams, 'filterSet');
  log.debug('qualityMeasures.saveFilterSet');

  // Known fields only; the client object is not stored as-is.
  methodAccess().assertNoOperators(filterSet.filters, 'filters');
  const createdAt = new Date(filterSet.createdAt);
  const savedFilter = {
    name: String(filterSet.name).slice(0, 200),
    filters: filterSet.filters,
    createdAt: isNaN(createdAt.getTime()) ? new Date() : createdAt,
    userId: context.userId,
    _id: Random.id()
  };

  await QualityMeasureFilterSets.insertAsync(savedFilter);
  log.debug('qualityMeasures.saveFilterSet saved', { filterSetId: savedFilter._id });
  return savedFilter;
});

Meteor.ServerMethods.define('qualityMeasures.getSavedFilters', {
  description: 'List the current user\'s saved measure population filter sets',
  allow: 'authenticated'
}, async function(rpcParams, context){
  log.debug('qualityMeasures.getSavedFilters');

  return await QualityMeasureFilterSets.find(
    { userId: context.userId },
    { sort: { createdAt: -1 } }
  ).fetchAsync();
});

Meteor.ServerMethods.define('qualityMeasures.calculateWithFilters', {
  description: 'Calculate a measure over a demographically filtered population (ONC 170.315(c)(4))',
  phi: true,
  allow: 'clinician',
  positionalParams: ['params'],
  schemaObject: {
    type: 'object',
    properties: {
      params: {
        type: 'object',
        properties: {
          measureId: { type: 'string' },
          periodStart: { type: 'string' },
          periodEnd: { type: 'string' },
          reportType: { type: 'string', enum: ['individual', 'summary', 'stratified'] },
          filters: { type: 'object' },
          patientId: { type: 'string' }
        },
        required: ['measureId', 'periodStart', 'periodEnd', 'reportType', 'filters']
      }
    },
    required: ['params']
  }
}, async function(rpcParams, context){
  const params = get(rpcParams, 'params');
  log.debug('qualityMeasures.calculateWithFilters', { measureId: params.measureId });
  await authorizeCalculation(context, params);

  // Build a real patient _id filter from the demographic criteria, then
  // recalculate the measure over the filtered population
  const patientIds = await selectPatientIdsForFilters(cleanPopulationFilters(params.filters));

  const result = await runCalculation({
    measureId: params.measureId,
    periodStart: params.periodStart,
    periodEnd: params.periodEnd,
    reportType: params.reportType,
    patientId: params.patientId
  }, context.userId, { patientIds: patientIds });

    // Annotate the report with the applied-filters extension
    const measureReport = result.measureReport;
    measureReport.extension = measureReport.extension || [];
    measureReport.extension.push({
      url: 'http://hl7.org/fhir/us/cqfmeasures/StructureDefinition/cqfm-appliedFilters',
      valueCodeableConcept: {
        coding: [{
          system: 'http://terminology.hl7.org/CodeSystem/measure-data-usage',
          code: 'supplemental-data',
          display: 'Population filters applied per ONC 170.315(c)(4)'
        }]
      }
    });

    await auditCalculation(context, 'qualityMeasures.calculateWithFilters', params, result);
    return result;
});

Meteor.ServerMethods.define('qualityMeasures.getQualityManagementSystem', {
  description: 'Return quality-management-system metadata for admins/clinicians (ONC 170.315(c)(4))',
  // Static metadata. The method has always admitted the literal 'clinician'
  // role as well as administrators; the practitioner roles of the 'clinician'
  // access class are added so the role gate matches the rest of this package.
  allow: { roles: ['clinician', 'healthcare practitioner', 'healthcare-practitioner', 'practitioner', 'healthcare provider', 'healthcare-provider'] }
}, async function(rpcParams, context){
  log.debug('qualityMeasures.getQualityManagementSystem');

  return {
      qmsId: 'QMS-001',
      name: 'Honeycomb Quality Management System',
      version: '2024.1',
      certificationDate: '2024-01-01',
      standards: {
        snomed: {
          version: 'US Edition March 2022',
          required: true,
          compliantUntil: '2025-12-31'
        },
        accessibility: {
          standard: 'WCAG 2.1 AA',
          implemented: true
        }
      },
      monitoredMetrics: [
        'measure-calculation-time',
        'data-quality-score',
        'user-accessibility-compliance',
        'system-uptime'
      ]
    };
});

// A calculation that names a patient is bound to the caller. (The role gate
// already limits these methods to clinicians and administrators; this also
// refuses a non-string id, and keeps the rule in one place if the gate is
// ever widened.)
async function authorizeCalculation(context, params) {
  if (get(params, 'patientId') !== undefined && get(params, 'patientId') !== null && get(params, 'patientId') !== '') {
    params.patientId = barePatientId(params.patientId);
    await methodAccess().requirePatientAccess(context, params.patientId);
  }
}

// One AuditEvent per calculation: against the patient for an individual
// report, with the population size for a summary / stratified one (whose
// result lists every patient's id, birth date and population flags).
async function auditCalculation(context, methodName, params, result) {
  const individual = params.reportType === 'individual' && params.patientId;
  const population = get(result, 'patientResults');
  await methodAccess().audit(context, {
    method: methodName,
    action: 'execute',
    patientId: individual ? params.patientId : undefined,
    resourceType: 'MeasureReport',
    resourceId: typeof get(result, 'reportId') === 'string' ? result.reportId : undefined,
    count: Array.isArray(population) ? population.length : undefined,
    description: (individual ? 'Individual' : 'Population (' + params.reportType + ')')
      + ' quality measure calculated: ' + String(params.measureId).slice(0, 80)
  });
}

// The demographic filters a client may send, reduced to plain values: ages
// as whole numbers, sex codes as short strings. Nothing else reaches the
// Patients selector built below.
function cleanPopulationFilters(filters) {
  const supplied = filters && typeof filters === 'object' ? filters : {};
  const cleaned = {};
  ['ageMin', 'ageMax'].forEach(function(key) {
    const age = parseInt(supplied[key], 10);
    if (Number.isInteger(age) && age >= 0 && age <= 150) {
      cleaned[key] = age;
    }
  });
  if (Array.isArray(supplied.sex)) {
    cleaned.sex = supplied.sex.filter(function(code) {
      return typeof code === 'string' && code.length > 0 && code.length <= 64;
    }).slice(0, 20);
  }
  if (Array.isArray(supplied.conditions)) {
    cleaned.conditions = supplied.conditions.filter(function(code) { return typeof code === 'string'; }).slice(0, 50);
  }
  return cleaned;
}

// Select patient _ids matching demographic filters (ONC 170.315(c)(4)).
// Returns an array of _ids, or null when no filters restrict the population.
// Condition-based filters are not yet supported (logged and ignored).
async function selectPatientIdsForFilters(filters) {
  const patientQuery = {};

  // Age filters (birthDate range)
  if (filters.ageMin || filters.ageMax) {
    const currentDate = new Date();
    const maxBirthDate = filters.ageMin ?
      new Date(currentDate.getFullYear() - parseInt(filters.ageMin), currentDate.getMonth(), currentDate.getDate()) :
      null;
    const minBirthDate = filters.ageMax ?
      new Date(currentDate.getFullYear() - parseInt(filters.ageMax) - 1, currentDate.getMonth(), currentDate.getDate()) :
      null;

    patientQuery.birthDate = {};
    if (minBirthDate) {
      patientQuery.birthDate.$gte = minBirthDate.toISOString().split('T')[0];
    }
    if (maxBirthDate) {
      patientQuery.birthDate.$lte = maxBirthDate.toISOString().split('T')[0];
    }
  }

  // Sex filters: match administrative gender or birth-sex extension codes
  if (filters.sex && filters.sex.length > 0) {
    patientQuery.$or = [
      { gender: { $in: filters.sex.map(function(code) { return String(code).toLowerCase(); }) } },
      { 'extension.valueCodeableConcept.coding.code': { $in: filters.sex } },
      { 'extension.valueCode': { $in: filters.sex } }
    ];
  }

  if (filters.conditions && filters.conditions.length > 0) {
    log.warn('selectPatientIdsForFilters Condition-based filters not yet supported', { conditions: filters.conditions });
  }

  if (Object.keys(patientQuery).length === 0) {
    return null; // no demographic restriction
  }

  const Patients = get(global, 'Collections.Patients');
  if (!Patients) {
    console.warn('[selectPatientIdsForFilters] Patients collection not available'); // phi-audit: ok
    return null;
  }

  const matches = await Patients.find(patientQuery, { fields: { _id: 1 } }).fetchAsync();
  console.log('[selectPatientIdsForFilters] Filters matched', matches.length, 'patients'); // phi-audit: ok
  return matches.map(function(patient) { return patient._id; });
}

// Helper function to get measure definition.
// 1. Measures collection (seeded PACIO measures + imported measure bundles)
// 2. In-code PACIO definitions (fallback if seeding hasn't run)
// 3. CMS-number resolver — 'CMS122v12' finds an imported 'CMS122FHIR' bundle
// 4. null — caller throws not-computable/not-found; counts are never fabricated.
async function getMeasureDefinition(measureId) {
  const Measures = get(global, 'Collections.Measures');
  if (Measures && typeof Measures.findOneAsync === 'function') {
    const stored = await Measures.findOneAsync({ _id: measureId });
    if (stored) {
      return stored;
    }
  }

  const pacioMeasure = getPacioMeasure(measureId);
  if (pacioMeasure) {
    return pacioMeasure;
  }

  const { resolveMeasureId } = require('./fqm-engine');
  const resolved = await resolveMeasureId(measureId);
  if (resolved && Measures) {
    console.log('[getMeasureDefinition] Resolved', measureId, 'to imported measure:', resolved);
    return await Measures.findOneAsync({ _id: resolved });
  }

  console.warn('[getMeasureDefinition] Measure not found:', measureId);
  return null;
}

// Helper function to calculate individual measure
async function calculateIndividualMeasure(measure, patientId, periodStart, periodEnd) {
  // PACIO measures dispatch to the evaluators (the exploratory PACIO->FHIR
  // measure-logic mapping the Connectathon track is testing)
  if (isPacioMeasure(measure.id)) {
    console.log('[calculateIndividualMeasure] Dispatching to PACIO evaluator:', measure.id);
    return await evaluatePacioMeasure(measure.id, patientId, periodStart, periodEnd, measure);
  }

  // Non-PACIO measures require executable measure logic (CQL/ELM bundle).
  // Routed through fqm-execution when a measure bundle has been imported.
  const { calculateWithFqm } = require('./fqm-engine');
  return await calculateWithFqm(measure, [patientId], periodStart, periodEnd, 'individual');
}

// Helper function to calculate population measure.
// patientIdFilter (optional array of _ids) restricts the population (used by
// calculateWithFilters).
async function calculatePopulationMeasure(measure, periodStart, periodEnd, patientIdFilter) {
  if (!isPacioMeasure(measure.id)) {
    // Single engine invocation for the whole population
    const { calculateWithFqm } = require('./fqm-engine');
    return await calculateWithFqm(measure, patientIdFilter || null, periodStart, periodEnd, 'summary');
  }

  // Evaluator-backed measures: per-patient loop
  let patients = [];
  const Patients = get(global, 'Collections.Patients');
  if (Patients && typeof Patients.find === 'function') {
    const query = Array.isArray(patientIdFilter) ? { _id: { $in: patientIdFilter } } : {};
    patients = await Patients.find(query).fetchAsync();
  } else {
    console.warn('[calculatePopulationMeasure] Patients collection not available'); // phi-audit: ok
  }

  const results = {
    initialPopulation: 0,
    denominator: 0,
    denominatorExclusion: 0,
    numerator: 0,
    patientResults: []
  };

  for (const patient of patients) {
    // MongoDB _id is the source of truth (loaders set _id = id)
    const individualResult = await calculateIndividualMeasure(
      measure,
      patient._id,
      periodStart,
      periodEnd
    );

    if (individualResult.inInitialPopulation) results.initialPopulation++;
    if (individualResult.inDenominator) results.denominator++;
    if (individualResult.inDenominatorExclusion) results.denominatorExclusion++;
    if (individualResult.inNumerator) results.numerator++;

    results.patientResults.push({
      patientId: patient._id,
      birthDate: get(patient, 'birthDate'),
      inInitialPopulation: individualResult.inInitialPopulation,
      inDenominator: individualResult.inDenominator,
      inDenominatorExclusion: individualResult.inDenominatorExclusion,
      inNumerator: individualResult.inNumerator
    });
  }

  // Calculate performance rate
  const eligibleDenominator = results.denominator - results.denominatorExclusion;
  results.score = eligibleDenominator > 0 ?
    results.numerator / eligibleDenominator : 0;

  return results;
}

// Real age-band stratification computed from per-patient results
function calculateStratifications(patientResults) {
  const bands = [
    { label: '18-44', min: 18, max: 44 },
    { label: '45-64', min: 45, max: 64 },
    { label: '65+', min: 65, max: 200 }
  ];
  const now = new Date();

  function ageOf(birthDate) {
    if (!birthDate) return null;
    const dob = new Date(birthDate);
    let age = now.getFullYear() - dob.getFullYear();
    const monthDelta = now.getMonth() - dob.getMonth();
    if (monthDelta < 0 || (monthDelta === 0 && now.getDate() < dob.getDate())) {
      age--;
    }
    return age;
  }

  const strata = bands.map(function(band) {
    const inBand = (patientResults || []).filter(function(pr) {
      const age = ageOf(pr.birthDate);
      return age !== null && age >= band.min && age <= band.max;
    });
    const initialPopulation = inBand.filter(function(pr) { return pr.inInitialPopulation; }).length;
    const denominator = inBand.filter(function(pr) { return pr.inDenominator; }).length;
    const exclusions = inBand.filter(function(pr) { return pr.inDenominatorExclusion; }).length;
    const numerator = inBand.filter(function(pr) { return pr.inNumerator; }).length;
    const eligible = denominator - exclusions;

    return {
      value: { text: band.label },
      population: [
        { code: { coding: [{ code: 'initial-population' }] }, count: initialPopulation },
        { code: { coding: [{ code: 'denominator' }] }, count: denominator },
        { code: { coding: [{ code: 'denominator-exclusion' }] }, count: exclusions },
        { code: { coding: [{ code: 'numerator' }] }, count: numerator }
      ],
      measureScore: { value: eligible > 0 ? numerator / eligible : 0 }
    };
  });

  return [{
    code: { text: 'By Age Group' },
    stratum: strata
  }];
}

// Helper function to create FHIR Bundle
function createFHIRBundle(reports) {
  return {
    resourceType: 'Bundle',
    type: 'collection',
    entry: reports.map(report => ({
      resource: report
    }))
  };
}

// ---------------------------------------------------------------------------
// QRDA Category I export (ONC §170.315(c)(1) / §170.205(h)(2)).
// QRDA Cat I is a patient-level CDA document (same <ClinicalDocument> envelope
// as C-CDA, with QRDA templateIds + a Measure Section, Reporting Parameters
// Section, and Patient Data Section). One document per (individual) MeasureReport.
//
// Scope: real, standards-shaped QRDA I from real patient demographics +
// population results. Full per-measure QDM data-criteria coverage (Cypress-
// validated) is the remaining external certification work.
// ---------------------------------------------------------------------------

function qrdaCol(name) {
  return get(Meteor, 'Collections.' + name) || get(global, 'Collections.' + name);
}

function qrdaTime(value) {
  if (!value) { return new Date().toISOString().replace(/[:-]/g, '').split('.')[0]; }
  return String(value).replace(/[-:TZ]/g, '').split('.')[0];
}

function xmlEscape(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function populationCount(report, code) {
  const group = (report.group || [])[0] || { population: [] };
  const pop = (group.population || []).find(function(p) {
    return get(p, 'code.coding[0].code') === code;
  });
  return pop ? (pop.count || 0) : 0;
}

// Build the Measure Section + population observations for one QRDA I doc.
function qrdaMeasureSection(report) {
  const measureId = String(report.measure || '').replace('Measure/', '');
  const pops = ['initial-population', 'denominator', 'denominator-exclusion', 'numerator'];
  const entries = pops.map(function(code) {
    return `
        <entry>
          <observation classCode="OBS" moodCode="EVN">
            <templateId root="2.16.840.1.113883.10.20.24.3.98"/>
            <code code="ASSERTION" codeSystem="2.16.840.1.113883.5.4"/>
            <value xsi:type="CD" code="${xmlEscape(code)}" codeSystem="2.16.840.1.113883.5.4"/>
            <reference typeCode="REFR">
              <externalObservation classCode="OBS" moodCode="EVN">
                <id root="${xmlEscape(measureId)}"/>
              </externalObservation>
            </reference>
          </observation>
        </entry>`;
  }).join('');
  return `
  <!-- Measure Section -->
  <component>
    <section>
      <templateId root="2.16.840.1.113883.10.20.24.2.2"/>
      <code code="55186-1" codeSystem="2.16.840.1.113883.6.1" displayName="Measure Section"/>
      <title>Measure Section</title>
      <text>Measure: ${xmlEscape(measureId)}</text>
      <entry>
        <organizer classCode="CLUSTER" moodCode="EVN">
          <templateId root="2.16.840.1.113883.10.20.24.3.98"/>
          <id root="${xmlEscape(measureId)}"/>
          <statusCode code="completed"/>
          <reference typeCode="REFR">
            <externalDocument classCode="DOC" moodCode="EVN">
              <id root="${xmlEscape(measureId)}"/>
            </externalDocument>
          </reference>
        </organizer>
      </entry>${entries}
    </section>
  </component>`;
}

async function buildQrdaCategoryIDocument(report) {
  const patientFhirId = String(get(report, 'subject.reference', '')).replace('Patient/', '');
  const Patients = qrdaCol('Patients');
  let patient = null;
  if (Patients && patientFhirId) {
    patient = (await Patients.findOneAsync({ _id: patientFhirId })) ||
      (await Patients.findOneAsync({ id: patientFhirId })) || null;
  }
  const genderMap = { male: 'M', female: 'F', other: 'UN', unknown: 'UNK' };
  const given = get(patient, 'name[0].given[0]', '');
  const family = get(patient, 'name[0].family', get(patient, 'name[0].text', ''));
  const gender = genderMap[get(patient, 'gender', '')] || 'UNK';
  const birthTime = qrdaTime(get(patient, 'birthDate', '')).substring(0, 8);
  const now = qrdaTime();
  const periodStart = qrdaTime(get(report, 'period.start', ''));
  const periodEnd = qrdaTime(get(report, 'period.end', ''));

  return `<?xml version="1.0" encoding="UTF-8"?>
<ClinicalDocument xmlns="urn:hl7-org:v3" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <!-- QRDA Category I R1 (§170.205(h)(2)) -->
  <realmCode code="US"/>
  <typeId root="2.16.840.1.113883.1.3" extension="POCD_HD000040"/>
  <templateId root="2.16.840.1.113883.10.20.24.1.1"/>
  <templateId root="2.16.840.1.113883.10.20.24.1.2" extension="2017-08-01"/>
  <id root="${Random.id()}"/>
  <code code="55182-0" codeSystem="2.16.840.1.113883.6.1" displayName="Quality measure report"/>
  <title>QRDA Category I Report</title>
  <effectiveTime value="${now}"/>
  <confidentialityCode code="N" codeSystem="2.16.840.1.113883.5.25"/>
  <languageCode code="en-US"/>

  <recordTarget>
    <patientRole>
      <id root="2.16.840.1.113883.3.1" extension="${xmlEscape(patientFhirId)}"/>
      <patient>
        <name>
          <given>${xmlEscape(given)}</given>
          <family>${xmlEscape(family)}</family>
        </name>
        <administrativeGenderCode code="${gender}" codeSystem="2.16.840.1.113883.5.1"/>
        <birthTime value="${birthTime}"/>
      </patient>
    </patientRole>
  </recordTarget>

  <author>
    <time value="${now}"/>
    <assignedAuthor>
      <id root="2.16.840.1.113883.3.1"/>
      <assignedAuthoringDevice>
        <softwareName>Care Commons EHR - Quality Measures</softwareName>
      </assignedAuthoringDevice>
    </assignedAuthor>
  </author>

  <custodian>
    <assignedCustodian>
      <representedCustodianOrganization>
        <id root="2.16.840.1.113883.3.1"/>
        <name>Honeycomb Health System</name>
      </representedCustodianOrganization>
    </assignedCustodian>
  </custodian>

  <component>
    <structuredBody>
      <!-- Reporting Parameters Section -->
      <component>
        <section>
          <templateId root="2.16.840.1.113883.10.20.17.2.1"/>
          <code code="55187-9" codeSystem="2.16.840.1.113883.6.1" displayName="Reporting Parameters"/>
          <title>Reporting Parameters</title>
          <text>Reporting period: ${xmlEscape(get(report, 'period.start', ''))} - ${xmlEscape(get(report, 'period.end', ''))}</text>
          <entry typeCode="DRIV">
            <act classCode="ACT" moodCode="EVN">
              <templateId root="2.16.840.1.113883.10.20.17.3.8"/>
              <id root="${Random.id()}"/>
              <code code="252116004" codeSystem="2.16.840.1.113883.6.96" displayName="Observation Parameters"/>
              <effectiveTime>
                <low value="${periodStart}"/>
                <high value="${periodEnd}"/>
              </effectiveTime>
            </act>
          </entry>
        </section>
      </component>
${qrdaMeasureSection(report)}
      <!-- Patient Data Section (QDM) -->
      <component>
        <section>
          <templateId root="2.16.840.1.113883.10.20.24.2.1"/>
          <code code="55188-7" codeSystem="2.16.840.1.113883.6.1" displayName="Patient Data"/>
          <title>Patient Data</title>
          <text>
            <table>
              <thead><tr><th>Population</th><th>In Population</th></tr></thead>
              <tbody>
                <tr><td>Initial Population</td><td>${populationCount(report, 'initial-population')}</td></tr>
                <tr><td>Denominator</td><td>${populationCount(report, 'denominator')}</td></tr>
                <tr><td>Denominator Exclusion</td><td>${populationCount(report, 'denominator-exclusion')}</td></tr>
                <tr><td>Numerator</td><td>${populationCount(report, 'numerator')}</td></tr>
              </tbody>
            </table>
          </text>
        </section>
      </component>
    </structuredBody>
  </component>
</ClinicalDocument>`;
}

// QRDA Category I — one patient-level document per individual MeasureReport.
async function convertToQRDA1(reports) {
  const list = Array.isArray(reports) ? reports : [];
  if (list.length === 0) {
    // Still emit a well-formed (empty) QRDA I so the export is a valid document.
    return await buildQrdaCategoryIDocument({ measure: '', period: {}, subject: {}, group: [] });
  }
  const docs = [];
  for (let i = 0; i < list.length; i++) {
    docs.push(await buildQrdaCategoryIDocument(list[i]));
  }
  // One document per patient/report; concatenate when several (batch submission).
  return docs.length === 1 ? docs[0] : docs.join('\n');
}

// QRDA Category III (aggregate, for §170.315(c)(3)) remains a follow-on.
async function convertToQRDA3(reports) {
  throw new Meteor.Error('not-implemented',
    'QRDA Category III export is not implemented (follow-on). QRDA Category I (format "qrda1") is available.');
}

// Helper function to convert to CSV
function convertToCSV(reports) {
  const headers = ['Measure', 'Period', 'Initial Population', 'Denominator', 'Numerator', 'Score'];
  const rows = reports.map(report => {
    const group = report.group[0];
    return [
      report.measure,
      `${report.period.start} - ${report.period.end}`,
      group.population.find(p => p.code.coding[0].code === 'initial-population')?.count || 0,
      group.population.find(p => p.code.coding[0].code === 'denominator')?.count || 0,
      group.population.find(p => p.code.coding[0].code === 'numerator')?.count || 0,
      group.measureScore?.value || 0
    ].join(',');
  });
  
  return [headers.join(','), ...rows].join('\n');
}

// Import a FHIR Bundle through the Import dialog on /quality-measures.
//
// The bundle names its own resource types and ids and the import upserts by
// id, so which collections it may reach is decided here, by list, and never by
// "whatever collection that resourceType pluralizes to" (which let a signed-in
// user overwrite any document in any registered collection, NF-2):
//
//   MEASURE_CONTENT_TYPES   measure and terminology definitions. No patient
//                           data. Any caller who passed the method's role gate.
//   CLINICAL_FIXTURE_TYPES  the patient-compartment resources the measure
//                           evaluators read (a connectathon bundle hydrates
//                           these). Only with options.clinicalTypesAllowed:
//                           an administrator, on a deployment where the
//                           dev/ops feature is on.
//   anything else           refused (accounts, configuration, audit, consent,
//                           OAuth clients, ... are not importable here).
//
// upsertBundleResource (measure-bundle-methods.js) applies the per-record
// rules: a valid FHIR id, no operator keys, and no overwriting a record of a
// different kind.
const MEASURE_CONTENT_TYPES = {
  Measure: 'Measures',
  Library: 'Libraries',
  ValueSet: 'ValueSets',
  CodeSystem: 'CodeSystems',
  ConceptMap: 'ConceptMaps'
};

const CLINICAL_FIXTURE_TYPES = {
  Patient: 'Patients',
  Encounter: 'Encounters',
  Composition: 'Compositions',
  DocumentReference: 'DocumentReferences',
  Observation: 'Observations',
  Condition: 'Conditions',
  Procedure: 'Procedures',
  ServiceRequest: 'ServiceRequests',
  Immunization: 'Immunizations',
  DiagnosticReport: 'DiagnosticReports'
};

const MAX_IMPORT_ENTRIES = 5000;

async function importFHIRBundle(bundleData, options) {
  const clinicalTypesAllowed = get(options, 'clinicalTypesAllowed') === true;

  let bundle;
  try {
    bundle = JSON.parse(bundleData);
  } catch (parseError) {
    throw new Meteor.Error('invalid-bundle', 'The file is not valid JSON.');
  }
  if (get(bundle, 'resourceType') !== 'Bundle' || !Array.isArray(get(bundle, 'entry'))) {
    throw new Meteor.Error('invalid-bundle', 'Expected a FHIR Bundle resource with entries.');
  }
  if (bundle.entry.length > MAX_IMPORT_ENTRIES) {
    throw new Meteor.Error('invalid-bundle', 'The bundle has more than ' + MAX_IMPORT_ENTRIES + ' entries.');
  }

  let imported = 0;
  const importedTypes = {};
  const skippedTypes = {};
  const refusedTypes = {};
  const errors = [];

  for (const entry of bundle.entry) {
    const resource = get(entry, 'resource');
    const resourceType = get(resource, 'resourceType');
    if (!resource || typeof resourceType !== 'string') {
      continue;
    }

    let collectionName = null;
    if (Object.prototype.hasOwnProperty.call(MEASURE_CONTENT_TYPES, resourceType)) {
      collectionName = MEASURE_CONTENT_TYPES[resourceType];
    } else if (clinicalTypesAllowed && Object.prototype.hasOwnProperty.call(CLINICAL_FIXTURE_TYPES, resourceType)) {
      collectionName = CLINICAL_FIXTURE_TYPES[resourceType];
    }
    if (!collectionName) {
      const label = /^[A-Za-z]{1,64}$/.test(resourceType) ? resourceType : '(invalid resourceType)';
      refusedTypes[label] = (refusedTypes[label] || 0) + 1;
      continue;
    }

    const collection = get(global, 'Collections.' + collectionName);
    if (!collection || typeof collection.updateAsync !== 'function') {
      skippedTypes[resourceType] = (skippedTypes[resourceType] || 0) + 1;
      continue;
    }

    try {
      await upsertBundleResource(collection, resource);
      imported++;
      importedTypes[resourceType] = (importedTypes[resourceType] || 0) + 1;
    } catch (error) {
      errors.push(resourceType + ': ' + error.message);
    }
  }

  if (Object.keys(refusedTypes).length > 0) {
    log.warn('importFHIRBundle refused resource types this importer does not accept', { refusedTypes: refusedTypes, clinicalTypesAllowed: clinicalTypesAllowed });
  }
  if (Object.keys(skippedTypes).length > 0) {
    log.warn('importFHIRBundle skipped resource types with no registered collection', { skippedTypes: skippedTypes });
  }
  if (errors.length > 0) {
    log.error('importFHIRBundle records refused or failed', { count: errors.length, first: errors.slice(0, 5) });
  }

  return { count: imported, importedTypes: importedTypes, skippedTypes: skippedTypes, refusedTypes: refusedTypes, errors: errors };
}

// QRDA/C-CDA import are not implemented — honest errors beat fake counts.
async function importQRDA1(xmlData) {
  throw new Meteor.Error('not-implemented',
    'QRDA Category I import is not implemented. The PACIO track is FHIR-native; use format "fhir".');
}

async function importCCDA(xmlData) {
  throw new Meteor.Error('not-implemented',
    'C-CDA import is not implemented. The PACIO track is FHIR-native; use format "fhir".');
}

// Helper function to get default CMS measures
function getDefaultCMSMeasures() {
  return [
    {
      id: 'CMS2v13',
      name: 'Preventive Care and Screening: Screening for Depression',
      version: '13.0.0',
      status: 'active'
    },
    {
      id: 'CMS122v12',
      name: 'Diabetes: Hemoglobin A1c Poor Control',
      version: '12.0.0',
      status: 'active'
    },
    {
      id: 'CMS146v11',
      name: 'Appropriate Testing for Pharyngitis',
      version: '11.0.0',
      status: 'active'
    },
    {
      id: 'CMS165v12',
      name: 'Controlling High Blood Pressure',
      version: '12.0.0',
      status: 'active'
    }
    // PACIO Connectathon measures are seeded into the Measures collection at
    // startup (server/startup.js) and surfaced via the collection query above.
  ];
}

// Helper function to recalculate measure
async function recalculateMeasure(measureId, patientId) {
  // Trigger measure recalculation
  log.debug('Recalculating measure for patient', { measureId, patientId });
  // Implementation would recalculate and update stored results
}

// Helper function to log measure calculation
async function logMeasureCalculation(data) {
  const auditEvent = {
    resourceType: 'AuditEvent',
    type: {
      system: 'http://terminology.hl7.org/CodeSystem/audit-event-type',
      code: 'rest',
      display: 'Quality Measure Calculation'
    },
    subtype: [{
      system: 'http://hl7.org/fhir/restful-interaction',
      code: 'create',
      display: 'Measure Calculation'
    }],
    action: 'C',
    recorded: data.timestamp.toISOString(),
    outcome: '0',
    agent: [{
      who: {
        reference: `Practitioner/${data.userId}`
      },
      requestor: true
    }],
    // AuditEvent.source is required (1..1) in FHIR R4/R4B — the AuditEvents
    // collection is strict-validated (ValidatedCollection) since the
    // hipaa-compliance re-architecture, so omitting it rejects the insert.
    source: {
      observer: {
        display: 'Honeycomb FHIR Server'
      },
      type: [{
        system: 'http://hl7.org/fhir/security-source-type',
        code: '4',
        display: 'Application Server'
      }]
    },
    entity: [{
      what: {
        reference: `Measure/${data.measureId}`
      },
      type: {
        system: 'http://terminology.hl7.org/CodeSystem/audit-entity-type',
        code: '2',
        display: 'System Object'
      },
      detail: [{
        type: 'period',
        valueString: data.period
      }, {
        type: 'reportType',
        valueString: data.reportType
      }]
    }]
  };
  
  if (global.Collections?.AuditEvents) {
    const AuditEvents = await global.Collections.AuditEvents;
    if (AuditEvents && typeof AuditEvents.insertAsync === 'function') {
      await AuditEvents.insertAsync(auditEvent);
    }
  }
}