// /packages/pacio-core/server/methods/fetchPatientEverything.js
//
// Fetch a patient's record from a remote FHIR server and land it in the
// local collections. Two acquisition modes:
//
//   1. $everything (the original path) — one operation, paginated via
//      Bundle.link[rel=next].
//   2. USCDI sweep fallback — when $everything is refused (Epic/Cerner do not
//      offer it to patient-facing apps), run the per-resource manifest from
//      lib/uscdiQueryManifest.js (health-skillz shape): category-scoped
//      searches, tolerant per-type 403s, reference chasing, and
//      DocumentReference/DiagnosticReport attachment download into GridFS.
//
// Auth: pass `sessionToken` (from connect.completeLaunch) and the method
// resolves the bearer token server-side from Meteor.EhrTokenVault — the raw
// access token never rides through the client. The token is EPHEMERAL and is
// deleted from the vault when the pull finishes (success or failure).
//
// Provenance: every landed resource is stamped
// meta.source = 'urn:honeycomb:smart-fetch:<fhirBase>' (the stampSource
// lineage convention) and deduped by { id, meta.source } — fresh Mongo _id on
// insert, updates by the found record's _id only (never id||_id).
//
// Import run: every fetch is recorded in the import-run registry (the Runs tab
// on /import-data). Records this fetch CREATES carry the run's meta.tag, so a
// mismatched fetch can be flushed; records it merely updates keep whatever run
// tags they already had. When the caller names the patient that was selected
// (linkToPatientId), the fetched Patient is linked to it (patients.link,
// 'seealso') and the link is recorded on the run so a flush removes it too.
//
// Access (CareCommons security assessment 2026-12-23, NF-4):
//   - sessionToken path: the session must belong to the caller, and the
//     request goes only to that session's own FHIR base (a url argument is
//     ignored), so the bearer token cannot be sent anywhere else.
//   - operator-typed endpoint (url + patientId, no session): clinicians and
//     administrators only, in every deployment (connectathons and production
//     fetch from external endpoints) unless
//     settings.private.pacio.operatorEndpointFetch is false. In production
//     every request goes through the outbound guard (public addresses only);
//     outside production local and private servers are allowed. The fetch is
//     audited with its destination.
//   - a caller who is not a clinician or administrator can only land records
//     into patient records that are theirs (see buildLandingGuard): a remote
//     server cannot be used to overwrite, or write into, someone else's chart.

import { Meteor } from 'meteor/meteor';
import { Random } from 'meteor/random';
import { get, set } from 'lodash';
import { fetch } from 'meteor/fetch';
import moment from 'moment';
import {
  buildUscdiQueryUrls,
  collectReferences
} from '../../lib/uscdiQueryManifest.js';
import { keepProvenanceTags, attachmentSourceFor } from '../../lib/patientFetchRun.mjs';
import { methodAccess, isClinicalStaff } from '../methodAccess.js';

const OPERATOR_ENDPOINT_SETTING = 'pacio.operatorEndpointFetch';

const log = (Meteor.Logger ? Meteor.Logger.for('fetchPatientEverything') : console);

const MAX_PAGES_PER_QUERY = 50;
const MAX_ATTACHMENTS = 200;
const IMPORT_TYPE = 'rest-api';
const IMPORT_ORIGIN = 'patient-fetch';

let FhirUtilities;
Meteor.startup(function(){
  FhirUtilities = Meteor.FhirUtilities;
});

// ---------------------------------------------------------------------------
// Landing — provenance-stamped upsert
// ---------------------------------------------------------------------------

function collectionFor(resourceType) {
  const collectionName = resourceType === 'Patient' ? 'Patients' : resourceType + 's';
  return get(global, ['Collections', collectionName]) || null;
}

// Upsert one resource. When sourceUri is present: dedupe by {id, meta.source}
// (same record from the same source updates in place; the same FHIR id from a
// DIFFERENT source stays a separate record). Legacy rows without meta.source
// are adopted-and-stamped rather than duplicated. Updates go by the found
// record's Mongo _id only.
//
// run (optional) is this fetch's import-run ledger: { importRunId, created,
// createdPatientIds }. A record the fetch INSERTS is stamped with the run tag
// and counted; a record it updates is not stamped (the run did not create it)
// and keeps the run tags already stored on it.
async function landResource(resource, sourceUri, run) {
  if (!resource || !resource.resourceType || !resource.id) {
    return false;
  }
  // The remote server chooses these values; they become part of selectors below.
  if (typeof resource.resourceType !== 'string' || typeof resource.id !== 'string') {
    return false;
  }
  const Collection = collectionFor(resource.resourceType);
  if (!Collection) {
    console.warn('No collection found for resource type: ' + resource.resourceType);
    return false;
  }

  const doc = Object.assign({}, resource);
  delete doc._id;
  if (sourceUri) {
    set(doc, 'meta.source', sourceUri);
  }

  try {
    let existing = null;
    if (sourceUri) {
      existing = await Collection.findOneAsync({ id: doc.id, 'meta.source': sourceUri });
      if (!existing) {
        existing = await Collection.findOneAsync({ id: doc.id, 'meta.source': { $exists: false } });
      }
    } else {
      existing = await Collection.findOneAsync({ id: doc.id });
    }

    // A caller who is not clinical staff may only write into their own records.
    const guard = get(run, 'landingGuard', null);
    if (guard) {
      const verdict = await guard.mayWrite(doc, existing);
      if (verdict !== 'write') {
        if (verdict === 'refuse') {
          run.refused = (run.refused || 0) + 1;
        }
        if (run.notWritten) {
          run.notWritten.add(doc.resourceType + '/' + doc.id);
        }
        return false;
      }
    }

    if (existing) {
      const keptTags = keepProvenanceTags(get(existing, 'meta.tag'), get(doc, 'meta.tag'));
      if (keptTags.length > 0) {
        set(doc, 'meta.tag', keptTags);
      }
      await Collection.updateAsync({ _id: existing._id }, { $set: doc });
    } else {
      const ImportRunTags = get(Meteor, 'ImportRunTags');
      if (run && run.importRunId && ImportRunTags) {
        ImportRunTags.applyImportRunTags(doc, { importRunId: run.importRunId, importType: IMPORT_TYPE });
      }
      const insertedMongoId = await Collection.insertAsync(doc);
      if (run) {
        run.created[doc.resourceType] = (run.created[doc.resourceType] || 0) + 1;
        if (doc.resourceType === 'Patient') {
          run.createdPatientIds.push(String(doc.id));
          // The Mongo _id too: the proof that this run's owner created THIS
          // record (imports/api/patients/patientOwnership.js in the host app).
          if (Array.isArray(run.createdPatientMongoIds) && insertedMongoId) {
            run.createdPatientMongoIds.push(String(insertedMongoId));
          }
        }
      }
    }
    return true;
  } catch (err) {
    console.error('Error landing ' + resource.resourceType + ' ' + resource.id + ':', err.message);
    return false;
  }
}

// ---------------------------------------------------------------------------
// Landing guard — whose records may this fetch write?
// ---------------------------------------------------------------------------

// The Mongo _ids of the Patient records created for this account (by hand, or
// by one of its own import runs). Only server-written fields are read.
async function patientMongoIdsCreatedFor(userId) {
  const ids = new Set();
  const user = await Meteor.users.findOneAsync({ _id: userId }, { fields: { createdPatientIds: 1 } });
  (get(user, 'createdPatientIds', []) || []).forEach(function(id) {
    if (typeof id === 'string' && id.length > 0) { ids.add(id); }
  });
  const ImportRuns = get(global, 'Collections.ImportRuns');
  if (ImportRuns) {
    const runs = await ImportRuns.find(
      { userId: userId, createdPatientMongoIds: { $exists: true } },
      { fields: { createdPatientMongoIds: 1 } }
    ).fetchAsync();
    runs.forEach(function(importRun) {
      (get(importRun, 'createdPatientMongoIds', []) || []).forEach(function(id) {
        if (typeof id === 'string' && id.length > 0) { ids.add(id); }
      });
    });
  }
  return ids;
}

// Returns null for clinical staff (no per-patient restriction; the fetch is
// audited), otherwise a guard whose mayWrite(doc, existing) answers:
//   'write'  — land the record
//   'skip'   — leave a shared record (Practitioner, Organization, ...) that
//              already exists untouched
//   'refuse' — the record is, or would be filed under, a patient this caller
//              cannot reach
// "Reach" is: a patient in the caller's own set, a Patient record created for
// the caller, or an id no local Patient record uses yet.
function buildLandingGuard({ access, caller, run }) {
  if (isClinicalStaff(caller)) {
    return null;
  }
  const decisions = new Map();
  let createdForCaller = null;

  async function ownsPatientRecord(patientDoc) {
    const mongoId = String(patientDoc._id);
    if (run.createdPatientMongoIds.includes(mongoId)) {
      return true;
    }
    if (access.canAccessPatient(caller, mongoId)) {
      return true;
    }
    if (createdForCaller === null) {
      createdForCaller = await patientMongoIdsCreatedFor(caller.userId);
    }
    return createdForCaller.has(mongoId);
  }

  // May the caller file records under this patient id?
  async function reachesPatientId(patientId) {
    if (typeof patientId !== 'string' || patientId.length === 0 || patientId.length > 256) {
      return false;
    }
    // A remembered answer holds until this run inserts another Patient
    // record (which can turn "no local record yet" into "this run's own").
    const remembered = decisions.get(patientId);
    if (remembered && remembered.patientsCreated === run.createdPatientMongoIds.length) {
      return remembered.reachable;
    }
    let reachable = true;
    const Patients = get(global, 'Collections.Patients');
    if (Patients) {
      // Two separate lookups: by Mongo _id, and by FHIR id (references are
      // written against either).
      const candidates = [];
      const byMongoId = await Patients.findOneAsync({ _id: patientId });
      if (byMongoId) { candidates.push(byMongoId); }
      const byFhirId = await Patients.find({ id: patientId }, { limit: 20 }).fetchAsync();
      byFhirId.forEach(function(candidate) { candidates.push(candidate); });
      for (const candidate of candidates) {
        if (!(await ownsPatientRecord(candidate))) {
          reachable = false;
          break;
        }
      }
    }
    decisions.set(patientId, { reachable: reachable, patientsCreated: run.createdPatientMongoIds.length });
    return reachable;
  }

  return {
    mayWrite: async function(doc, existing) {
      if (doc.resourceType === 'Patient') {
        if (existing && !(await ownsPatientRecord(existing))) {
          return 'refuse';
        }
        return (await reachesPatientId(doc.id)) ? 'write' : 'refuse';
      }
      const incomingPatientId = access.patientIdOfRecord(doc);
      if (!incomingPatientId) {
        // Shared record: insert if new, never overwrite one that is there.
        return existing ? 'skip' : 'write';
      }
      if (!(await reachesPatientId(incomingPatientId))) {
        return 'refuse';
      }
      if (existing) {
        const storedPatientId = access.patientIdOfRecord(existing);
        if (!storedPatientId || !(await reachesPatientId(storedPatientId))) {
          return 'refuse';
        }
      }
      return 'write';
    }
  };
}

// ---------------------------------------------------------------------------
// Paginated fetch of one search URL
// ---------------------------------------------------------------------------

async function fetchAllPages(initialUrl, { headers = {}, sourceUri = null, land = true, run = null } = {}) {
  // run.fetchImpl is the outbound-guarded fetch on the operator-endpoint path.
  const doFetch = get(run, 'fetchImpl') || fetch;
  let currentUrl = initialUrl;
  let pageNumber = 0;
  const entries = [];
  const resourceCounts = {};
  let patientResource = null;
  let firstStatus = null;

  while (currentUrl && pageNumber < MAX_PAGES_PER_QUERY) {
    pageNumber += 1;
    const response = await doFetch(currentUrl, {
      method: 'GET',
      headers: Object.assign({ 'Accept': 'application/fhir+json' }, headers)
    });
    if (firstStatus === null) {
      firstStatus = response.status;
    }
    if (!response.ok) {
      const err = new Meteor.Error('fetch-failed', 'HTTP ' + response.status + ': ' + response.statusText);
      err.httpStatus = response.status;
      throw err;
    }

    const body = await response.json();

    // A direct read (Patient/{id}) returns the resource, not a Bundle.
    if (body && body.resourceType && body.resourceType !== 'Bundle') {
      entries.push({ resource: body });
      resourceCounts[body.resourceType] = (resourceCounts[body.resourceType] || 0) + 1;
      if (body.resourceType === 'Patient') {
        patientResource = body;
      }
      if (land) {
        await landResource(body, sourceUri, run);
      }
      break;
    }

    if (!body || body.resourceType !== 'Bundle') {
      throw new Meteor.Error('invalid-response', 'Expected a FHIR Bundle resource');
    }

    for (const entry of (body.entry || [])) {
      const resource = entry && entry.resource;
      if (!resource || !resource.resourceType) {
        continue;
      }
      entries.push({ resource: resource });
      resourceCounts[resource.resourceType] = (resourceCounts[resource.resourceType] || 0) + 1;
      if (resource.resourceType === 'Patient') {
        patientResource = resource;
      }
      if (land) {
        await landResource(resource, sourceUri, run);
      }
    }

    currentUrl = null;
    const links = Array.isArray(body.link) ? body.link : [];
    const nextLink = links.find(function(link) { return link.relation === 'next'; });
    if (nextLink && typeof nextLink.url === 'string' && nextLink.url.length > 0) {
      currentUrl = nextLink.url;
    }
  }

  return {
    entries: entries,
    resourceCounts: resourceCounts,
    patientResource: patientResource,
    pagesFetched: pageNumber,
    httpStatus: firstStatus
  };
}

// ---------------------------------------------------------------------------
// USCDI sweep fallback (per-resource manifest, tolerant 403s)
// ---------------------------------------------------------------------------

async function runUscdiSweep({ fhirBase, patientId, headers, sourceUri, run }) {
  const queries = buildUscdiQueryUrls({ fhirBase: fhirBase, patientId: patientId });
  const allEntries = [];
  const resourceCounts = {};
  const deniedResourceTypes = [];
  let patientResource = null;
  let pagesFetched = 0;

  // Bounded concurrency (5 in flight) — polite to the vendor, fast enough.
  const queue = queries.slice();
  async function worker() {
    while (queue.length) {
      const query = queue.shift();
      try {
        const result = await fetchAllPages(query.url, { headers: headers, sourceUri: sourceUri, run: run });
        allEntries.push(...result.entries);
        pagesFetched += result.pagesFetched;
        for (const [type, count] of Object.entries(result.resourceCounts)) {
          resourceCounts[type] = (resourceCounts[type] || 0) + count;
        }
        if (result.patientResource) {
          patientResource = result.patientResource;
        }
      } catch (err) {
        // Per-type denial is informational, never fatal — the manifest is
        // deliberately over-broad and vendors don't grant every resource.
        const status = get(err, 'httpStatus', 0);
        if (status === 403 || status === 401 || status === 404 || status === 400) {
          log.info('sweep query not granted', { label: query.label, status: status });
          deniedResourceTypes.push({ label: query.label, resourceType: query.resourceType, status: status });
        } else {
          log.warn('sweep query failed', { label: query.label, error: err.message });
          deniedResourceTypes.push({ label: query.label, resourceType: query.resourceType, status: status || 'error' });
        }
      }
    }
  }
  await Promise.all([worker(), worker(), worker(), worker(), worker()]);

  // Reference chasing — resolve Practitioner/Organization/Medication/... so
  // meds and notes name people and places that exist locally.
  const wanted = collectReferences(allEntries.map(function(entry) { return entry.resource; }));
  const base = String(fhirBase).replace(/\/+$/, '');
  const chaseQueue = [];
  for (const [resourceType, ids] of Object.entries(wanted)) {
    for (const id of ids) {
      chaseQueue.push({ url: base + '/' + resourceType + '/' + id, resourceType: resourceType });
    }
  }
  async function chaseWorker() {
    while (chaseQueue.length) {
      const item = chaseQueue.shift();
      try {
        const result = await fetchAllPages(item.url, { headers: headers, sourceUri: sourceUri, run: run });
        allEntries.push(...result.entries);
        for (const [type, count] of Object.entries(result.resourceCounts)) {
          resourceCounts[type] = (resourceCounts[type] || 0) + count;
        }
      } catch (err) {
        // Individual reference misses are fine: the referencing record still
        // lands, it just names a Practitioner/Organization that is not local.
        log.debug('reference not resolved', { resourceType: item.resourceType, error: err.message });
      }
    }
  }
  if (chaseQueue.length) {
    log.info('reference chasing', { referenced: chaseQueue.length });
    await Promise.all([chaseWorker(), chaseWorker(), chaseWorker(), chaseWorker(), chaseWorker()]);
  }

  return {
    entries: allEntries,
    resourceCounts: resourceCounts,
    deniedResourceTypes: deniedResourceTypes,
    patientResource: patientResource,
    pagesFetched: pagesFetched
  };
}

// ---------------------------------------------------------------------------
// Attachment download → GridFS (bearer path only; token dies after the pull)
// ---------------------------------------------------------------------------

function attachmentTargets(entries) {
  const targets = [];
  for (const entry of entries) {
    const resource = entry && entry.resource;
    if (!resource) {
      continue;
    }
    if (resource.resourceType === 'DocumentReference') {
      const contents = Array.isArray(resource.content) ? resource.content : [];
      contents.forEach(function(content, index) {
        const url = get(content, 'attachment.url');
        if (url) {
          targets.push({
            resource: resource,
            url: url,
            contentType: get(content, 'attachment.contentType', 'application/octet-stream'),
            slot: 'content.' + index
          });
        }
      });
    }
    if (resource.resourceType === 'DiagnosticReport') {
      const forms = Array.isArray(resource.presentedForm) ? resource.presentedForm : [];
      forms.forEach(function(form, index) {
        if (form && form.url) {
          targets.push({
            resource: resource,
            url: form.url,
            contentType: form.contentType || 'application/octet-stream',
            slot: 'presentedForm.' + index
          });
        }
      });
    }
  }
  return targets;
}

async function downloadAttachments({ entries, fhirBase, headers, sourceUri, run, access }) {
  const GridFSManager = get(global, 'GridFSManager');
  if (!GridFSManager || !GridFSManager.isInitialized()) {
    log.warn('GridFS unavailable — skipping attachment download');
    return { downloaded: 0, skipped: 0 };
  }

  const base = String(fhirBase).replace(/\/+$/, '');
  let baseHost = '';
  try { baseHost = new URL(base).hostname.replace(/^\[|\]$/g, '').toLowerCase(); } catch (hostErr) { baseHost = ''; }
  const guardInProduction = !!(access && typeof access.isProductionDeployment === 'function' && access.isProductionDeployment());
  const targets = attachmentTargets(entries).slice(0, MAX_ATTACHMENTS);
  let downloaded = 0;
  let skipped = 0;

  for (const target of targets) {
    // No attachment work for a record this fetch was not allowed to write.
    if (run && run.notWritten && run.notWritten.has(target.resource.resourceType + '/' + target.resource.id)) {
      skipped += 1;
      continue;
    }
    try {
      const absoluteUrl = target.url.startsWith('http')
        ? target.url
        : base + '/' + target.url.replace(/^\/+/, '');

      // The SMART bearer goes only to the session's own FHIR base host. An
      // attachment URL taken verbatim from the fetched server that points
      // off-base (an internal/metadata address or a foreign host) must NOT
      // receive the live access token — strip Authorization in that case so a
      // hostile/compromised EHR cannot exfiltrate the bearer.
      let attachmentHost = '';
      try { attachmentHost = new URL(absoluteUrl).hostname.replace(/^\[|\]$/g, '').toLowerCase(); } catch (urlErr) { attachmentHost = ''; }
      const reqHeaders = Object.assign({ 'Accept': target.contentType + ', */*' }, headers);
      if (reqHeaders.Authorization && !(attachmentHost && baseHost && attachmentHost === baseHost)) {
        delete reqHeaders.Authorization;
      }

      // Route attachment GETs through the SSRF-guarded fetch in production (the
      // same guard the main sweep uses); outside production a developer may
      // point at a private/local host, so the raw fetch is kept there.
      const attachmentInit = { method: 'GET', headers: reqHeaders };
      const response = (guardInProduction && typeof access.safeFetch === 'function')
        ? await access.safeFetch(absoluteUrl, attachmentInit, 'pacio.fetchPatientEverything.attachment')
        : await fetch(absoluteUrl, attachmentInit);
      if (!response.ok) {
        skipped += 1;
        continue;
      }
      const buffer = Buffer.from(await response.arrayBuffer());
      const filename = target.resource.resourceType + '-' + target.resource.id + '-' + target.slot;

      const gridfsFileId = await new Promise(function(resolve, reject) {
        const uploadStream = GridFSManager.openUploadStream(filename, {
          contentType: target.contentType,
          sourceUri: sourceUri,
          // importRuns.flush finds stored files by metadata.importRunId
          importRunId: get(run, 'importRunId', null),
          resourceType: target.resource.resourceType,
          resourceId: target.resource.id,
          sourceUrl: absoluteUrl
        });
        uploadStream.on('error', reject);
        uploadStream.on('finish', function() { resolve(uploadStream.id.toString()); });
        uploadStream.end(buffer);
      });

      // Record the GridFS id on the landed resource (extension on the record,
      // original attachment url preserved).
      const Collection = collectionFor(target.resource.resourceType);
      if (Collection) {
        const selector = sourceUri
          ? { id: target.resource.id, 'meta.source': sourceUri }
          : { id: target.resource.id };
        const existing = await Collection.findOneAsync(selector);
        if (existing) {
          const extensions = Array.isArray(existing.extension) ? existing.extension : [];
          extensions.push({
            url: 'https://honeycomb.fhir.org/gridfs-attachment',
            valueString: JSON.stringify({ slot: target.slot, gridfsFileId: gridfsFileId, contentType: target.contentType })
          });
          await Collection.updateAsync({ _id: existing._id }, { $set: { extension: extensions } });
        }
      }
      downloaded += 1;
    } catch (err) {
      log.warn('attachment download failed', { error: err.message });
      skipped += 1;
    }
  }

  log.info('attachments complete', { downloaded: downloaded, skipped: skipped, found: targets.length });
  return { downloaded: downloaded, skipped: skipped };
}

// ---------------------------------------------------------------------------
// Import-run registry (the Runs tab on /import-data)
// ---------------------------------------------------------------------------

// Registry writes are best-effort: a registry hiccup must not lose a fetch.
async function startImportRun(run, details) {
  const ImportRuns = get(global, 'Collections.ImportRuns');
  if (!ImportRuns) {
    log.warn('ImportRuns collection unavailable; fetch will not appear in the run log');
    return;
  }
  try {
    await ImportRuns.upsertAsync({ _id: run.importRunId }, {
      $set: {
        status: 'active',
        importType: IMPORT_TYPE,
        origin: IMPORT_ORIGIN,
        filenames: [details.fhirBase],
        userId: details.userId || null,
        patientId: details.linkToPatientId || null,
        resourceCounts: {},
        gridfsFileIds: [],
        createdAt: new Date()
      }
    });
  } catch (error) {
    log.warn('could not start import run', { error: error.message });
  }
}

async function finishImportRun(run, fields) {
  const ImportRuns = get(global, 'Collections.ImportRuns');
  if (!ImportRuns) {
    return;
  }
  try {
    await ImportRuns.updateAsync(
      { _id: run.importRunId, status: { $ne: 'flushed' } },
      { $set: Object.assign({ completedAt: new Date() }, fields) }
    );
  } catch (error) {
    log.warn('could not finish import run', { error: error.message });
  }
}

// Link the fetched Patient to the patient that was selected when the fetch
// began. Goes through patients.link, which decides whether this account may
// link the two. A refusal or a miss is reported, never thrown: the records
// are already safely landed and tagged.
async function linkFetchedPatient({ linkToPatientId, fetchedPatientId, sourceUri, context }) {
  const outcome = { linked: false, reason: null, selectedPatient: null, link: null };
  if (!linkToPatientId) {
    outcome.reason = 'no-patient-selected';
    return outcome;
  }
  const Patients = get(global, 'Collections.Patients');
  if (!Patients) {
    outcome.reason = 'patients-unavailable';
    return outcome;
  }
  const selected = await Patients.findOneAsync({ _id: linkToPatientId });
  if (!selected) {
    outcome.reason = 'selected-patient-not-found';
    return outcome;
  }
  const fetched = await Patients.findOneAsync({ id: fetchedPatientId, 'meta.source': sourceUri });
  if (!fetched) {
    outcome.reason = 'fetched-patient-not-found';
    return outcome;
  }
  outcome.selectedPatient = selected;
  if (String(fetched._id) === String(selected._id)) {
    outcome.reason = 'same-record';
    return outcome;
  }
  try {
    const result = await Meteor.ServerMethods.invoke('patients.link', {
      patientIdA: String(selected._id),
      patientIdB: String(fetched._id),
      linkType: 'seealso'
    }, { userId: context.userId });
    outcome.linked = true;
    // Only a link this fetch actually wrote is the run's to undo.
    if (get(result, 'pushedA') || get(result, 'pushedB')) {
      outcome.link = { patientMongoId: String(selected._id), otherMongoId: String(fetched._id) };
    }
  } catch (error) {
    outcome.reason = get(error, 'error', 'link-failed');
    log.warn('fetched patient was not linked to the selected patient', { reason: outcome.reason });
  }
  return outcome;
}

// ---------------------------------------------------------------------------
// The method
// ---------------------------------------------------------------------------

Meteor.ServerMethods.define('pacio.fetchPatientEverything', {
  description: 'Fetch and persist a patient record from a remote FHIR server ($everything, with USCDI-sweep fallback; optional SMART sessionToken for bearer auth)',
  phi: true,
  // Signed-in callers. The sessionToken path is bound to the caller's own
  // session; the operator-typed endpoint path additionally requires a
  // clinician or administrator and the dev/ops feature gate (see the handler).
  allow: 'authenticated',
  positionalParams: ['url', 'patientId'],
  schemaObject: {
    type: 'object',
    properties: {
      url: { type: 'string' },
      patientId: { type: 'string' },
      sessionToken: { type: 'string' },
      // MongoDB _id of the patient selected when the fetch began (optional)
      linkToPatientId: { type: 'string' }
    },
    required: []
  }
}, async function(params, context) {
    let url = get(params, 'url', '');
    let patientId = get(params, 'patientId', '');
    const sessionToken = get(params, 'sessionToken', '');
    const linkToPatientId = get(params, 'linkToPatientId', '');

    // Resolve the bearer handle server-side — the client only holds the
    // opaque sessionToken; the access token never leaves this process.
    const access = methodAccess();
    const caller = await access.requireCaller(context);

    let handle = null;
    const headers = {};
    if (sessionToken) {
      const vault = get(Meteor, 'EhrTokenVault');
      handle = vault ? vault.get(sessionToken) : null;
      if (!handle) {
        throw new Meteor.Error('invalid-session', 'No live token for this session — reconnect to the EHR.');
      }
      // The session must be the caller's own. A handle with no owner is refused too.
      if (!handle.userId || handle.userId !== context.userId) {
        throw new Meteor.Error('not-authorized', 'Session token belongs to a different user.');
      }
      headers['Authorization'] = 'Bearer ' + handle.accessToken;
      patientId = handle.patient || patientId;
      // The bearer token goes only to the session's own FHIR base: a url
      // argument sent alongside a sessionToken is ignored.
      url = String(handle.fhirBaseUrl).replace(/\/+$/, '') + '/Patient/' + encodeURIComponent(patientId) + '/$everything';
    }

    if (!url || !patientId) {
      throw new Meteor.Error('bad-request', 'Provide url + patientId, or a sessionToken from connect.completeLaunch.');
    }

    // Operator-typed endpoint (no session): a dev/ops feature for clinicians
    // and administrators, through the outbound guard, audited with its destination.
    let fetchImpl = null;
    if (!handle) {
      // On in every deployment (connectathons and production fetch from
      // external endpoints) unless the operator switches it off.
      if (get(Meteor, 'settings.private.' + OPERATOR_ENDPOINT_SETTING) === false) {
        log.warn('operator-typed endpoint fetch refused: switched off in settings');
        throw new Meteor.Error('feature-disabled',
          'Fetching from an operator-typed FHIR endpoint is switched off. Remove Meteor.settings.private.' + OPERATOR_ENDPOINT_SETTING + ' (or set it to true) to enable it.');
      }
      await access.requireClinician(context, 'Fetching a patient record from an operator-typed FHIR endpoint');
      access.assertPlainId(patientId, 'patientId');
      if (typeof url !== 'string' || url.length > 2048 || !/^https?:\/\//i.test(url)) {
        throw new Meteor.Error('invalid-params', 'url must be an http(s) URL.');
      }
      if (access.isProductionDeployment()) {
        // Production: public addresses only, every hop checked.
        access.assertSafeUrl(url, 'pacio.fetchPatientEverything');
        fetchImpl = function(requestUrl, init) {
          return access.safeFetch(requestUrl, init, 'pacio.fetchPatientEverything');
        };
      } else {
        // Outside production a developer points this at a local or private
        // FHIR server (and at this app's own /baseR4), so only the cloud
        // metadata addresses are refused; fetchImpl stays the plain fetch.
        let typedHost = '';
        try {
          typedHost = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase();
        } catch (parseError) {
          throw new Meteor.Error('invalid-params', 'url must be an http(s) URL.');
        }
        if (/^169\.254\./.test(typedHost) || typedHost === 'metadata.google.internal' || typedHost === 'fd00:ec2::254' || typedHost === '100.100.100.200' || /^::ffff:/.test(typedHost)) {
          log.warn('operator-typed endpoint refused: metadata address');
          throw new Meteor.Error('unsafe-url', 'The server will not send a request to that address.');
        }
        log.debug('operator-typed endpoint outside production: private addresses allowed');
      }
      await access.audit(context, {
        method: 'pacio.fetchPatientEverything',
        action: 'execute',
        resourceType: 'Patient',
        destination: url,
        description: 'Patient record fetch from an operator-typed FHIR endpoint started'
      });
    }

    // Derive the FHIR base + lineage stamp from the fetch URL.
    const fhirBase = handle
      ? String(handle.fhirBaseUrl).replace(/\/+$/, '')
      : url.split('/Patient/')[0].replace(/\/+$/, '');
    const sourceUri = 'urn:honeycomb:smart-fetch:' + fhirBase;

    log.phi('Starting patient data fetch from', { url }, { action: 'read' });
    const startedAt = new Date();

    // This fetch's import-run ledger; filled in as records land.
    const run = {
      importRunId: Random.id(),
      created: {},
      createdPatientIds: [],
      createdPatientMongoIds: [],
      // Outbound-guarded fetch on the operator-endpoint path (null: plain fetch
      // to the session's own FHIR base).
      fetchImpl: fetchImpl,
      // Records this fetch was not allowed to write (see buildLandingGuard).
      refused: 0,
      notWritten: new Set()
    };
    run.landingGuard = buildLandingGuard({ access: access, caller: caller, run: run });
    await startImportRun(run, { fhirBase: fhirBase, userId: context.userId, linkToPatientId: linkToPatientId });

    try {
      let mode = '$everything';
      let entries = [];
      let resourceCounts = {};
      let deniedResourceTypes = [];
      let patientResource = null;
      let pagesFetched = 0;

      try {
        const everything = await fetchAllPages(url, { headers: headers, sourceUri: sourceUri, run: run });
        entries = everything.entries;
        resourceCounts = everything.resourceCounts;
        patientResource = everything.patientResource;
        pagesFetched = everything.pagesFetched;
      } catch (everythingError) {
        const status = get(everythingError, 'httpStatus', 0);
        // Vendors that don't offer $everything to patient apps answer 4xx —
        // fall back to the per-resource USCDI sweep (bearer path only; an
        // open-endpoint $everything failure stays a real error).
        if (handle && status >= 400 && status < 500) {
          log.info('$everything refused (' + status + ') — falling back to USCDI sweep');
          mode = 'uscdi-sweep';
          const sweep = await runUscdiSweep({
            fhirBase: fhirBase,
            patientId: patientId,
            headers: headers,
            sourceUri: sourceUri,
            run: run
          });
          entries = sweep.entries;
          resourceCounts = sweep.resourceCounts;
          deniedResourceTypes = sweep.deniedResourceTypes;
          patientResource = sweep.patientResource;
          pagesFetched = sweep.pagesFetched;
        } else {
          throw everythingError;
        }
      }

      // Clinical-note / report binaries — must happen inside the live session
      // (the token is discarded in finally).
      let attachments = { downloaded: 0, skipped: 0 };
      if (handle && entries.length) {
        attachments = await downloadAttachments({
          entries: entries,
          fhirBase: fhirBase,
          headers: headers,
          sourceUri: sourceUri,
          run: run,
          access: access
        });
      }

      const totalEntries = entries.length;
      console.log('=== Fetch Summary ===');
      console.log('Mode: ' + mode + ' · pages: ' + pagesFetched + ' · entries: ' + totalEntries);
      console.log('Resource counts:', resourceCounts);
      if (deniedResourceTypes.length) {
        console.log('Not granted (' + deniedResourceTypes.length + '):',
          deniedResourceTypes.map(function(d) { return d.label + ' (' + d.status + ')'; }).join(', '));
      }

      // Save the complete bundle-of-record to the Bundles collection.
      const completeBundle = {
        resourceType: 'Bundle',
        type: 'searchset',
        total: totalEntries,
        entry: entries
      };
      let bundleId = null;
      if (totalEntries > 0) {
        try {
          const BundlesCollection = await global.Collections.Bundles;
          if (BundlesCollection) {
            const bundleToSave = Object.assign({}, completeBundle, {
              id: Random.id(),
              _patientId: patientId,
              meta: {
                source: sourceUri,
                lastUpdated: new Date().toISOString(),
                tag: [{
                  system: 'https://honeycomb.fhir.org/bundle-source',
                  code: mode === '$everything' ? 'patient-everything' : 'uscdi-sweep',
                  display: 'Patient record fetch (' + mode + ') for ' + patientId
                }].concat(get(Meteor, 'ImportRunTags')
                  ? Meteor.ImportRunTags.buildImportRunTags({ importRunId: run.importRunId, importType: IMPORT_TYPE })
                  : [])
              },
              identifier: [{
                system: 'https://honeycomb.fhir.org/bundle-identifier',
                value: 'patient-fetch-' + patientId + '-' + Date.now()
              }],
              extension: [{
                url: 'https://honeycomb.fhir.org/fetch-details',
                valueCode: JSON.stringify({
                  sourceUrl: url,
                  mode: mode,
                  patientId: patientId,
                  fetchedAt: new Date().toISOString(),
                  fetchedBy: context.userId,
                  pagesFetched: pagesFetched,
                  resourceCounts: resourceCounts,
                  deniedResourceTypes: deniedResourceTypes,
                  attachments: attachments
                })
              }]
            });
            bundleId = await BundlesCollection.insertAsync(bundleToSave);
            log.debug('Saved patient fetch bundle', { bundleId });
          }
        } catch (bundleError) {
          console.error('Error saving bundle to Bundles collection:', bundleError);
        }
      }

      // Connection provenance report (bearer path).
      if (handle) {
        try {
          const ConnectedSources = get(global, 'Collections.ConnectedSources');
          if (ConnectedSources) {
            await ConnectedSources.updateAsync(
              { userId: context.userId, endpointId: handle.endpointId },
              {
                $set: {
                  lastPull: {
                    mode: mode,
                    resourceCounts: resourceCounts,
                    deniedResourceTypes: deniedResourceTypes,
                    attachments: attachments,
                    startedAt: startedAt,
                    finishedAt: new Date(),
                    ok: true
                  },
                  status: 'connected'
                }
              }
            );
          }
        } catch (provenanceError) {
          log.warn('could not update ConnectedSources', { error: provenanceError.message });
        }
      }

      // Attach the fetched record to the patient that was selected, and close
      // out the run.
      const fetchedPatientId = get(patientResource, 'id', patientId);
      const linkOutcome = await linkFetchedPatient({
        linkToPatientId: linkToPatientId,
        fetchedPatientId: fetchedPatientId,
        sourceUri: sourceUri,
        context: context
      });
      const runFields = {
        status: 'completed',
        resourceCounts: run.created,
        attachmentSource: attachmentSourceFor({
          linked: linkOutcome.linked,
          patientCreated: run.createdPatientIds.length > 0
        })
      };
      if (run.createdPatientIds.length > 0) {
        runFields.createdPatientIds = run.createdPatientIds;
      }
      if (run.createdPatientMongoIds.length > 0) {
        runFields.createdPatientMongoIds = run.createdPatientMongoIds;
      }
      if (linkOutcome.link) {
        runFields.createdLinks = [linkOutcome.link];
      }
      await finishImportRun(run, runFields);

      if (run.refused > 0) {
        log.warn('patient fetch did not write some records: they belong to patient records the caller cannot reach', { refused: run.refused });
      }
      const landedCount = Object.keys(run.created).reduce(function(sum, type) { return sum + run.created[type]; }, 0);
      await access.audit(context, {
        method: 'pacio.fetchPatientEverything',
        action: 'create',
        patientId: linkOutcome.linked ? linkToPatientId : undefined,
        resourceType: 'Bundle',
        destination: fhirBase,
        count: totalEntries,
        description: 'Patient record fetched from a remote FHIR server (' + (handle ? 'SMART session' : 'operator-typed endpoint')
          + ', mode ' + mode + '): ' + totalEntries + ' received, ' + landedCount + ' created, ' + run.refused + ' refused'
      });

      const maxDetailsToShow = 100;
      const resourceDetails = entries.slice(0, maxDetailsToShow).map(function(entry) {
        return { resourceType: entry.resource.resourceType, id: entry.resource.id };
      });

      return {
        success: true,
        mode: mode,
        resourceCount: totalEntries,
        resourcesProcessed: totalEntries,
        resourceCounts: resourceCounts,
        deniedResourceTypes: deniedResourceTypes,
        attachments: attachments,
        pagesFetched: pagesFetched,
        patientId: get(patientResource, 'id', patientId),
        patientResource: patientResource,
        timestamp: new Date(),
        resourceDetails: resourceDetails,
        bundle: completeBundle,
        bundleId: bundleId,
        importRunId: run.importRunId,
        createdCounts: run.created,
        // Records left unwritten because they belong to a patient record this
        // account cannot reach.
        refusedCount: run.refused,
        linked: linkOutcome.linked,
        linkReason: linkOutcome.reason,
        // The patient that was selected before the fetch, so the client can
        // keep it selected. Returned only when patients.link accepted the
        // pair (or it is the fetched record itself): a caller must not be
        // able to read an arbitrary Patient by naming its _id here.
        selectedPatient: (linkOutcome.linked || linkOutcome.reason === 'same-record')
          ? linkOutcome.selectedPatient
          : null
      };

    } catch (error) {
      log.error('Error in fetchPatientEverything', { error: error?.message });
      const failedFields = { status: 'failed', resourceCounts: run.created };
      if (run.createdPatientIds.length > 0) {
        failedFields.createdPatientIds = run.createdPatientIds;
      }
      if (run.createdPatientMongoIds.length > 0) {
        failedFields.createdPatientMongoIds = run.createdPatientMongoIds;
      }
      await finishImportRun(run, failedFields);
      if (handle) {
        try {
          const ConnectedSources = get(global, 'Collections.ConnectedSources');
          if (ConnectedSources) {
            await ConnectedSources.updateAsync(
              { userId: context.userId, endpointId: handle.endpointId },
              { $set: { lastPull: { startedAt: startedAt, finishedAt: new Date(), ok: false, error: error.message }, status: 'error' } }
            );
          }
        } catch (provenanceError) {
          // Provenance is best-effort: the original fetch error is what the caller needs.
          log.warn('could not update ConnectedSources after a failed pull', { error: provenanceError.message });
        }
      }
      await access.audit(context, {
        method: 'pacio.fetchPatientEverything',
        action: 'execute',
        resourceType: 'Bundle',
        destination: fhirBase,
        success: false,
        description: 'Patient record fetch from a remote FHIR server failed (' + (handle ? 'SMART session' : 'operator-typed endpoint') + ')'
      });
      throw new Meteor.Error('fetch-error', error.message || 'Failed to fetch patient data');
    } finally {
      // NEVER persist tokens — the pull consumes the session.
      if (sessionToken) {
        const vault = get(Meteor, 'EhrTokenVault');
        if (vault) {
          vault.delete(sessionToken);
          log.info('session token discarded', { remaining: vault.size() });
        }
      }
    }
});
