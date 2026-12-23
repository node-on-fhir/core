// server/SmartHealthLinksEndpoints.js
// SMART Health Cards (shc:/) & SMART Health Links (shlink:/) server surface.
//
// Security design:
//  - SMART Health Link decryption keys (32-byte AES-256-GCM) are generated per
//    link and NEVER persisted on the server — only returned inside the shlink:/
//    URI to the patient/clinician. The server stores only the encrypted JWE.
//  - When an ML-DSA key is configured (mlDsaKeyStore), cards are signed with
//    Post-Quantum ML-DSA via TokenSigner (RFC 9964); otherwise RS256 is used.
//  - POST /api/shl/:id returns the SHL manifest; GET /api/shl/:id/file/:idx
//    serves the encrypted application/jose payload with CORS enabled.

import { Meteor } from 'meteor/meteor';
import { Mongo } from 'meteor/mongo';
import { WebApp } from 'meteor/webapp';
import { Random } from 'meteor/random';
import { get } from 'lodash';

import TokenSigner from './lib/TokenSigner.js';
import { getMlDsaSigningKey } from './lib/mlDsaKeyStore.js';
import SmartHealthLinks from '/imports/lib/SmartHealthLinks.js';

const log = (Meteor.Logger ? Meteor.Logger.for('SmartHealthLinks') : console);

const SmartHealthLinksCollection = new Mongo.Collection('SmartHealthLinks');

function sanitizeForBundle(resource) {
  const clean = JSON.parse(JSON.stringify(resource));
  delete clean._id;
  delete clean._document;
  return clean;
}

async function buildPatientSummaryBundle(patientId) {
  const Patients = get(global, 'Collections.Patients');
  if (!Patients) {
    throw new Meteor.Error('collections-unavailable', 'Patients collection not available');
  }
  let patient = await Patients.findOneAsync({ _id: patientId });
  if (!patient) {
    patient = await Patients.findOneAsync({ id: patientId });
  }
  if (!patient) {
    throw new Meteor.Error('patient-not-found', 'Patient not found: ' + patientId);
  }

  const fhirId = get(patient, 'id', patient._id);
  const subjectRef = 'Patient/' + fhirId;
  const entries = [{
    fullUrl: 'resource:0',
    resource: sanitizeForBundle(patient)
  }];

  const pulls = [
    ['Conditions', { 'subject.reference': subjectRef }],
    ['AllergyIntolerances', { 'patient.reference': subjectRef }],
    ['MedicationRequests', { 'subject.reference': subjectRef }],
    ['Immunizations', { 'patient.reference': subjectRef }]
  ];

  let idx = 1;
  for (const [collName, selector] of pulls) {
    const coll = get(global, 'Collections.' + collName);
    if (!coll) continue;
    const docs = await coll.find(selector, { limit: 25 }).fetchAsync();
    for (const doc of docs) {
      entries.push({
        fullUrl: 'resource:' + (idx++),
        resource: sanitizeForBundle(doc)
      });
    }
  }

  return {
    patient: patient,
    bundle: {
      resourceType: 'Bundle',
      type: 'collection',
      entry: entries
    }
  };
}

function resolveShcSigningKey() {
  // Prefer configured ML-DSA key (Post-Quantum FIPS 204) when available
  const mlKey = getMlDsaSigningKey('provenance') || getMlDsaSigningKey('oauth');
  if (mlKey && mlKey.privateKey) {
    return {
      algorithm: mlKey.algorithm,
      key: mlKey.privateKey,
      kid: mlKey.kid
    };
  }

  // Fallback to classic RS256 from settings.private.x509.privateKey
  let rsaPem = get(Meteor, 'settings.private.x509.privateKey', '');
  if (rsaPem) {
    rsaPem = rsaPem.replace(/\\n/g, '\n').replace(/\r\n/g, '\n');
    return {
      algorithm: 'RS256',
      key: rsaPem,
      kid: 'x509-default'
    };
  }

  return null;
}

function signHealthCard(fhirBundle) {
  const issuer = Meteor.absoluteUrl().replace(/\/+$/, '');
  const vcPayload = SmartHealthLinks.buildVerifiableCredentialPayload({
    issuer: issuer,
    fhirBundle: fhirBundle
  });
  const deflated = SmartHealthLinks.deflatePayload(vcPayload);
  const signer = resolveShcSigningKey();

  if (!signer) {
    // Unsigned fallback when no server signing key is configured (e.g., dev sandbox)
    const header = Buffer.from(JSON.stringify({ alg: 'none', zip: 'DEF' }), 'utf8').toString('base64url');
    const body = deflated.toString('base64url');
    return {
      jws: header + '.' + body + '.',
      algorithm: 'none'
    };
  }

  const jws = TokenSigner.sign(deflated, signer.key, {
    algorithm: signer.algorithm,
    keyid: signer.kid,
    header: { zip: 'DEF' }
  });

  return {
    jws: jws,
    algorithm: signer.algorithm
  };
}

// ---------------------------------------------------------------------------
// Server Methods
// ---------------------------------------------------------------------------

Meteor.ServerMethods.define('smartHealth.createCard', {
  allow: 'clinician',
  description: 'Generate a SMART Health Card (JWS + shc:/ QR chunks) with Post-Quantum QR capacity assessment.',
  phi: true,
  requireAuth: true,
  positionalParams: ['options'],
  schemaObject: {
    type: 'object',
    properties: {
      options: {
        type: 'object',
        properties: {
          patientId: { type: 'string' }
        },
        required: ['patientId']
      }
    },
    required: ['options']
  }
}, async function(params, context) {
  const { patientId } = params.options;
  // Bind the card's subject to the caller (clinician ceiling: own patients, or
  // any patient under practitionerFullAccess). Closes mint-for-any-patient.
  await Meteor.MethodAccess.requirePatientAccess(context, patientId);
  context.log.info('smartHealth.createCard', { patientId: patientId });

  const { bundle } = await buildPatientSummaryBundle(patientId);
  const { jws, algorithm } = signHealthCard(bundle);
  const qrAssessment = SmartHealthLinks.assessQrCapacity(jws, algorithm);
  const shcUris = SmartHealthLinks.encodeShcToNumeric(jws);

  return {
    jws: jws,
    shcUris: shcUris,
    signingAlgorithm: algorithm,
    qrAssessment: qrAssessment
  };
});

Meteor.ServerMethods.define('smartHealth.createLink', {
  allow: 'clinician',
  description: 'Create a quantum-durable AES-256-GCM encrypted SMART Health Link (shlink:/) for a patient.',
  phi: true,
  requireAuth: true,
  positionalParams: ['options'],
  schemaObject: {
    type: 'object',
    properties: {
      options: {
        type: 'object',
        properties: {
          patientId: { type: 'string' },
          label: { type: 'string' },
          expiresInHours: { type: 'number' },
          includeSignedCard: { type: 'boolean' }
        },
        required: ['patientId']
      }
    },
    required: ['options']
  }
}, async function(params, context) {
  const { patientId, label, expiresInHours, includeSignedCard } = params.options;
  context.log.info('smartHealth.createLink', { patientId: patientId });

  // Bind to the patient whose summary bundle is about to be built and shared.
  await Meteor.MethodAccess.requirePatientAccess(context, patientId);

  const { patient, bundle } = await buildPatientSummaryBundle(patientId);
  const shlKey = SmartHealthLinks.generateShlKey();
  const ttlHours = Math.min(Math.max(Number(expiresInHours) || 24, 1), 24 * 30);
  const expSeconds = Math.floor(Date.now() / 1000) + ttlHours * 3600;

  let signingAlgorithm = 'none';
  let qrAssessment = null;
  let files = [];

  if (includeSignedCard !== false) {
    const signed = signHealthCard(bundle);
    signingAlgorithm = signed.algorithm;
    qrAssessment = SmartHealthLinks.assessQrCapacity(signed.jws, signed.algorithm);
    const shcPayload = JSON.stringify({ verifiableCredential: [signed.jws] });
    files.push({
      contentType: 'application/smart-health-card',
      jwe: SmartHealthLinks.encryptShlPayload(shcPayload, shlKey, 'application/smart-health-card')
    });
  } else {
    files.push({
      contentType: 'application/fhir+json',
      jwe: SmartHealthLinks.encryptShlPayload(JSON.stringify(bundle), shlKey, 'application/fhir+json')
    });
  }

  const shlId = Random.id(32);
  const manifestUrl = Meteor.absoluteUrl('api/shl/' + shlId);
  const patientName = get(patient, 'name[0].text',
    [get(patient, 'name[0].given[0]', ''), get(patient, 'name[0].family', '')].join(' ').trim()) || 'Patient Summary';

  await SmartHealthLinksCollection.insertAsync({
    _id: shlId,
    patientId: patientId,
    createdBy: context.userId,
    createdAt: new Date(),
    expiresAt: new Date(expSeconds * 1000),
    revoked: false,
    signingAlgorithm: signingAlgorithm,
    files: files
  });

  // Note: shlKey is NEVER stored in MongoDB — it exists only in the returned shlink:/ URI
  const shlinkUri = SmartHealthLinks.encodeShlinkUri({
    url: manifestUrl,
    key: shlKey,
    exp: expSeconds,
    label: label || (patientName + ' — Health Summary'),
    v: 1
  });

  log.info('SMART Health Link created', { shlId: shlId, signingAlgorithm: signingAlgorithm, expiresInHours: ttlHours });

  return {
    shlId: shlId,
    shlinkUri: shlinkUri,
    manifestUrl: manifestUrl,
    expiresAt: new Date(expSeconds * 1000).toISOString(),
    signingAlgorithm: signingAlgorithm,
    qrAssessment: qrAssessment
  };
});

Meteor.ServerMethods.define('smartHealth.revokeLink', {
  allow: 'clinician',
  description: 'Revoke an active SMART Health Link by ID.',
  phi: true,
  requireAuth: true,
  positionalParams: ['shlId'],
  schemaObject: {
    type: 'object',
    properties: { shlId: { type: 'string' } },
    required: ['shlId']
  }
}, async function(params, context) {
  const existing = await SmartHealthLinksCollection.findOneAsync({ _id: params.shlId });
  if (!existing) {
    throw new Meteor.Error('not-found', 'SMART Health Link not found');
  }
  // Bind to the patient this SHL was created for before revoking it. The SHL
  // record stores a bare patientId (not a FHIR subject.reference), so bind via
  // requirePatientAccess; when the record carries no patient id, fall back to a
  // clinician-only gate (FLAG).
  if (existing.patientId) {
    await Meteor.MethodAccess.requirePatientAccess(context, existing.patientId);
  }
  await SmartHealthLinksCollection.updateAsync(
    { _id: existing._id },
    { $set: { revoked: true, revokedAt: new Date(), revokedBy: context.userId } }
  );
  return { revoked: true, shlId: existing._id };
});

// ---------------------------------------------------------------------------
// HTTP SHL Manifest & Encrypted JWE File Endpoints (/api/shl/:id[/file/:idx])
// ---------------------------------------------------------------------------

WebApp.connectHandlers.use('/api/shl/', async function(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  try {
    const urlPath = (req.url || '/').split('?')[0].replace(/^\/+|\/+$/g, '');
    const segments = urlPath.split('/');
    const shlId = segments[0];

    if (!shlId) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
      return;
    }

    const record = await SmartHealthLinksCollection.findOneAsync({ _id: shlId });
    if (!record || record.revoked || (record.expiresAt && record.expiresAt < new Date())) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'SMART Health Link not found or expired' }));
      return;
    }

    // POST /api/shl/:id -> Manifest response
    if (segments.length === 1 && req.method === 'POST') {
      const files = (record.files || []).map(function(f, idx) {
        return {
          contentType: f.contentType,
          location: Meteor.absoluteUrl('api/shl/' + shlId + '/file/' + idx)
        };
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ files: files }));
      return;
    }

    // GET /api/shl/:id/file/:idx -> Encrypted JWE ciphertext (application/jose)
    if (segments.length === 3 && segments[1] === 'file' && req.method === 'GET') {
      const idx = parseInt(segments[2], 10);
      const file = (record.files || [])[idx];
      if (!file || !file.jwe) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'File not found' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/jose' });
      res.end(file.jwe);
      return;
    }

    res.writeHead(405, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Method not allowed' }));
  } catch (err) {
    log.error('SHL HTTP request failed', { error: err.message });
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Internal error' }));
    }
  }
});

console.log('[SmartHealthLinks] Endpoints registered at /api/shl/:id (AES-256-GCM + ML-DSA ready)');
