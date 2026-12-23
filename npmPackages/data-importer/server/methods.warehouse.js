// packages/data-importer/server/methods.warehouse.js
import { Meteor } from 'meteor/meteor';
import { check, Match } from 'meteor/check';
import { Random } from 'meteor/random';
import { get, set } from 'lodash';
import { fetch } from 'meteor/fetch';
import { promises as dnsPromises } from 'dns';
import { resolveBundleReferences } from '../lib/BundleReferenceResolver.js';
import importWriteRules from '../lib/importWriteRules.js';
import {
  methodAccess,
  describeImporter,
  noteImporterCreatedPatient,
  dropUnreachablePatientLinks,
  mayCreateRecord,
  mayUpdateRecord,
  mayWriteResourceType,
  assertImportRunIsCallers
} from './importAccess.js';

const log = (Meteor.Logger ? Meteor.Logger.for('data-importer') : console);

// Settings path (under Meteor.settings.private) that switches on relaying an
// import to an endpoint the caller typed. Outside production it is on unless
// set to false; in a production deployment it is off unless set to true.
const RELAY_SETTING = 'dataImporter.allowRelay';

const MongoInternals = Package['mongo'].MongoInternals;

// Import-run provenance (host service, registered by importRunTagsSetup.js).
// Null-safe: in test contexts without the host app, stamping is a no-op.
function stampImportRunTags(resource, options) {
  const ImportRunTags = Meteor.ImportRunTags;
  const importRunId = get(options, 'importRunId');
  if (!ImportRunTags || !importRunId) return resource;
  return ImportRunTags.applyImportRunTags(resource, {
    importRunId: importRunId,
    importType: get(options, 'importType')
  });
}

// Update the ImportRuns registry record with this call's results — counts
// accumulate across chunked warehouse calls sharing one run id.
async function recordImportRunResults(options, results, userId) {
  const importRunId = get(options, 'importRunId');
  const ImportRuns = get(global, 'Collections.ImportRuns');
  if (!importRunId || !ImportRuns) return;
  try {
    const inc = {};
    Object.keys(results.resourceTypes || {}).forEach(function(resourceType) {
      inc['resourceCounts.' + resourceType] = results.resourceTypes[resourceType];
    });
    const modifier = {
      $set: { completedAt: new Date(), status: 'completed' },
      // Server-minted run ids (bare callers that skipped importRuns.start)
      // still get a registry record.
      $setOnInsert: {
        importType: get(options, 'importType', 'unknown'),
        origin: 'warehouse:direct',
        // the signed-in caller, from the method context (never from options)
        userId: userId || null,
        createdAt: new Date()
      }
    };
    if (Object.keys(inc).length > 0) modifier.$inc = inc;

    // Attachment provenance (design v2 §B): record which patient the import
    // attached to and every Patient this run created (relaxed creation path),
    // so the run stays flushable. attachmentSource is $set when supplied;
    // createdPatientIds accumulate via $addToSet across chunked warehouse calls.
    const attachmentSource = get(options, 'attachmentSource');
    if (attachmentSource) {
      modifier.$set.attachmentSource = attachmentSource;
    }
    const createdPatientIds = get(results, 'createdPatientIds', []);
    if (Array.isArray(createdPatientIds) && createdPatientIds.length > 0) {
      modifier.$addToSet = { createdPatientIds: { $each: createdPatientIds } };
    }
    const createdPatientMongoIds = get(results, 'createdPatientMongoIds', []);
    if (Array.isArray(createdPatientMongoIds) && createdPatientMongoIds.length > 0) {
      modifier.$addToSet = Object.assign(modifier.$addToSet || {}, { createdPatientMongoIds: { $each: createdPatientMongoIds } });
    }

    await ImportRuns.upsertAsync({ _id: importRunId, status: { $ne: 'flushed' } }, modifier);
  } catch (error) {
    console.warn('[insertBundleIntoWarehouse] Could not record import-run results (non-fatal):', error.message);
  }
}

// A resource type is in versioned mode when the server settings say so. This is the
// same authoritative setting FhirEndpoints.js reads for the REST API, so warehouse
// imports preserve history identically to PUT/POST when versioning is enabled.
function isResourceVersioned(resourceType) {
  return get(Meteor, 'settings.private.fhir.rest.' + resourceType + '.versioning') === 'versioned';
}

// Deterministic JSON (sorted keys) for content comparison.
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  return '{' + Object.keys(value).sort().map(function(k) {
    return JSON.stringify(k) + ':' + stableStringify(value[k]);
  }).join(',') + '}';
}

// Import-run provenance tag systems — bookkeeping, not clinical content.
// Mirrors imports/lib/importRunTags.js (host lib; literals here keep this
// package self-contained for bare node --test).
const IMPORT_PROVENANCE_TAG_SYSTEMS = ['urn:honeycomb:import-run', 'urn:honeycomb:import-type'];

// Compare two resources ignoring bookkeeping fields (so an identical re-import of an
// already-stored version doesn't spawn a redundant version). Import-run tags are
// bookkeeping too: re-importing identical content under a NEW run id stays a no-op —
// the stored resource keeps its original run tag, so flushing the new run correctly
// leaves pre-existing data alone.
function isSameContent(a, b) {
  function strip(resource) {
    const clone = JSON.parse(JSON.stringify(resource || {}));
    delete clone._id;
    if (clone.meta) {
      delete clone.meta.lastUpdated;
      delete clone.meta.versionId;
      if (Array.isArray(clone.meta.tag)) {
        clone.meta.tag = clone.meta.tag.filter(function(tag) {
          return !tag || IMPORT_PROVENANCE_TAG_SYSTEMS.indexOf(tag.system) === -1;
        });
        if (clone.meta.tag.length === 0) delete clone.meta.tag;
      }
      if (Object.keys(clone.meta).length === 0) delete clone.meta;
    }
    return clone;
  }
  return stableStringify(strip(a)) === stableStringify(strip(b));
}

/**
 * Link GridFS files to an ImagingStudy by setting metadata.imagingStudyId
 * on matching dicom.files entries.
 *
 * Scans the ImagingStudy's series[].instance[].extension[] for gridfsFileId
 * values and updates the corresponding dicom.files documents.
 *
 * @param {object} imagingStudy - The ImagingStudy FHIR resource
 */
async function linkGridFSFilesToImagingStudy(imagingStudy, importer) {
  try {
    const db = MongoInternals.defaultRemoteCollectionDriver().mongo.db;
    const dicomFiles = db.collection('dicom.files');
    const { ObjectId } = Package['mongo'].MongoInternals.NpmModules.mongodb.module;

    const series = get(imagingStudy, 'series', []);
    let linkedCount = 0;

    for (const s of series) {
      const instances = get(s, 'instance', []);
      for (const inst of instances) {
        const extensions = get(inst, 'extension', []);
        for (const ext of extensions) {
          if (ext.url === 'gridfsFileId' && ext.valueString) {
            let fileId = ext.valueString;
            try {
              fileId = new ObjectId(ext.valueString);
            } catch (e) {
              // keep as string if not a valid ObjectId hex
            }

            // Same _id in its two stored forms (ObjectId or string).
            const fileSelector = { $or: [{ _id: fileId }, { _id: ext.valueString }] };
            if (!get(importer, 'privileged')) {
              // A non-clinician's import may claim an unlinked file, never
              // re-point a file that already belongs to another study.
              fileSelector['metadata.imagingStudyId'] = { $in: [null, imagingStudy._id] };
            }
            const result = await dicomFiles.updateOne(
              fileSelector,
              { $set: { 'metadata.imagingStudyId': imagingStudy._id } }
            );

            if (result.modifiedCount > 0) {
              linkedCount++;
            }
          }
        }
      }
    }

    if (linkedCount > 0) {
      console.log(`[linkGridFSFilesToImagingStudy] Linked ${linkedCount} GridFS files to ImagingStudy/${imagingStudy._id}`);
    }
  } catch (error) {
    console.error('[linkGridFSFilesToImagingStudy] Error (non-fatal):', error.message);
  }
}

function pluralizeResourceName(resourceType) {
  switch (resourceType) {
    case 'Binary': return 'Binaries';
    case 'Library': return 'Libraries';
    case 'SupplyDelivery': return 'SupplyDeliveries';
    case 'ImagingStudy': return 'ImagingStudies';
    case 'FamilyMemberHistory': return 'FamilyMemberHistories';
    case 'ResearchStudy': return 'ResearchStudies';
    default: return resourceType + 's';
  }
}

// Record a newly-created Patient's FHIR id on results.createdPatientIds (design
// v2 §B): the relaxed-creation path lets any importer mint Patients, so we track
// which ones a run created to keep the run flushable via importRuns. Deduped;
// prefers the FHIR id (what meta.tag flush + link offers reference).
function noteCreatedPatient(results, resource) {
  if (!resource || resource.resourceType !== 'Patient') return;
  if (!Array.isArray(results.createdPatientIds)) results.createdPatientIds = [];
  const patientId = resource.id || resource._id;
  if (patientId && results.createdPatientIds.indexOf(patientId) === -1) {
    results.createdPatientIds.push(patientId);
  }
  // The Mongo _id as well, kept apart: it is the proof that this run's owner
  // created THIS record (imports/api/patients/patientOwnership.js). A FHIR id
  // comes from the uploaded file and can be chosen to match another record's.
  if (!Array.isArray(results.createdPatientMongoIds)) results.createdPatientMongoIds = [];
  if (resource._id && results.createdPatientMongoIds.indexOf(String(resource._id)) === -1) {
    results.createdPatientMongoIds.push(String(resource._id));
  }
}

// Count a record the caller's import was not allowed to write, and say why
// without echoing any of its content.
function noteRefused(results, resource, reason) {
  results.refused = (results.refused || 0) + 1;
  results.errors.push(`${resource.resourceType}/${resource._id || resource.id || '(no id)'}: not imported, ${reason}`);
}

async function insertToLocalDb(bundle, results, options, importer) {
  const Collections = global.Collections;
  const honorVersioning = get(options, 'honorVersioning', true) !== false;

  for (const entry of bundle.entry) {
    const resource = get(entry, 'resource');
    if (!resource || !resource.resourceType) continue;

    // GridFS entries map to the raw dicom.files collection, not a FHIR collection
    if (resource.resourceType === 'GridFS') {
      try {
        const db = MongoInternals.defaultRemoteCollectionDriver().mongo.db;
        const dicomFiles = db.collection('dicom.files');

        // GridFS stores _id as ObjectId, but the bundle has it as a string.
        // Check both types to avoid creating a duplicate record.
        const { ObjectId } = Package['mongo'].MongoInternals.NpmModules.mongodb.module;
        let lookupId = resource._id;
        try {
          lookupId = new ObjectId(resource._id);
        } catch (e) {
          // keep as string if not a valid ObjectId hex
        }
        const existing = await dicomFiles.findOne({
          $or: [{ _id: lookupId }, { _id: resource._id }]
        });
        if (existing) {
          results.updated++;
          console.log(`[insertBundleIntoWarehouse] GridFS already in dicom.files: ${resource.filename}`);
        } else {
          const gridfsMetadata = { url: resource.url };
          if (get(options, 'importRunId')) {
            gridfsMetadata.importRunId = get(options, 'importRunId');
          }
          await dicomFiles.insertOne({
            _id: resource._id,
            filename: resource.filename,
            contentType: resource.contentType,
            length: resource.size,
            uploadDate: new Date(resource.uploadDate),
            metadata: gridfsMetadata
          });
          results.inserted++;
          console.log(`[insertBundleIntoWarehouse] Inserted GridFS to dicom.files: ${resource.filename}`);
        }
        results.resourceTypes['GridFS'] = (results.resourceTypes['GridFS'] || 0) + 1;
      } catch (error) {
        const errorMsg = `GridFS/${resource.filename}: ${error.message}`;
        results.errors.push(errorMsg);
        console.error('[insertBundleIntoWarehouse] GridFS error:', errorMsg);
      }
      continue;
    }

    // The client chooses resourceType: it must be a plain type name that maps
    // to a registered FHIR collection (never a prototype key or a non-FHIR one).
    if (typeof resource.resourceType !== 'string' || !/^[A-Z][A-Za-z]{1,63}$/.test(resource.resourceType)) {
      results.errors.push('Entry skipped: resourceType is not a FHIR resource type name');
      continue;
    }
    const collectionName = pluralizeResourceName(resource.resourceType);
    const collection = Object.prototype.hasOwnProperty.call(Collections, collectionName) ? Collections[collectionName] : null;

    if (!collection || typeof collection.insertAsync !== 'function') {
      results.errors.push(`Collection not found: ${collectionName}`);
      continue;
    }
    const typeDecision = mayWriteResourceType(importer, resource.resourceType);
    if (!typeDecision.allowed) {
      noteRefused(results, resource, typeDecision.reason);
      continue;
    }

    try {
      // Normalize legacy serialized ids — {_str: ...} from old Mongo.ObjectID
      // exports, {$oid: ...} extended JSON. Mongo requires string _ids here.
      if (resource._id && typeof resource._id !== 'string') {
        resource._id = get(resource, '_id._str', get(resource, '_id.$oid', Random.id()));
      }
      if (resource.id && typeof resource.id !== 'string') {
        resource.id = get(resource, 'id._str', get(resource, 'id.$oid', resource._id || Random.id()));
      }

      // Ensure _id is set
      if (!resource._id && resource.id) {
        resource._id = resource.id;
      }

      // The document becomes a Mongo insert or `$set`: no operator keys, no
      // dotted top-level keys (checked after the legacy-id normalization above,
      // which is the one place an operator-shaped key is expected).
      const unsafeKey = importWriteRules.findUnsafeKey(resource);
      if (unsafeKey) {
        noteRefused(results, resource, 'it contains the key "' + String(unsafeKey).slice(0, 60) + '", which cannot be stored');
        continue;
      }

      // An imported Patient.link is an access grant (the patient-set resolver
      // follows it); a non-clinician's import keeps only links to their own records.
      if (resource.resourceType === 'Patient') {
        const droppedLinks = await dropUnreachablePatientLinks(importer, resource);
        if (droppedLinks > 0) {
          results.errors.push(`Patient/${resource._id || resource.id}: ${droppedLinks} link(s) to patient records you do not have access to were not imported`);
        }
      }

      // Import-run provenance: stamp run + content-type tags (idempotent).
      // isSameContent ignores these systems, so identical re-imports under a
      // new run id remain no-ops for versioned types.
      stampImportRunTags(resource, options);

      const versioned = honorVersioning && isResourceVersioned(resource.resourceType) && resource.id;

      if (versioned) {
        // Versioned mode: keep history. Each distinct content gets its own MongoDB
        // document sharing the FHIR id, with a monotonically incremented versionId —
        // mirroring server/FhirEndpoints.js. Identical re-imports are no-ops.
        const existingVersions = await collection.find({ id: resource.id }).fetchAsync();

        if (existingVersions.length > 0) {
          const latest = existingVersions
            .slice()
            .sort(function(a, b) {
              return (parseInt(get(b, 'meta.versionId', '1'), 10) || 1) - (parseInt(get(a, 'meta.versionId', '1'), 10) || 1);
            })[0];

          if (isSameContent(latest, resource)) {
            results.updated++;
            console.log(`[insertBundleIntoWarehouse] No change for ${resource.resourceType}/${resource.id} (v${get(latest, 'meta.versionId', '1')})`);
          } else {
            // A new version supersedes the stored record: every stored version
            // must be one this caller may change.
            let versionDecision = { allowed: true };
            for (const storedVersion of existingVersions) {
              versionDecision = await mayUpdateRecord(importer, storedVersion, resource);
              if (!versionDecision.allowed) {
                break;
              }
            }
            if (!versionDecision.allowed) {
              noteRefused(results, resource, versionDecision.reason);
              continue;
            }
            const maxVersion = existingVersions.reduce(function(max, r) {
              return Math.max(max, parseInt(get(r, 'meta.versionId', '1'), 10) || 1);
            }, 0);
            resource._id = Random.id();
            set(resource, 'meta.versionId', String(maxVersion + 1));
            await collection.insertAsync(resource);
            noteCreatedPatient(results, resource);
            results.inserted++;
            console.log(`[insertBundleIntoWarehouse] Inserted version ${maxVersion + 1} of ${resource.resourceType}/${resource.id}`);
          }
        } else {
          const createDecision = await mayCreateRecord(importer, resource);
          if (!createDecision.allowed) {
            noteRefused(results, resource, createDecision.reason);
            continue;
          }
          if (!get(resource, 'meta.versionId')) set(resource, 'meta.versionId', '1');
          await collection.insertAsync(resource);
          noteCreatedPatient(results, resource);
          noteImporterCreatedPatient(importer, resource);
          results.inserted++;
          console.log(`[insertBundleIntoWarehouse] Inserted ${resource.resourceType}/${resource.id} (v1)`);
        }
      } else {
        // No-version mode: upsert in place by _id (last write wins).
        const existing = await collection.findOneAsync({ _id: resource._id });

        if (existing) {
          // The _id came from the uploaded file. Overwrite only a record this
          // caller may change; an identical copy is left alone either way.
          const updateDecision = await mayUpdateRecord(importer, existing, resource);
          if (!updateDecision.allowed) {
            if (isSameContent(existing, resource)) {
              results.updated++;
              console.log(`[insertBundleIntoWarehouse] No change for ${resource.resourceType}/${resource._id}`);
            } else {
              noteRefused(results, resource, updateDecision.reason);
              continue;
            }
          } else {
            await collection.updateAsync({ _id: resource._id }, { $set: resource });
            results.updated++;
            console.log(`[insertBundleIntoWarehouse] Updated ${resource.resourceType}/${resource._id}`);
          }
        } else {
          const createDecision = await mayCreateRecord(importer, resource);
          if (!createDecision.allowed) {
            noteRefused(results, resource, createDecision.reason);
            continue;
          }
          // Content-duplicate probe (core dedup engine, feature-detected):
          // a re-export that minted NEW ids for identical content must not
          // duplicate the record. Same-patient candidates only; degrades to a
          // plain insert when the engine is absent or errors.
          const dedupEngine = Meteor.DedupEngine;
          if (get(options, 'skipContentDuplicates', true) !== false
            && dedupEngine && typeof dedupEngine.findExistingDuplicate === 'function'
            && resource.resourceType !== 'Patient') {
            const duplicate = await dedupEngine.findExistingDuplicate(collection, resource);
            if (duplicate) {
              results.skippedDuplicates++;
              console.log(`[insertBundleIntoWarehouse] Skipped content duplicate of ${resource.resourceType}/${duplicate._id}`);
              continue;
            }
          }
          await collection.insertAsync(resource);
          noteCreatedPatient(results, resource);
          noteImporterCreatedPatient(importer, resource);
          results.inserted++;
          console.log(`[insertBundleIntoWarehouse] Inserted ${resource.resourceType}/${resource._id}`);
        }
      }

      // Track counts by resource type
      results.resourceTypes[resource.resourceType] =
        (results.resourceTypes[resource.resourceType] || 0) + 1;

      // Link GridFS files to the ImagingStudy
      if (resource.resourceType === 'ImagingStudy') {
        await linkGridFSFilesToImagingStudy(resource, importer);
      }

    } catch (error) {
      const errorMsg = `${resource.resourceType}/${resource._id}: ${error.message}`;
      results.errors.push(errorMsg);
      console.error('[insertBundleIntoWarehouse] Error:', errorMsg);
    }
  }

  console.log('[insertBundleIntoWarehouse] Complete:', results);
  return results;
}

// Where a relay is going and how it may be sent.
//   callerSupplied: the endpoint came from the call (options.relayEndpoint)
//                   rather than from the operator's settings file.
// Throws when the relay may not run. Returns { endpoint, origin, callerSupplied, guarded }.
async function resolveRelayTarget(options, context) {
  const access = methodAccess();

  // Sending records to another server is clinician / administrator work.
  await access.requireClinician(context, 'Relaying an import to another server');

  const suppliedEndpoint = get(options, 'relayEndpoint');
  const callerSupplied = typeof suppliedEndpoint === 'string' && suppliedEndpoint.length > 0;
  const endpoint = callerSupplied
    ? suppliedEndpoint
    : get(Meteor, 'settings.public.interfaces.fhirRelay.channel.endpoint');

  if (!endpoint) {
    throw new Meteor.Error('no-endpoint', 'No fhirRelay endpoint configured in settings');
  }

  // Relaying to an endpoint the caller typed is how connectathon and
  // production exchanges run, so it is on in every deployment unless the
  // operator switches it off (settings.private.dataImporter.allowRelay: false).
  // What controls it is the clinician gate above, the address checks below
  // (public addresses only in production) and the audit event.
  // The endpoint in the operator's own settings file is never switched off.
  if (callerSupplied && get(Meteor, 'settings.private.' + RELAY_SETTING) === false) {
    log.warn('relay to a caller-supplied endpoint refused: switched off in settings');
    throw new Meteor.Error('feature-disabled',
      'Relaying an import to another server is switched off. Remove Meteor.settings.private.' + RELAY_SETTING + ' (or set it to true) to enable it.');
  }

  const target = importWriteRules.checkRelayTarget(endpoint);
  if (!target.ok) {
    log.warn('relay refused', { reason: target.reason });
    throw new Meteor.Error('unsafe-url', 'The server will not relay to that address (' + target.reason + ').');
  }

  // A hostname that resolves to a metadata address is refused as well.
  let addresses = [];
  try {
    addresses = await dnsPromises.lookup(target.hostname, { all: true });
  } catch (lookupError) {
    // Not resolvable from here: nothing to check, and the request below will
    // fail with the real network error.
    log.debug('relay hostname did not resolve', { message: lookupError.message });
  }
  const metadataAddress = addresses.find(function(entry) {
    return importWriteRules.isMetadataAddress(get(entry, 'address'));
  });
  if (metadataAddress) {
    log.warn('relay refused', { reason: 'hostname resolves to a cloud metadata address' });
    throw new Meteor.Error('unsafe-url', 'The server will not relay to that address (it resolves to a cloud metadata address).');
  }

  // In a production deployment a caller-typed endpoint also goes through the
  // host's SSRF guard (public addresses only, every redirect hop checked;
  // settings.private.fhir.allowPrivateOutboundUrls is ignored in production).
  // Outside production, loopback and private targets stay reachable so a
  // developer can relay to a server on their own machine.
  const guarded = callerSupplied && access.isProductionDeployment() === true;

  return { endpoint: endpoint, origin: target.origin, callerSupplied: callerSupplied, guarded: guarded };
}

async function sendToRelay(method, url, resource, relayTarget) {
  const init = {
    method: method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(resource)
  };
  let response;
  if (relayTarget.guarded) {
    response = await methodAccess().safeFetch(url, init, 'data-importer relay');
  } else {
    // Redirects are not followed: a redirect is how a harmless-looking
    // endpoint points the request somewhere else.
    init.redirect = 'manual';
    response = await fetch(url, init);
  }
  if (!response.ok) {
    throw new Error('HTTP ' + method + ' failed [' + response.status + ']');
  }
}

async function insertViaRelay(bundle, options, results, relayTarget) {
  const relayEndpoint = relayTarget.endpoint;

  log.info('Relaying import', { destination: relayTarget.origin, callerSupplied: relayTarget.callerSupplied });

  for (const entry of bundle.entry) {
    const resource = get(entry, 'resource');
    if (!resource || !resource.resourceType) continue;

    // GridFS entries aren't a FHIR resource type — skip relay, already in dicom.files
    if (resource.resourceType === 'GridFS') {
      results.resourceTypes['GridFS'] = (results.resourceTypes['GridFS'] || 0) + 1;
      continue;
    }

    // resourceType and id become path segments of the request.
    if (typeof resource.resourceType !== 'string' || !/^[A-Z][A-Za-z]{1,63}$/.test(resource.resourceType)) {
      results.errors.push('Entry skipped: resourceType is not a FHIR resource type name');
      continue;
    }

    try {
      let url = relayEndpoint.replace(/\/$/, ''); // Remove trailing slash

      if (resource.id) {
        // PUT to update/create with specific ID
        url = `${url}/${resource.resourceType}/${encodeURIComponent(String(resource.id))}`;
        await sendToRelay('PUT', url, resource, relayTarget);
        results.updated++;
      } else {
        // POST to create new
        url = `${url}/${resource.resourceType}`;
        await sendToRelay('POST', url, resource, relayTarget);
        results.inserted++;
      }

      results.resourceTypes[resource.resourceType] =
        (results.resourceTypes[resource.resourceType] || 0) + 1;

    } catch (error) {
      const errorMsg = `${resource.resourceType}: ${error.reason || error.message}`;
      results.errors.push(errorMsg);
      console.error('[insertBundleIntoWarehouse] Relay error:', errorMsg);
    }
  }

  console.log('[insertBundleIntoWarehouse] Relay complete:', results);
  return results;
}

// ServerMethods registry (rpc migration). This method had NO auth guard
// historically; requireAuth now applies (default true) — it bulk-writes FHIR
// resources to the warehouse (or relays them to an external server) and is only
// invoked from the signed-in /import-data page. Renamed to the canonical dotted
// 'dataImporter.insertBundleIntoWarehouse' with the bare legacy name as an
// alias. positionalParams preserve the (bundleData, options) legacy order.
// phi:true — inserts patient clinical bundles. Uses the global
// Meteor.ServerMethods per the npmPackages exemplar.
//
// Access (CareCommons security assessment 2026-12-23, NF-6): any signed-in
// account may import, because people import their own records from
// /import-data. What a non-clinician's import may write is decided per record
// in server/importAccess.js; relay mode is limited to clinicians and
// administrators (resolveRelayTarget above). Every call leaves an audit event
// carrying counts, never content.
Meteor.ServerMethods.define('dataImporter.insertBundleIntoWarehouse', {
  allow: 'authenticated',
  description: 'Insert a FHIR Bundle into the local warehouse or relay it to an external FHIR server',
  aliases: ['insertBundleIntoWarehouse'],
  phi: true,
  positionalParams: ['bundleData', 'options'],
  schemaObject: {
    type: 'object',
    properties: {
      bundleData: { type: ['object', 'string'] },
      options: {
        type: 'object',
        properties: {
          mode: { type: 'string' },
          relayEndpoint: { type: 'string' },
          honorVersioning: { type: 'boolean' },
          importRunId: { type: 'string' },
          importType: { type: 'string' },
          // Attachment provenance (design v2 §B): recorded onto the ImportRuns
          // registry so a run remembers which patient it attached to.
          attachmentSource: { type: 'string' }
        }
      }
    },
    required: ['bundleData']
  }
}, async function(params, context){
    const bundleData = get(params, 'bundleData');
    // Handle undefined options
    let options = get(params, 'options') || {};

    // Parse if string
    let bundle;
    try {
      bundle = typeof bundleData === 'string' ? JSON.parse(bundleData) : bundleData;
    } catch (parseError) {
      throw new Meteor.Error('parse-error', 'Failed to parse bundle: ' + parseError.message);
    }

    // Determine mode from options or settings
    const mode = options.mode || get(Meteor, 'settings.public.dataImporter.warehouseMode', 'local');

    console.log('[insertBundleIntoWarehouse] Mode:', mode);
    console.log('[insertBundleIntoWarehouse] Bundle resourceType:', bundle.resourceType);
    console.log('[insertBundleIntoWarehouse] Bundle entries:', bundle.entry?.length || 0);

    const results = {
      mode: mode,
      inserted: 0,
      updated: 0,
      skippedDuplicates: 0,
      errors: [],
      resourceTypes: {},
      // Records this caller's import was not allowed to write (see errors).
      refused: 0,
      // Patient resources this call created (relaxed-creation provenance,
      // design v2 §B); folded into ImportRuns.createdPatientIds via $addToSet.
      createdPatientIds: []
    };

    if (!bundle || typeof bundle !== 'object' || bundle.resourceType !== 'Bundle' || !Array.isArray(bundle.entry)) {
      throw new Meteor.Error('invalid-bundle', 'Expected FHIR Bundle with entry array');
    }

    const access = methodAccess();
    const importer = await describeImporter(context);

    // Decide whether the relay may run before anything is stamped or recorded.
    const relayTarget = mode === 'relay' ? await resolveRelayTarget(options, context) : null;

    // Safety net for raw self-contained (document) bundles that reach the
    // server with entry.fullUrl intact: rewrite intra-bundle urn:uuid/fullUrl
    // references to relative ResourceType/id form. No-op for bundles
    // synthesized from flat resource arrays (no fullUrls).
    const resolvedRefs = resolveBundleReferences(bundle);
    if (resolvedRefs.resolvedCount > 0) {
      console.log('[insertBundleIntoWarehouse] Resolved ' + resolvedRefs.resolvedCount + ' intra-bundle references via the fullUrl index');
    }

    // Import-run provenance: mint a run id server-side if the caller didn't
    // supply one, so bare/legacy callers still get flushable imports. The
    // client-supplied id (one per drop gesture) takes precedence.
    if (!options.importRunId) {
      options.importRunId = Random.id();
      console.log('[insertBundleIntoWarehouse] Minted import run id:', options.importRunId);
    } else {
      // A run record says who its new Patient records were created for.
      await assertImportRunIsCallers(importer, options.importRunId);
    }
    results.importRunId = options.importRunId;

    if (mode === 'relay') {
      // Proxy to external FHIR server. Resources are stamped so provenance
      // travels, but flush cannot reach a remote server.
      for (const entry of bundle.entry) {
        stampImportRunTags(get(entry, 'resource'), options);
      }
      // Recorded before the first request leaves, so the attempt is on the
      // trail even if the relay fails part-way.
      await access.audit(context, {
        method: 'dataImporter.insertBundleIntoWarehouse',
        action: 'execute',
        resourceType: 'Bundle',
        count: bundle.entry.length,
        destination: relayTarget.endpoint,
        description: 'Relayed an import to another server (run ' + String(options.importRunId).slice(0, 64)
          + (relayTarget.callerSupplied ? ', endpoint supplied by the caller)' : ', endpoint from settings)')
      });
      const relayResults = await insertViaRelay(bundle, options, results, relayTarget);
      await recordImportRunResults(options, relayResults, context.userId);
      return relayResults;
    } else {
      // Insert directly to local MongoDB
      const localResults = await insertToLocalDb(bundle, results, options, importer);
      await recordImportRunResults(options, localResults, context.userId);
      await access.audit(context, {
        method: 'dataImporter.insertBundleIntoWarehouse',
        action: 'create',
        resourceType: 'Bundle',
        count: localResults.inserted + localResults.updated,
        success: !(localResults.refused > 0),
        description: 'Import run ' + String(options.importRunId).slice(0, 64) + ': '
          + localResults.inserted + ' inserted, ' + localResults.updated + ' updated, '
          + (localResults.refused || 0) + ' refused, ' + localResults.errors.length + ' errors'
      });
      return localResults;
    }
});

// Whether relaying to a caller-typed endpoint is available on this server, so
// a page can say why the control is disabled before anyone clicks it
// (.claude/rules/meteor/settings-gated-features.md). One boolean and the name
// of the setting; nothing else.
Meteor.ServerMethods.define('dataImporter.checkRelaySetting', {
  allow: 'authenticated',
  description: 'Report whether relaying an import to a caller-supplied endpoint is enabled on this server'
}, async function(params, context){
    const caller = await methodAccess().resolveCaller(context);
    return {
      allowRelay: get(Meteor, 'settings.private.' + RELAY_SETTING) !== false,
      permitted: Boolean(caller && (caller.isClinician || caller.isAdministrator)),
      setting: 'Meteor.settings.private.' + RELAY_SETTING
    };
});
