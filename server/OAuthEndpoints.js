import { Meteor } from 'meteor/meteor';
import ServerMethods from '/imports/lib/ServerMethods.js';
import { Random } from 'meteor/random';
import { WebApp } from "meteor/webapp";
import { fetch, Headers } from 'meteor/fetch';

import { get, set, has, uniq, cloneDeep, toLower, pick } from 'lodash';


import moment from 'moment';
import atob from 'atob';
import btoa from 'btoa';
import axios from 'axios';
import superagent from 'superagent';
import * as asn1js from 'asn1js';
import * as pkijs from 'pkijs';
import * as pvutils from 'pvutils';
import fs from 'fs';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import tokenSigner from '/server/lib/TokenSigner.js';
import forge from 'node-forge';
// Default-import + destructure (the CJS module is module.exports, not ESM named
// exports — matches imports/lib/loggerRedact.js usage).
import verifyClientAssertionModule from '/server/lib/verifyClientAssertion.js';
import clientAccessRules from '/server/lib/clientAccessRules.js';
import { resolveLoginToken } from '/server/rpc/RpcAuth.js';
import { userIsAdminOrSysadmin } from '/server/lib/requireSigningRole.js';
const { verifyClientAssertionSignature } = verifyClientAssertionModule;
import outboundUrlGuardModule from '/server/lib/outboundUrlGuard.js';
const { isSafeOutboundUrl } = outboundUrlGuardModule;
import express from 'express';

import bodyParser from 'body-parser';
import { OAuthClients } from '/imports/collections/OAuthClients';
import { Patients } from '/imports/lib/schemas/SimpleSchemas/Patients';
import { Encounters } from '/imports/lib/schemas/SimpleSchemas/Encounters';
import OAuthServer from '@node-oauth/express-oauth-server';

import { refreshTokensCollection } from '/imports/collections/refreshTokensCollection';
import { authCodesCollection } from '/imports/collections/authCodesCollection';
import { clientsCollection } from '/imports/collections/clientsCollection';

import LoggerModule from '/imports/lib/Logger.js';
const log = LoggerModule.Logger.for('OAuthEndpoints');

export const OAuthServerConfig = {
  pubSubNames: {
    authCodes: 'oauth2/authCodes',
    refreshTokens: 'oauth2/refreshTokens',
    oauthClients: 'oauth2/oauthClients'
  },
  methodNames: {
    authCodeGrant: 'oauth2/authCodeGrant'
  },
  collections: {
    refreshToken: refreshTokensCollection,
    authCode: authCodesCollection,
    clientsCollection: clientsCollection
  }
};


// configure the server-side collections. The rest of the collections
// exist in common.js and are for both client and server.
export let accessTokenCollection = new Meteor.Collection('OAuth2AccessTokens');

// setup the exported object.
OAuthServerConfig.oauthserver = new OAuthServer({
  model: {},
  grants: ['authorization_code', 'user/*.read'],
  debug: true
});

OAuthServerConfig.collections.accessToken = accessTokenCollection;
OAuthServerConfig.collections.client = clientsCollection;

// App-wide body size limit: 50 MB unless settings.private.fhir.maxRequestBodySize
// names another size (server/lib/requestBodyLimit.js).
const requestBodyLimitSetting = requestBodyLimit.resolveBodyLimit(get(Meteor, 'settings.private.fhir.maxRequestBodySize'));
// These two parsers are the first to see every request: FhirEndpoints.js
// imports OAuthServer.js, which imports this file, so this code runs before
// the parsers FhirEndpoints.js registers. Whichever parser reads the body
// first is the only one that can keep its exact bytes, and handlers that
// verify a signature over the body (the Stripe webhook) need them.
function keepRawBody(req, res, buf) {
  req.rawBody = buf.toString();
}
WebApp.handlers.use(bodyParser.json({
  limit: requestBodyLimitSetting,
  extended: false,
  verify: keepRawBody
}));
WebApp.handlers.use(bodyParser.urlencoded({
  limit: requestBodyLimitSetting,
  extended: false,
  verify: keepRawBody
}));


let fhirPath = get(Meteor, 'settings.private.fhir.fhirPath');

import { InboundRequests } from '/imports/lib/schemas/SimpleSchemas/InboundRequests';
import inboundRequestRedaction from '/server/lib/inboundRequestRedaction.js';
import tokenClientAuthentication from '/server/lib/tokenClientAuthentication.js';
import { SecurityAudit } from '/server/SecurityAudit.js';
import httpRateLimits from '/server/lib/httpRateLimits.js';

// One budget per client address for each OAuth route (security sweep
// 2026-12-22, M-4; server/lib/httpRateLimits.js). Sends 429 and returns true
// when the caller has spent its budget.
const oauthAddressLimiter = httpRateLimits.createAddressLimiter();
function oauthRateLimited(route, req, res) {
  const limit = httpRateLimits.oauthLimitFor(route, get(Meteor, 'settings.private'));
  if (oauthAddressLimiter.take('oauth:' + route, SecurityAudit.clientAddress(req), limit)) {
    return false;
  }
  log.warn('OAuth request refused: rate limit reached', { route: route });
  if (!res.headersSent) {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Retry-After', String(Math.ceil(limit.intervalMs / 1000)));
    res.status(429).json({ error: 'too_many_requests', error_description: 'Too many requests; try again later.' }).end();
  }
  return true;
}
import authorizationCodeRules from '/server/lib/authorizationCodeRules.js';
import clientAssertionClaims from '/server/lib/clientAssertionClaims.js';
import patientAuthorizationRules from '/server/lib/patientAuthorizationRules.js';
import authorizeRules from '/server/lib/authorizeRules.js';
import authorizationOwnerRules from '/server/lib/authorizationOwnerRules.js';
import introspectionAccess from '/server/lib/introspectionAccess.js';
import udapCertificateChain from '/server/lib/udapCertificateChain.js';
import crlVerification from '/server/lib/crlVerification.js';
import basicAuthSecrets from '/server/lib/basicAuthSecrets.js';
import storedSecrets from '/server/lib/storedSecrets.js';
import { resolveRpcAuth } from '/server/rpc/RpcAuth.js';
import { userIsAdminOrSysadmin } from '/server/lib/requireSigningRole.js';
import requestBodyLimit from '/server/lib/requestBodyLimit.js';


export async function saveToInboundTrafficLog(request) {
  if (get(Meteor, 'settings.private.fhir.inboundQueue') === true) {
    process.env.EXHAUSTIVE && log.debug('Inbound request', { collection: !!InboundRequests });
    if (InboundRequests) {
      // Credentials (authorization headers, secrets, tokens, codes,
      // assertions) are replaced before the record is stored.
      const redacted = inboundRequestRedaction.redactInboundRequest({
        method: get(request, 'method'),
        url: get(request, 'url'),
        body: get(request, 'body'),
        query: get(request, 'query'),
        headers: get(request, 'headers')
      });
      let resultId = await InboundRequests.insertAsync(Object.assign({ date: new Date() }, redacted));
      log.debug('Inbound request saved to InboundRequests collection', { resultId });
    }
  }
  return request;
}

// WebApp.handlers.use(
//   '/baseR4/*',
//   express.json()
// );

// WebApp.handlers.use(
//   '/oauth/getIdentity',
//   OAuthServerConfig.oauthserver.authorize()
// );

// WebApp.handlers.use(OAuthServerConfig.oauthserver.authorize());
// //app.use(bearerToken());

// WebApp.handlers.all('/oauth/token', function(data){
//   OAuthServerConfig.oauthserver.grant()
// });


let emrDirectPem = await Assets.getTextAsync('udap_testing_certs/EMRDirectTestCA.crt');
log.info('EMRDirect CA loaded', { sha256: crypto.createHash('sha256').update(emrDirectPem).digest('hex'), bytes: emrDirectPem.length });

// Display only (logged at start-up). Client chains are validated against a
// trust store built per request from the configured anchors
// (udapTrustAnchors below); nothing received in a request is ever added to a
// trust store.
let caStore = forge.pki.createCaStore([emrDirectPem]);

// UDAP trust anchors: settings.private.x509.trustAnchors (a list of PEM
// certificates). When that list is empty, the bundled EMR Direct TEST CA is
// used outside production; in production an empty list means every UDAP
// client certificate is refused (server/lib/udapCertificateChain.js).
function udapTrustAnchors() {
  return udapCertificateChain.resolveTrustAnchors({
    configuredPems: get(Meteor, 'settings.private.x509.trustAnchors'),
    bundledTestCaPem: emrDirectPem,
    isProduction: process.env.NODE_ENV === 'production'
  });
}
{
  const startupAnchors = udapTrustAnchors();
  if (startupAnchors.source === 'none') {
    log.warn('No UDAP trust anchors are configured (settings.private.x509.trustAnchors); UDAP client certificates will be refused');
  } else {
    log.info('UDAP trust anchors', { source: startupAnchors.source, count: startupAnchors.anchors.length });
  }
}

// Client metadata a caller may supply through plain (non-UDAP) dynamic client
// registration: the RFC 7591 section 2 fields plus this app's launch/PKCE
// settings (same editable set as imports/api/oauthClients/methods.js).
// Everything else on an OAuthClients record is server-managed.
const DYNAMIC_REGISTRATION_METADATA_FIELDS = [
  'client_name', 'client_uri', 'logo_uri', 'tos_uri', 'policy_uri', 'contacts',
  'redirect_uris', 'grant_types', 'response_types', 'scope',
  'token_endpoint_auth_method', 'jwks', 'jwks_uri',
  'software_id', 'software_version',
  'pkce_enabled', 'pkce_method', 'auth_request_method', 'launch_uri'
];



// True when the request carries a Meteor login token (Authorization: Bearer)
// that belongs to an admin or sysadmin. Checked against the login-token store
// directly: FhirAuth.parseUserAuthorization answers "noauth" for anyone when
// OAuth is switched off, which must never verify a client.
async function requestIsFromAdministrator(req) {
  const authHeader = get(req, 'headers.authorization', '');
  if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
    return false;
  }
  const resolved = await resolveLoginToken(authHeader.substring(7).trim());
  if (!resolved) {
    return false;
  }
  return await userIsAdminOrSysadmin(resolved.userId);
}

WebApp.handlers.get("/oauth/registration", async (req, res) => {

  log.info("GET /oauth/registration");

  saveToInboundTrafficLog(req);

  res.setHeader('Content-type', 'application/json');
  res.setHeader("Access-Control-Allow-Origin", "*");

  let returnPayload = {
    "message": "This is not the /registration route you are looking for.  You have specified a GET operation.  To register a client, please send a POST operation to /oauth/registration.",
    "sample_payload": {
      "client_id": "12345",
      "client_name": "ACME App",
      "scope": "profile fhirUser */Patient",
      "redirect_uris": ["https://acme.org/redirect"]
    }
  }

  res.json(returnPayload);
});


WebApp.handlers.post("/oauth/registration", async (req, res) => {

  log.info('POST /oauth/registration');
  if (oauthRateLimited('registration', req, res)) { return; }

  saveToInboundTrafficLog(req);

  res.setHeader('Content-type', 'application/json');
  res.setHeader("Access-Control-Allow-Origin", "*");

  log.debug('req.body', { body: req.body });

  let responsePayload = { data: {} };

  const softwareStatement = get(req, 'body.software_statement');
  const certificate = get(req, 'body.certifications[0][0]');
  const decoded = jwt.decode(softwareStatement, { complete: true });


  log.debug('');
  log.debug('========================================================================');
  log.debug('Recursive Function');

  // Revocation-list addresses named by the certificates in the chain. They are
  // processed after the chain has been gathered, when the certificates that
  // may have signed them are known.
  const pendingRevocationListUrls = [];

  async function fetchCertificate(certificateUrl, certificateArray = [], certificateSerialNumbers = []) {
    log.debug('fetchCertificate.certificateUrl', { certificateUrl });

    // CR-10 (security audit 2026-07-01): certificateUrl originates from a
    // caller-supplied certificate's AIA extension. Block internal / cloud-
    // metadata / private targets before fetching (SSRF). Guarding at the entry
    // point covers every call site (top-level + recursive).
    const urlCheck = isSafeOutboundUrl(certificateUrl, { allowlist: get(Meteor, 'settings.private.fhir.udapFetchAllowlist', []) });
    if (!urlCheck.safe) {
      log.warn('fetchCertificate blocked - unsafe URL', { reason: urlCheck.reason });
      return certificateArray;
    }

    try {
      // Fetch the certificate from the URL using meteor/http

      // Redirect hops and the resolved address are checked as well.
      await outboundUrlGuardModule.safeFetch(certificateUrl, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/x-x509-ca-cert'
        }
      }, fetch, outboundUrlGuardModule.outboundGuardOptions(get(Meteor, 'settings.private'), process.env, 'udapFetchAllowlist'))
      .then(response => {
        if (!response.ok) {
          throw new Error(`Failed to fetch ${certificateUrl}: ${response.statusText}`);
        }
        return response.arrayBuffer(); // Fetch the response as an ArrayBuffer
      })
      .then(async function(buffer){
        log.debug('buffer received', { byteLength: buffer && buffer.byteLength });
        // console.log('buffer.data:', buffer.data);
        // console.log('buffer.content:', buffer.content);

        // console.log('buffer.data.typeof:', typeof buffer.data);
        // console.log('buffer.content.typeof:', typeof buffer.content);

        // Convert the buffer data into a buffer
        const bodyBuffer = Buffer.from(buffer);
        // console.log('bodyBuffer', bodyBuffer);

        let shortcutAsn1, intermediateCert;

        try {
          // Decode the ASN.1 structure from the DER binary data
          shortcutAsn1 = forge.asn1.fromDer(bodyBuffer.toString('binary'));
          // console.log('shortcutAsn1', shortcutAsn1);
        } catch (error) {
          log.debug('shortcutCert.error', { error: error && error.message });
        }

        try {
          // Parse the certificate from the ASN.1 structure
          intermediateCert = forge.pki.certificateFromAsn1(shortcutAsn1);
          log.debug('---------------------------------------------------');
          log.debug('Intermediate Cert', { serialNumber: get(intermediateCert, 'serialNumber'), subject: get(intermediateCert, 'subject.attributes', []).map(a => a.name + '=' + a.value).join(', ') });

          certificateSerialNumbers.push(get(intermediateCert, 'serialNumber'));

          log.debug('Intermediate Cert - Subject Attributes');
          try {
            intermediateCert.subject.attributes.forEach((attr) => {
              log.debug('Subject Attribute', { name: attr.name, value: attr.value });

              if(attr.name === 'commonName'){
                if((attr.value === "") || (typeof attr.value === "undefined")){
                  if (!res.headersSent){
                    res.status(400).json({ "error": "invalid_software_statement", "description": "mismatched iss claim", "udap_testscript_step": "IIA4a1" }).end();
                  }
                }
              }
            });
          } catch (error) {
            log.debug('Subject attributes error', { error: error && error.message });
          }

          log.debug('Intermediate Cert - Issuer Attributes');
          try {
            intermediateCert.issuer.attributes.forEach((attr) => {
              log.debug('Issuer Attribute', { name: attr.name, value: attr.value });
            });
          } catch (error) {
            log.debug('Issuer attributes error', { error: error && error.message });
          }
          log.debug('---------------------------------------------------');


          if (intermediateCert) {
            // Add the certificate to the array and CA store
            // Collected as an untrusted link in the chain; never added to a
            // trust store.
            certificateArray.push(intermediateCert);
          }
        } catch (error) {
          log.debug('intermediateCert.error', { error: error && error.message });
        }

        if (intermediateCert && Array.isArray(intermediateCert.extensions)) {
          for (const extension of intermediateCert.extensions) {
            let recursiveCerts = [];
            if (get(extension, 'name') === "authorityInfoAccess") {
              const httpIndex = extension.value.toString().indexOf('http');
              const recursiveLookupUrl = extension.value.toString().substring(httpIndex);

              // Recursively fetch additional certificates. The caller-supplied
              // URL is SSRF-guarded at the fetchCertificate entry point (CR-10).
              await fetchCertificate(recursiveLookupUrl, certificateArray, certificateSerialNumbers);
              if (Array.isArray(recursiveCerts)) {
                recursiveCerts.forEach(cert => certificateArray.push(cert));
              } else {
                certificateArray.push(recursiveCerts);
              }
            }

            let revokedSerialNumbers = [];
            if (get(extension, 'name') === "cRLDistributionPoints") {
              const httpRevocationIndex = extension.value.toString().indexOf('http');
              const intermediateCertRevokationUrl = extension.value.toString().substring(httpRevocationIndex);

              // The list is fetched and checked once the whole chain is
              // known, so its signature can be verified against its issuer
              // (see pendingRevocationListUrls in the registration handler).
              pendingRevocationListUrls.push(intermediateCertRevokationUrl);
            }
          }
        }

      }).catch((error) => {
        log.error('Error fetching certificate', { error: error && error.message });
      });

      // Return the unique list of certificates
      return uniq(certificateArray);
    } catch (error) {
      log.error('fetchCertificate.error', { error: error && error.message });
      return certificateArray;  // Return the array even if there's an error
    }
  }


  log.debug('========================================================================');
  log.debug('Decoding the payload and checking headers...');
  log.debug('Decoded JWT header', { alg: get(decoded, 'header.alg'), kid: get(decoded, 'header.kid'), x5cLength: Array.isArray(get(decoded, 'header.x5c')) ? decoded.header.x5c.length : 0 });

  if (decoded) {
    set(decoded.payload, 'certificate', certificate);

    if (!get(decoded, 'header')) {
      if (!res.headersSent){
        res.status(400).json({ "error": "invalid_software_statement", "description": "", "udap_testscript_step": "IIA3a2" }).end();
      }
    } else if (!get(decoded, 'header.x5c')) {
      if (!res.headersSent){
        res.status(400).json({ "error": "invalid_software_statement", "description": "header.x5c not present...", "udap_testscript_step": "IIA3a2" }).end();
      }
    } else if (!Array.isArray(get(decoded, 'header.x5c'))) {
      if (!res.headersSent){
        res.status(400).json({ "error": "invalid_software_statement", "description": "header.x5c is not an array...", "udap_testscript_step": "IIA3a2" }).end();
      }
    } else if (Array.isArray(get(decoded, 'header.x5c')) && (decoded.header.x5c.length === 0)) {
      if (!res.headersSent){
        res.status(400).json({ "error": "invalid_software_statement", "description": "header.x5c is an empty array...", "udap_testscript_step": "IIA3a2" }).end();
      }

    } else {

      function formatPEM(pemString) {
        if (typeof pemString !== 'string') {
          pemString = String(pemString); // Convert to string if it's not already
        }
        // Add line breaks every 64 characters to comply with PEM format
        if (pemString && pemString.length > 0) {
          return pemString.match(/.{1,64}/g).join('\r\n');
        }
        return "";
      }


      let rawSoftwareStatementPem = get(decoded, 'header.x5c[0]', '');
      log.debug('rawSoftwareStatementPem', { type: typeof rawSoftwareStatementPem, isArray: Array.isArray(rawSoftwareStatementPem), length: rawSoftwareStatementPem.length });

      if(Array.isArray(rawSoftwareStatementPem)){
        rawSoftwareStatementPem = rawSoftwareStatementPem[0];
      }

      let softwareStatementPem = "";

      if(rawSoftwareStatementPem.includes("-----BEGIN CERTIFICATE-----")){
        softwareStatementPem = rawSoftwareStatementPem;
      } else {
        softwareStatementPem = "-----BEGIN CERTIFICATE-----\r\n";
        softwareStatementPem += formatPEM(rawSoftwareStatementPem);
        softwareStatementPem += "\r\n-----END CERTIFICATE-----\r\n";
      }

      if(softwareStatementPem){
        let combinedSoftwareStatementPem = softwareStatementPem;

        // if(Array.isArray(softwareStatementPem)){
        //   softwareStatementPem.join('+');
        // } else {
        //   combinedSoftwareStatementPem = softwareStatementPem;
        // }

        log.debug('Payload', { iss: get(decoded, 'payload.iss'), sub: get(decoded, 'payload.sub'), aud: get(decoded, 'payload.aud') });

        if(get(decoded, 'payload.iss') !== get(decoded, 'payload.sub')){
          if (!res.headersSent){
            res.status(400).json({ "error": "invalid_software_statement", "description": "mismatched iss and sub claims", "udap_testscript_step": "IIA4a2" }).end();
          }
        } else if((get(decoded, 'payload.aud') === "") || (typeof get(decoded, 'payload.aud') === "undefined")){
          if (!res.headersSent){
            res.status(400).json({ "error": "invalid_software_statement", "description": "missing aud claim", "udap_testscript_step": "IIA4a3" }).end();
          }
        } else if(!get(decoded, 'payload.aud').includes('oauth/registration')){
          if (!res.headersSent){
            res.status(400).json({ "error": "invalid_software_statement", "description": "mismatched aud claim", "udap_testscript_step": "IIA4a3" }).end();
          }
        } else if((get(decoded, 'payload.exp') === "") || (typeof get(decoded, 'payload.exp') === "undefined")){
          if (!res.headersSent){
            res.status(400).json({ "error": "invalid_software_statement", "description": "missing exp claim", "udap_testscript_step": "IIA4a4" }).end();
          }
        }


        const iatMoment = moment.unix(get(decoded, 'payload.iat'));
        const expMoment = moment.unix(get(decoded, 'payload.exp'));
        log.debug('Token timing', { iatMoment: iatMoment.toISOString(), expMoment: expMoment.toISOString(), diffMs: expMoment.diff(iatMoment), expIsBefore: expMoment.isBefore(moment()), exceedsMaxAge: expMoment.diff(iatMoment) > 300000 });


        // 300000 = 5min * 60sec * 1000ms
        if ((expMoment.diff(iatMoment) > 300000) || (expMoment.isBefore(moment()))) {
          if (!res.headersSent) {
            res.status(400).json({
              "error": "invalid_software_statement",
              "description": "exp is more than 5 minutes after iat",
              "udap_testscript_step": "IIA4a4"
            }).end();
          }
        }
        if (!iatMoment.isBefore(moment())) {
          if (!res.headersSent) {
            res.status(400).json({
              "error": "invalid_software_statement",
              "description": "iat is not in the past",
              "udap_testscript_step": "IIA4a5"
            }).end();
          }
        }

        if(!get(decoded, 'payload.client_name')){
          if (!res.headersSent){
            res.status(400).json({ "error": "invalid_client_metadata", "description": "missing client_name", "udap_testscript_step": "IIA4b1" }).end();
          }
        }
        if(!get(decoded, 'payload.grant_types')){
          if (!res.headersSent){
            res.status(400).json({ "error": "invalid_client_metadata", "description": "missing grant_types", "udap_testscript_step": "IIA4b3" }).end();
          }
        }
        if(!get(decoded, 'payload.token_endpoint_auth_method')){
          if (!res.headersSent){
            res.status(400).json({ "error": "invalid_client_metadata", "description": "missing token_endpoint_auth_method", "udap_testscript_step": "IIA4b5" }).end();
          }
        }
        if(process.env.UDAP_TEST === "16"){
          if((!get(decoded, 'payload.redirect_uris') || (get(decoded, 'payload.redirect_uris[0]', []).length === 0))){
              if (!res.headersSent){
              res.status(400).json({ "error": "invalid_client_metadata", "description": "missing redirect_uris", "udap_testscript_step": "IIA4b2" }).end();
            }
          }
          if(!get(decoded, 'payload.response_types')){
            if (!res.headersSent){
              res.status(400).json({ "error": "invalid_client_metadata", "description": "missing response_types", "udap_testscript_step": "IIA4b4" }).end();
            }
          }
        }


        log.debug('Combined Software Statement PEM', { type: typeof combinedSoftwareStatementPem, isArray: Array.isArray(combinedSoftwareStatementPem), length: combinedSoftwareStatementPem.length });

        if(typeof combinedSoftwareStatementPem === 'string'){
          let softwareStatementCert;
          try {
            softwareStatementCert = forge.pki.certificateFromPem(combinedSoftwareStatementPem);
          } catch (certParseError) {
            log.error('Certificate parsing error', { error: certParseError.message, pemLength: combinedSoftwareStatementPem.length });
            if (!res.headersSent) {
              return res.status(400).json({
                "error": "invalid_software_statement",
                "error_description": "Unable to parse x5c certificate: " + certParseError.message,
                "udap_testscript_step": "IIA3a2"
              }).end();
            }
            return;
          }
          log.debug('Software Statement Cert', { serialNumber: get(softwareStatementCert, 'serialNumber') });

          let certificateSerialNumbers = [];

          // Intermediates fetched through authorityInfoAccess: untrusted
          // links for the chain check below.
          const fetchedIntermediates = [];

          if (softwareStatementCert) {

            certificateSerialNumbers.push(get(softwareStatementCert, 'serialNumber'));

            log.debug('---------------------------------------------------');
            log.debug('Subject Attributes');
            try {
              softwareStatementCert.subject.attributes.forEach((attr) => {
                log.debug('Cert subject attribute', { name: attr.name, value: attr.value });

                if(attr.name === 'commonName'){
                  if((attr.value === "") || (typeof attr.value === "undefined") || (attr.value !== get(decoded, 'payload.iss'))){
                    if (!res.headersSent){
                      res.status(400).json({ "error": "invalid_software_statement", "description": "mismatched iss claim", "udap_testscript_step": "IIA4a1" }).end();
                    }
                  }
                }
              });
            } catch (error) {
              log.debug('Subject attributes error', { error: error && error.message });
            }

            log.debug('Issuer Attributes');
            try {
              softwareStatementCert.issuer.attributes.forEach((attr) => {
                log.debug('Issuer Attribute', { name: attr.name, value: attr.value });
              });
            } catch (error) {
              log.debug('Issuer attributes error', { error: error && error.message });
            }
            log.debug('---------------------------------------------------');

            let revokedSerialNumbers = [];
            if (get(softwareStatementCert, 'extensions') && Array.isArray(softwareStatementCert.extensions)) {
              for (const extension of softwareStatementCert.extensions) {
                let certificateArray = [];
                if (get(extension, 'name') === "authorityInfoAccess") {
                  const httpIndex = extension.value.toString().indexOf('http');
                  const intermediateCertLookupUrl = extension.value.toString().substring(httpIndex);
                  await fetchCertificate(intermediateCertLookupUrl, certificateArray, certificateSerialNumbers);
                  certificateArray.forEach(function(fetched) { fetchedIntermediates.push(fetched); });
                }

                if (get(extension, 'name') === "cRLDistributionPoints") {
                  const httpRevocationIndex = extension.value.toString().indexOf('http');
                  const intermediateCertRevokationUrl = extension.value.toString().substring(httpRevocationIndex);
                  pendingRevocationListUrls.push(intermediateCertRevokationUrl);
                }
                if (get(extension, 'name') === "subjectAltName") {
                  log.debug('found an subjectAltName extension');
                  if (extension && extension.altNames) {
                    extension.altNames.forEach((altName) => {
                      if (altName.type === 6) { // 6 is the type for URI
                        log.debug('URI Name', { value: altName.value });
                      }
                    });
                  }
                }
              }
            }

            // Revocation lists: used only when their signature verifies
            // against a certificate that could have issued them (a trust
            // anchor or an intermediate of this chain). A list that was
            // fetched but does not verify is treated as tampering and the
            // registration is refused; a list that could not be fetched is
            // logged and, as before, does not block registration.
            const revocationIssuerPems = udapTrustAnchors().anchors.slice();
            fetchedIntermediates.forEach(function(certificate) {
              try { revocationIssuerPems.push(forge.pki.certificateToPem(certificate)); } catch (pemError) { /* skip */ }
            });
            (Array.isArray(get(decoded, 'header.x5c')) ? decoded.header.x5c.slice(1) : []).forEach(function(entry) {
              try { revocationIssuerPems.push(forge.pki.certificateToPem(udapCertificateChain.certificateFromX5cEntry(entry))); } catch (pemError) { /* skip */ }
            });
            for (const revocationListUrl of uniq(pendingRevocationListUrls)) {
              const revocation = await fetchVerifiedRevocationList(revocationListUrl, revocationIssuerPems);
              if (revocation.status === 'unverified') {
                log.warn('UDAP registration refused: revocation list could not be verified', { reason: revocation.reason });
                if (!res.headersSent) {
                  res.status(400).json({ "error": "unapproved_software_statement", "description": "revocation list could not be verified", "error_description": revocation.reason }).end();
                }
                return;
              }
              if (revocation.status === 'ok') {
                revokedSerialNumbers = revokedSerialNumbers.concat(revocation.revokedSerialNumbers);
                checkRevokedSerialNumbersAgainstCerts(revocation.revokedSerialNumbers, certificateSerialNumbers, res);
              } else {
                log.warn('Revocation list unavailable; revocation not checked for this address', { reason: revocation.reason });
              }
            }

            // An earlier check (mismatched iss vs. certificate CN, revoked
            // intermediate) may already have answered 400. Those checks only
            // send the response; without this guard execution carried on to
            // jwt.verify and registered the client anyway.
            if (res.headersSent) {
              log.warn('UDAP registration rejected by an earlier certificate check; not registering client');
              return;
            }

            // The client certificate must chain to a configured trust anchor
            // (per-request trust store), and the statement's iss must be one
            // of the URIs in its subjectAltName.
            const chainCheck = udapCertificateChain.validateClientChain({
              leaf: softwareStatementCert,
              x5c: get(decoded, 'header.x5c'),
              intermediates: fetchedIntermediates,
              anchors: udapTrustAnchors().anchors,
              iss: get(decoded, 'payload.iss')
            });
            if (!chainCheck.valid) {
              log.warn('UDAP registration refused: client certificate is not trusted', { reason: chainCheck.reason });
              if (!res.headersSent) {
                res.status(400).json({ "error": "unapproved_software_statement", "description": "untrusted client certificate", "error_description": chainCheck.reason }).end();
              }
              return;
            }

            const isExpired = certificateIsExpired(get(softwareStatementCert, 'validity'));
            const isRevoked = certificateIsRevoked(get(softwareStatementCert, 'serialNumber'), revokedSerialNumbers);

            log.debug('Certificate status', { isExpired, isRevoked });

            if (isExpired || isRevoked) {
              responsePayload.code = 400;
              responsePayload.data.error = "unapproved_software_statement";
              if (isExpired){
                if (!res.headersSent){
                  res.status(400).json({ "error": "unapproved_software_statement", "description": "expired client certificate", "udap_testscript_step": "IIA3b1a" }).end();
                }
              }
              if (isRevoked){
                if (!res.headersSent){
                  res.status(400).json({ "error": "unapproved_software_statement", "description": "revoked client certificate", "udap_testscript_step": "IIA3b1b" }).end();
                }
              }
            } else {
              tokenSigner.verifyJwt(softwareStatement, combinedSoftwareStatementPem, { algorithms: ['RS256'] }, async function(error, verifiedJwt){
                if (error) {
                  log.error('JWT verification error', { error: error.message });
                  if (!res.headersSent){
                    res.status(400).json({ "error": "invalid_software_statement", "description": error }).end();
                  }
                } else if (verifiedJwt) {
                  // Keep only client metadata and the statement's own claims.
                  // Spreading the whole statement let it set server-managed
                  // fields on its record (client_secret, access_token,
                  // patient_id, ...). The certificate binding lets the token
                  // endpoint recognise this client's certificate later
                  // (server/lib/udapCertificateChain.js).
                  const oauthClientRecord = {
                    ...pick(verifiedJwt, DYNAMIC_REGISTRATION_METADATA_FIELDS.concat(['iss', 'sub', 'aud', 'iat', 'exp', 'jti'])),
                    ...udapCertificateChain.registrationBinding(get(decoded, 'header.x5c'), fetchedIntermediates),
                    resourceType: 'OAuthClient',
                    verified: true,
                    created_at: new Date()
                  };
                  const clientId = await OAuthClients.insertAsync(oauthClientRecord);

                  // Store client_id in the document so it can be displayed later
                  await OAuthClients.updateAsync({ _id: clientId }, { $set: { client_id: clientId } });

                  verifiedJwt.client_id = clientId;
                  verifiedJwt.software_statement = get(req, 'body.software_statement');

                  log.info('201 Success - Client registered', { clientId });
                  await SecurityAudit.record({ event: 'client-registered', success: true, clientId: clientId, req: req, description: 'Registered with a software statement' });
                  if (!res.headersSent){
                    res.status(201).json({ verified: true, ...verifiedJwt }).end();
                  }
                }
              });
            }
          } else {
            if (!res.headersSent){
              res.status(204).json({ "error": "wasnt_able_to_decode_jwt" }).end();
            }
          }

        } else {
          log.warn('Software statement X5C is not a string', { type: typeof softwareStatementPem });
          if (!res.headersSent){
            res.status(204).json({ "error": "wasnt_able_to_decode_jwt" }).end();
          }
        }
      } else {
        log.warn('Software statement X5C is not a string - likely not found in decoded JWT');
        if (!res.headersSent){
          res.status(204).json({ "error": "wasnt_able_to_decode_jwt" }).end();
        }
      }

    }
  } else {
    if (req.body) {
      // Generate client_secret for confidential clients
      let client_secret = null;
      const authMethod = get(req.body, 'token_endpoint_auth_method', 'client_secret_basic');

      if(['client_secret_basic', 'client_secret_post'].includes(authMethod)){
        // Generate a strong random secret (two Random IDs concatenated)
        client_secret = Random.id() + Random.id();
      }

      // Copy only RFC 7591 client metadata. Spreading req.body let an
      // anonymous caller set server-managed fields on its own record (role,
      // access_token, refresh_token, authorization_code, patient_id, ...).
      // Registration is open, so a new client starts unverified: it can run
      // the user-approved authorization-code flow and nothing else
      // (server/lib/clientAccessRules.js). The one exception is a request
      // that carries an administrator's login token, which is how the in-app
      // client pages register.
      const registeredByAdministrator = await requestIsFromAdministrator(req);
      const oauthClientRecord = {
        ...pick(req.body, DYNAMIC_REGISTRATION_METADATA_FIELDS),
        resourceType: 'OAuthClient',
        verified: registeredByAdministrator,
        created_at: new Date()
      };
      // A public client has no secret: the field is left out (a null fails
      // schema validation, which made every public registration a 500).
      // Only the hash of the secret is kept (server/lib/storedSecrets.js); the
      // secret itself goes back once, in this response.
      if (client_secret) {
        oauthClientRecord.client_secret_hash = storedSecrets.hashValue(client_secret);
      }

      const clientId = await OAuthClients.insertAsync(oauthClientRecord);

      // Store client_id in the document so it can be displayed later
      await OAuthClients.updateAsync({ _id: clientId }, { $set: { client_id: clientId } });

      log.info('Client registered', { clientId, hasClientSecret: !!client_secret, verified: registeredByAdministrator });

      // Return response with client_secret if generated
      const response = {
        client_id: clientId,
        client_name: get(req.body, 'client_name'),
        scope: get(req.body, 'scope')
      };

      if(client_secret){
        response.client_secret = client_secret;
      }

      await SecurityAudit.record({ event: 'client-registered', success: true, clientId: get(response, 'client_id'), req: req });
      if (!res.headersSent){
        res.status(201).json(response).end();
      }
    } else {
      if (!res.headersSent){
        res.status(204).json({ "error": "wasnt_able_to_decode_jwt" }).end();
      }
    }
  }
});


function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

// Shared authorize handler for both GET and POST
// SMART on FHIR 2.x requires support for both methods
async function handleAuthorize(req, res, method) {
  log.info(method + " /oauth/authorize");
  if (oauthRateLimited('authorize', req, res)) { return; }

  if (process.env.DEBUG_OAUTH) {
    log.debug('OAuth authorize request', {
      method,
      headerKeys: Object.keys(req.headers),
      query: { state: get(req.query, 'state'), response_type: get(req.query, 'response_type'), code_challenge: get(req.query, 'code_challenge'), code_challenge_method: get(req.query, 'code_challenge_method') },
      bodyKeys: Object.keys(req.body || {})
    });
  }

  saveToInboundTrafficLog(req);

  res.setHeader('Content-type', 'application/json');
  res.setHeader("Access-Control-Allow-Origin", "*");

  let redirectUri = get(req, 'query.redirect_uri') || get(req, 'body.redirect_uri');
  let clientId = get(req, 'query.client_id') || get(req, 'body.client_id');
  let appState = get(req, 'query.state') || get(req, 'body.state');
  let responseType = get(req, 'query.response_type') || get(req, 'body.response_type');

  // SMART 2.x parameters
  let requestedScope = get(req, 'query.scope') || get(req, 'body.scope');
  let launchContext = get(req, 'query.launch') || get(req, 'body.launch');
  let codeChallenge = get(req, 'query.code_challenge') || get(req, 'body.code_challenge');
  let codeChallengeMethod = get(req, 'query.code_challenge_method') || get(req, 'body.code_challenge_method');
  let aud = get(req, 'query.aud') || get(req, 'body.aud');

  if (process.env.DEBUG_OAUTH) {
    log.debug('SMART 2.x params', { requestedScope, hasLaunch: !!launchContext });
    log.debug('PKCE params', { codeChallenge, codeChallengeMethod });
  }

  if (!clientId || typeof clientId !== 'string') {
    if (!res.headersSent){
      res.status(400).json({ "error_message": 'No client_id in request.  Malformed request.' }).end();
    }
    return;
  }

  // _id first, then the client_id field: ids are never OR-matched across the
  // two (see .claude/rules/anti-patterns/id-lookup.md).
  const client = await findRegisteredClient(clientId);

  // When a launch is presented that this client does not hold, find out why,
  // so the refusal can say so: it was spent by this client already, or it was
  // created for a different registered client (the wrong app was picked in the
  // launch dialog, or the app sent a different client_id).
  let launchAlreadyUsed = false;
  let launchHeldByAnotherClient = false;
  if (client && typeof launchContext === 'string' && launchContext.length > 0 && client.launch_context !== launchContext) {
    launchAlreadyUsed = client.launch_context_used_hash === sha256Hex(launchContext);
    if (!launchAlreadyUsed) {
      const holder = await OAuthClients.findOneAsync(
        { launch_context: launchContext, _id: { $ne: client._id } },
        { fields: { _id: 1, client_id: 1, client_name: 1 } }
      );
      if (holder) {
        launchHeldByAnotherClient = true;
        log.warn('OAuth authorize - launch presented by a client it was not created for', {
          requestClientId: clientId,
          launchClientId: get(holder, 'client_id') || holder._id,
          launchClientName: get(holder, 'client_name')
        });
      }
    }
  }

  // What this request may do (server/lib/authorizeRules.js). This endpoint is
  // reached by a plain browser navigation with no login, so it issues a code
  // directly only for a fresh EHR launch token created by a signed-in user;
  // everything else goes to the patient picker, where the user signs in. The
  // browser is only ever redirected to a redirect_uri the client registered.
  // A `patient` request parameter is never trusted.
  const decision = authorizeRules.decideAuthorization({
    client: client,
    redirectUri: redirectUri,
    state: appState,
    responseType: responseType,
    aud: aud,
    expectedAud: Meteor.absoluteUrl() + get(Meteor, 'settings.private.fhir.fhirPath', 'baseR4'),
    // Other base URLs this deployment answers on (a hosting alias, for example).
    additionalAudiences: get(Meteor, 'settings.private.fhir.security.additionalAudiences', []),
    launch: launchContext,
    launchAlreadyUsed: launchAlreadyUsed,
    launchHeldByAnotherClient: launchHeldByAnotherClient,
    now: new Date()
  });

  if (decision.action === 'reject') {
    log.warn('OAuth authorize refused', { clientId: clientId, status: decision.status, error: decision.body.error });
    if (!res.headersSent){
      res.status(decision.status).json(Object.assign({ error_message: decision.body.error_description }, decision.body)).end();
    }
    return;
  }

  if (decision.action === 'redirect-error') {
    log.warn('OAuth authorize error returned to the client', { clientId: clientId, error: decision.error, reason: decision.reason });
    res.setHeader('Location', decision.location);
    if (!res.headersSent){
      res.status(302).end();
    }
    return;
  }

  if (decision.action === 'picker') {
    log.info('OAuth authorize - sending the user to the patient picker to sign in and approve'); // phi-audit: ok

    const patientPickerUrl = new URL(Meteor.absoluteUrl() + 'oauth-patient-picker');
    patientPickerUrl.searchParams.set('client_id', clientId);
    patientPickerUrl.searchParams.set('state', appState);
    patientPickerUrl.searchParams.set('redirect_uri', decision.redirectUri);
    patientPickerUrl.searchParams.set('scope', typeof requestedScope === 'string' ? requestedScope : '');
    patientPickerUrl.searchParams.set('response_type', 'code');
    if (codeChallenge) {
      patientPickerUrl.searchParams.set('code_challenge', codeChallenge);
      patientPickerUrl.searchParams.set('code_challenge_method', codeChallengeMethod || 'S256');
    }
    if (aud) {
      patientPickerUrl.searchParams.set('aud', aud);
    }

    res.setHeader('Location', patientPickerUrl.toString());
    if (!res.headersSent) {
      res.status(302).end();
    }
    return;
  }

  // decision.action === 'issue': an EHR launch. The patient, encounter and
  // imaging context were stored with the launch token by
  // oauth.createEhrLaunchContext and are left as they are.
  const newAuthorizationCode = Random.id();
  const issueFields = Object.assign(
    {
      authorization_code: newAuthorizationCode,
      launch_type: 'ehr',
      // Remembered (as a hash) so a second use of this launch can be told
      // apart from a launch this server never issued.
      launch_context_used_hash: sha256Hex(launchContext)
    },
    authorizationCodeRules.codeIssueFields(new Date(), decision.redirectUri)
  );
  if (requestedScope) {
    // system/ scopes belong to client_credentials alone.
    issueFields.requested_scope = clientAccessRules.withoutSystemScopes(requestedScope);
  }
  const issueUnset = { launch_context: '', launch_context_created_at: '' };
  if (codeChallenge) {
    issueFields.code_challenge = codeChallenge;
    issueFields.code_challenge_method = codeChallengeMethod || 'S256';
  } else {
    issueUnset.code_challenge = '';
    issueUnset.code_challenge_method = '';
  }

  // The launch token is used once: this write only matches while the record
  // still holds it.
  const launchConsumed = await OAuthClients._collection.updateAsync(
    { _id: client._id, launch_context: launchContext },
    storedSecrets.storageModifier(issueFields, issueUnset)
  );
  if (launchConsumed !== 1) {
    log.warn('OAuth authorize - launch token was already used', { clientId: clientId });
    const used = new URL(decision.redirectUri);
    used.searchParams.set('error', 'access_denied');
    used.searchParams.set('error_description', 'launch has already been used; start the launch again from the EHR');
    used.searchParams.set('state', appState);
    res.setHeader('Location', used.toString());
    if (!res.headersSent){
      res.status(302).end();
    }
    return;
  }

  const successUrl = new URL(decision.redirectUri);
  successUrl.searchParams.set('state', appState);
  successUrl.searchParams.set('code', newAuthorizationCode);
  res.setHeader('Location', successUrl.toString());
  if (!res.headersSent){
    res.status(302).json({ code: newAuthorizationCode, state: appState }).end();
  }
}

// GET /oauth/authorize - Standard authorize endpoint
WebApp.handlers.get("/oauth/authorize", async (req, res) => {
  await handleAuthorize(req, res, "GET");
});

// POST /oauth/authorize - Required by SMART on FHIR 2.x spec
WebApp.handlers.post("/oauth/authorize", async (req, res) => {
  await handleAuthorize(req, res, "POST");
});








WebApp.handlers.post("/oauth/token", async (req, res) => {
  log.info("POST /oauth/token");
  if (oauthRateLimited('token', req, res)) { return; }

  if (process.env.DEBUG_OAUTH) {
    log.debug('OAuth token request', {
      headerKeys: Object.keys(req.headers),
      grantType: get(req.body, 'grant_type'),
      clientAssertionType: get(req.body, 'client_assertion_type'),
      hasClientAssertion: !!get(req.body, 'client_assertion'),
      hasCode: !!(get(req.query, 'code') || get(req.body, 'code'))
    });
  }

  saveToInboundTrafficLog(req);

  // OAuthServerConfig.oauthserver.grant()

  res.setHeader('Content-type', 'application/json');
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");

  // Handle client_credentials grant type (Epic SMART v2 and other JWT-based OAuth2 flows)
  // 
  // This implementation supports bidirectional OAuth2 flows:
  // 1. When Honeycomb acts as an OAuth CLIENT connecting to Epic:
  //    - Epic requires JWT assertions signed with our private key
  //    - Epic validates the JWT against our public key hosted at /.well-known/jwks.json
  //    - We receive an access token from Epic to make FHIR requests
  //
  // 2. When Honeycomb acts as an OAuth SERVER for other applications:
  //    - External apps send JWT assertions signed with their private keys
  //    - We validate these JWTs against their registered public keys
  //    - We issue access tokens for them to access our FHIR resources
  //
  // The client_credentials flow is used for backend service authentication where
  // no user interaction is required. This is common for system-to-system integrations
  // like data synchronization, bulk data export, or automated workflows.
  //
  // Epic's implementation follows RFC 7523 (JWT Bearer Token Profile) which is
  // becoming the standard for secure OAuth2 backend authentication.
  
  if (get(req.body, 'grant_type') === 'client_credentials') {
    log.debug('Processing client_credentials grant type');
    
    // Check for JWT Bearer assertion as specified in RFC 7523
    if (get(req.body, 'client_assertion_type') === 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer') {
      let client_assertion = get(req.body, 'client_assertion');
      
      if (!client_assertion) {
        res.status(400).json({
          "error": "invalid_request",
          "error_description": "client_assertion is required for client_credentials grant"
        });
        return;
      }
      
      try {
        // Decode the JWT to get the client_id and validate structure
        let decoded = jwt.decode(client_assertion, { complete: true });
        
        if (process.env.DEBUG_OAUTH) {
          log.debug('Decoded JWT assertion', { iss: get(decoded, 'payload.iss'), aud: get(decoded, 'payload.aud'), alg: get(decoded, 'header.alg'), sub: get(decoded, 'payload.sub') });
        }
        
        let clientId = get(decoded, 'payload.iss');
        let audience = get(decoded, 'payload.aud');
        
        // Validate required JWT claims per RFC 7523
        if (!clientId || clientId !== get(decoded, 'payload.sub')) {
          res.status(400).json({
            "error": "invalid_client",
            "error_description": "iss and sub claims must be present and equal"
          });
          return;
        }
        
        // Check if client is registered in our system
        // Security: Try _id first (original owner wins), then fall back to client_id field
        // This prevents impersonation if attacker registers client_id matching existing _id
        let registeredClient = await findRegisteredClient(clientId);
        
        if (!registeredClient) {
          res.status(400).json({
            "error": "invalid_client",
            "error_description": "Client not registered"
          });
          return;
        }

        // Security sweep 2026-12-22 (C-4): registration is open, so a client
        // that no administrator has verified may not use this grant. Checked
        // before the assertion signature so an unverified registration cannot
        // make the server fetch its jwks_uri either.
        if (!clientAccessRules.mayUseClientCredentials(registeredClient)) {
          log.warn('client_credentials refused: client is not verified', { clientId: clientId });
          res.status(401).json({
            "error": "unauthorized_client",
            "error_description": "This client has not been verified by an administrator and may not use the client_credentials grant"
          });
          return;
        }
        
        // CR-1 (security audit 2026-07-01): verify the client_assertion
        // signature against the registered client's public key BEFORE issuing a
        // token. Resolves the client's JWKS (inline or via jwks_uri), matches
        // the key by kid, and rejects alg:none / HS* downgrade attempts. Without
        // this, any party could forge an assertion for a registered
        // backend-services client and mint a system/*.* bearer token.
        // (The SMART-asymmetric block further down does the equivalent inline;
        // dedup to the shared helper is a follow-up, kept out of this security
        // commit to avoid touching a passing (g)(10) path.)
        const assertionCheck = await verifyClientAssertionSignature({
          client: registeredClient,
          clientAssertion: client_assertion,
          fetchImpl: fetch,
          // jwks_uri is registration-supplied: guarded before it is fetched.
          urlGuardOptions: outboundUrlGuardModule.outboundGuardOptions(get(Meteor, 'settings.private'), process.env)
        });

        if (!assertionCheck.verified) {
          log.warn('client_credentials assertion signature rejected', { clientId: clientId, reason: assertionCheck.reason });
          res.status(401).json({
            "error": "invalid_client",
            "error_description": "client_assertion signature verification failed"
          });
          return;
        }

        // Claims of the verified assertion (RFC 7523 / SMART Backend
        // Services): audience is this token endpoint, lifetime at most five
        // minutes, jti present (server/lib/clientAssertionClaims.js).
        const nowSeconds = Math.floor(Date.now() / 1000);
        const claimsCheck = clientAssertionClaims.validateAssertionClaims({
          payload: assertionCheck.payload,
          clientIds: [registeredClient._id, registeredClient.client_id],
          expectedAudiences: [Meteor.absoluteUrl() + get(Meteor, 'settings.private.fhir.security.tokenEndpoint', 'oauth/token')],
          nowSeconds: nowSeconds
        });
        if (!claimsCheck.ok) {
          log.warn('client_credentials assertion claims rejected', { clientId: clientId, reason: claimsCheck.description });
          res.status(claimsCheck.status).json({
            "error": claimsCheck.error,
            "error_description": claimsCheck.description
          });
          return;
        }

        // The granted scope is the requested scope cut down to what the
        // client is registered for; the registration itself is not changed.
        const scopeGrant = clientAssertionClaims.grantScopes(get(req.body, 'scope'), registeredClient.scope);
        if (!scopeGrant.ok) {
          log.warn('client_credentials scope rejected', { clientId: clientId, reason: scopeGrant.description });
          res.status(scopeGrant.status).json({
            "error": scopeGrant.error,
            "error_description": scopeGrant.description
          });
          return;
        }
        let scopes = scopeGrant.scope;

        // Replay protection: the jti is recorded on the client's record in a
        // write that only matches while that jti is absent. Entries past their
        // exp are pruned first.
        const replayGuard = clientAssertionClaims.jtiReplayGuard(registeredClient._id, claimsCheck.jti, claimsCheck.exp, nowSeconds);
        await OAuthClients.updateAsync(replayGuard.prune.selector, replayGuard.prune.modifier);
        const jtiRecorded = await OAuthClients.updateAsync(replayGuard.record.selector, replayGuard.record.modifier);
        if (jtiRecorded !== 1) {
          log.warn('client_credentials assertion replayed', { clientId: clientId });
          res.status(401).json({
            "error": "invalid_client",
            "error_description": "client_assertion has already been used"
          });
          return;
        }

        // Generate access token for the client
        let access_token = Random.id();

        // Update client record with new access token
        await OAuthClients.updateAsync(
          { _id: registeredClient._id },
          // Stored as a hash (server/lib/storedSecrets.js).
          storedSecrets.storageModifier({
            access_token: access_token,
            access_token_created_at: new Date(),
            requested_scope: scopes,  // read by the resource servers (FhirAuth, BulkData)
            issuing_grant: 'client_credentials'  // only this grant's tokens keep system/ scopes
          },
          // A token from this new grant must not inherit an earlier
          // revocation left on the record, and it replaces any user's
          // authorization the record held: the patient and launch context,
          // who granted it, its expiry and its refresh token are cleared, so
          // a backend token is never tied to (or revocable by) the patient of
          // an earlier launch (server/lib/authorizationOwnerRules.js).
          Object.assign(
            Object.fromEntries(authorizationCodeRules.REVOCATION_FIELDS.map(function(field) { return [field, '']; })),
            Object.fromEntries(authorizationOwnerRules.USER_GRANT_CONTEXT_FIELDS.map(function(field) { return [field, '']; })),
            storedSecrets.removalFields(['refresh_token', 'authorization_code'])
          ))
        );
        
        await SecurityAudit.record({ event: 'token-issued', success: true, clientId: registeredClient.client_id || registeredClient._id, grant: 'client_credentials', req: req });

        // Return OAuth2 token response
        res.json({
          "access_token": access_token,
          "token_type": "Bearer",
          "expires_in": get(Meteor, 'settings.private.fhir.tokenTimeout', 86400),
          "scope": scopes
        });
        return;
        
      } catch (error) {
        log.error('Error processing JWT assertion', { error: error && error.message });
        res.status(400).json({
          "error": "invalid_client",
          "error_description": "Invalid client assertion"
        });
        return;
      }
    } else {
      res.status(400).json({
        "error": "invalid_request",
        "error_description": "client_assertion_type must be urn:ietf:params:oauth:client-assertion-type:jwt-bearer"
      });
      return;
    }
  }

  // Handle refresh_token grant type
  if (get(req.body, 'grant_type') === 'refresh_token') {
    log.debug('Processing refresh_token grant type');

    let incomingRefreshToken = get(req.body, 'refresh_token');
    // Only a non-empty string can be a refresh token; any other type is
    // refused before it reaches a database query.
    if (typeof incomingRefreshToken !== 'string' || incomingRefreshToken.length === 0) {
      res.status(400).json({
        "error": "invalid_request",
        "error_description": "refresh_token is required"
      });
      return;
    }

    // Find client by refresh token
    let clientWithRefreshToken = await storedSecrets.findRecordHolding(OAuthClients, 'refresh_token', incomingRefreshToken);

    if (!clientWithRefreshToken) {
      log.debug('No client found with refresh_token');
      res.status(400).json({
        "error": "invalid_grant",
        "error_description": "Invalid refresh token"
      });
      return;
    }

    log.debug('Found client for refresh token', { client_id: clientWithRefreshToken.client_id });

    // Client authentication (security sweep 2026-12-22, M-2), decided before
    // any token is generated: a confidential client must prove it is the
    // client the refresh token was issued to, exactly as it does when it
    // redeems an authorization code (server/lib/tokenClientAuthentication.js).
    // A public client is identified by the refresh token itself.
    const refreshAssertion = get(req.body, 'client_assertion');
    const decodedRefreshAssertion = (typeof refreshAssertion === 'string' && refreshAssertion.length > 0)
      ? jwt.decode(refreshAssertion, { complete: true })
      : null;
    const refreshClientAuthentication = tokenClientAuthentication.authenticateRefreshClient({
      client: clientWithRefreshToken,
      basic: tokenClientAuthentication.parseBasicCredentials(get(req, 'headers.authorization', '')),
      bodyClientId: get(req.body, 'client_id'),
      bodyClientSecret: get(req.body, 'client_secret'),
      hasClientAssertion: Boolean(refreshAssertion),
      assertionClientId: get(decodedRefreshAssertion, 'payload.iss') || get(decodedRefreshAssertion, 'payload.sub')
    });
    if (!refreshClientAuthentication.ok) {
      log.error('Refresh refused: client authentication failed', { client_id: clientWithRefreshToken.client_id, reason: refreshClientAuthentication.description });
      await SecurityAudit.record({ event: 'token-refused', success: false, clientId: clientWithRefreshToken.client_id, grant: 'refresh_token', req: req, description: 'Client authentication failed' });
      res.setHeader('Cache-Control', 'no-store');
      res.status(refreshClientAuthentication.status).json({
        "error": refreshClientAuthentication.error,
        "error_description": refreshClientAuthentication.description
      });
      return;
    }
    if (refreshClientAuthentication.assertionVerificationRequired) {
      const refreshAssertionCheck = await verifyClientAssertionSignature({
        client: clientWithRefreshToken,
        clientAssertion: refreshAssertion,
        fetchImpl: fetch,
        // jwks_uri is registration-supplied: guarded before it is fetched.
        urlGuardOptions: outboundUrlGuardModule.outboundGuardOptions(get(Meteor, 'settings.private'), process.env)
      });
      if (!refreshAssertionCheck.verified) {
        log.error('Refresh refused: client assertion rejected', { client_id: clientWithRefreshToken.client_id, reason: refreshAssertionCheck.reason });
        await SecurityAudit.record({ event: 'token-refused', success: false, clientId: clientWithRefreshToken.client_id, grant: 'refresh_token', req: req, description: 'Client assertion rejected' });
        res.setHeader('Cache-Control', 'no-store');
        res.status(401).json({
          "error": "invalid_client",
          "error_description": "Client assertion signature verification failed"
        });
        return;
      }
    }
    log.debug('Refresh client authentication successful', { via: refreshClientAuthentication.via });

    // A revoked or expired authorization cannot be refreshed, and a refresh
    // token has a lifetime of its own (server/lib/authorizationCodeRules.js).
    const refreshCheck = authorizationCodeRules.checkRefresh({
      client: clientWithRefreshToken,
      now: new Date(),
      lifetime: authorizationCodeRules.refreshLifetime(get(Meteor, 'settings.private'))
    });
    if (!refreshCheck.ok) {
      log.error('Refresh token refused', { client_id: clientWithRefreshToken.client_id, reason: refreshCheck.description });
      await SecurityAudit.record({ event: 'token-refused', success: false, clientId: clientWithRefreshToken.client_id, grant: 'refresh_token', req: req, description: refreshCheck.description });
      res.status(refreshCheck.status).json({
        "error": refreshCheck.error,
        "error_description": refreshCheck.description
      });
      return;
    }

    // Generate new access token and refresh token
    let newAccessToken = Random.id();
    let newRefreshToken = Random.id();

    // CRITICAL: Use the ORIGINAL scope from when the refresh token was issued
    // Per OAuth 2.0 spec, refresh token response scope MUST be subset of original
    let originalScope = clientWithRefreshToken.requested_scope || clientWithRefreshToken.scope || '';
    // Refresh tokens come from the authorization-code grant, which never
    // carries a system/ scope (clientAccessRules.js).
    originalScope = clientAccessRules.withoutSystemScopes(originalScope);

    // If client requests a subset of scopes, use that instead
    let requestedScope = get(req.body, 'scope', '');
    let effectiveScope = originalScope;

    if (requestedScope) {
      // Only allow scopes that are in the original grant
      let originalScopes = originalScope.split(' ').filter(s => s);
      let requestedScopes = requestedScope.split(' ').filter(s => s);
      let allowedScopes = requestedScopes.filter(s => originalScopes.includes(s));

      if (allowedScopes.length > 0) {
        effectiveScope = allowedScopes.join(' ');
      } else {
        // If none of the requested scopes are valid, use original
        effectiveScope = originalScope;
      }
    }

    log.debug('Refresh token scope', { originalScope, effectiveScope });

    // Update client with new tokens. The write succeeds only while the record
    // still holds the refresh token that was presented, so one refresh token
    // yields one new pair even when two requests race.
    const refreshedRecords = await OAuthClients.updateAsync(
      { $and: [{ _id: clientWithRefreshToken._id }, storedSecrets.holdsValueSelector('refresh_token', incomingRefreshToken)] },
      storedSecrets.storageModifier(Object.assign({
        access_token: newAccessToken,
        access_token_created_at: new Date(),
        refresh_token: newRefreshToken
        // The idle clock restarts; the absolute one keeps the start it had.
      }, authorizationCodeRules.refreshIssueFields(new Date(), clientWithRefreshToken)))
    );
    if (refreshedRecords !== 1) {
      log.error('Refresh refused: the refresh token was already used', { client_id: clientWithRefreshToken.client_id });
      await SecurityAudit.record({ event: 'token-refused', success: false, clientId: clientWithRefreshToken.client_id, grant: 'refresh_token', req: req, description: 'Refresh token already used' });
      res.setHeader('Cache-Control', 'no-store');
      res.status(400).json({
        "error": "invalid_grant",
        "error_description": "Invalid refresh token"
      });
      return;
    }

    await SecurityAudit.record({
      event: 'token-refreshed', success: true, clientId: clientWithRefreshToken.client_id, userId: clientWithRefreshToken.user_id,
      patientId: clientWithRefreshToken.patient_id, grant: 'refresh_token', req: req
    });

    // Build token response
    let tokenResponse = {
      "access_token": newAccessToken,
      "token_type": "Bearer",
      "scope": effectiveScope,
      "expires_in": get(Meteor, 'settings.private.fhir.tokenTimeout', 86400),
      "refresh_token": newRefreshToken
    };

    // Add id_token if openid scope is present
    if (effectiveScope.includes('openid')) {
      let privateKey = get(Meteor, 'settings.private.x509.privateKey', '');
      if (privateKey) {
        privateKey = privateKey.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

        let nowInSeconds = Math.floor(Date.now() / 1000);
        let fhirBasePath = get(Meteor, 'settings.private.fhir.fhirPath', 'baseR4');
        let idTokenPayload = {
          iss: Meteor.absoluteUrl() + fhirBasePath,
          sub: clientWithRefreshToken.user_id || clientWithRefreshToken._id,
          aud: clientWithRefreshToken.client_id || clientWithRefreshToken._id,
          exp: nowInSeconds + 3600,
          iat: nowInSeconds
        };

        if (clientWithRefreshToken.patient_id && effectiveScope.includes('fhirUser')) {
          idTokenPayload.fhirUser = Meteor.absoluteUrl() + fhirBasePath + '/Patient/' + clientWithRefreshToken.patient_id;
        }

        try {
          tokenResponse.id_token = tokenSigner.signJwt(idTokenPayload, privateKey, { algorithm: 'RS256' });
        } catch (idTokenError) {
          log.error('Error signing id_token for refresh', { error: idTokenError.message });
        }
      }
    }

    log.debug('Refresh token response generated', { tokenType: 'Bearer', scopeCount: effectiveScope ? effectiveScope.split(' ').length : 0 });

    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    res.status(200).json(tokenResponse);
    return;
  }

  // Handle standard authorization_code grant type (user-interactive flow)
  let authCode = get(req.query, 'code') || get(req.body, 'code');
  // Only a non-empty string can be a code: an absent or non-string value must
  // never be used as a query (it would match records that hold no code).
  let authorizedClient = (typeof authCode === 'string' && authCode.length > 0)
    ? await storedSecrets.findRecordHolding(OAuthClients, 'authorization_code', authCode)
    : null;
  log.debug('authorizedClient', { found: !!authorizedClient, client_id: authorizedClient && authorizedClient.client_id });

  if (authorizedClient) {
    // Client authentication (ONC g(10) 9.17.04 / AUT-PAT-18), decided BEFORE
    // any token is generated or stored: the request must name the client the
    // code belongs to, and a confidential client must prove it with its secret
    // (server/lib/tokenClientAuthentication.js). A client_assertion's
    // signature is verified further down, and tokens are stored only when a
    // success response is about to be sent (persistIssuedTokens).
    const postedClientAssertion = get(req.body, 'client_assertion');
    const decodedPostedAssertion = postedClientAssertion ? jwt.decode(postedClientAssertion, { complete: true }) : null;
    const clientAuthentication = tokenClientAuthentication.authenticateCodeGrantClient({
      client: authorizedClient,
      basic: tokenClientAuthentication.parseBasicCredentials(get(req, 'headers.authorization', '')),
      bodyClientId: get(req.body, 'client_id'),
      bodyClientSecret: get(req.body, 'client_secret'),
      hasClientAssertion: Boolean(postedClientAssertion),
      assertionClientId: get(decodedPostedAssertion, 'payload.iss') || get(decodedPostedAssertion, 'payload.sub')
    });

    if (!clientAuthentication.ok) {
      log.error('Client authentication failed', { authorizedClientId: authorizedClient._id, reason: clientAuthentication.description });
      await SecurityAudit.record({ event: 'token-refused', success: false, clientId: authorizedClient.client_id || authorizedClient._id, grant: 'authorization_code', req: req, description: 'Client authentication failed' });
      if (!res.headersSent) {
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        res.status(clientAuthentication.status).json({
          error: clientAuthentication.error,
          error_description: clientAuthentication.description
        }).end();
      }
      return;
    }
    log.debug('Client authentication successful', { via: clientAuthentication.via });

    // The code must be fresh and presented with the redirect_uri it was
    // issued for (server/lib/authorizationCodeRules.js).
    const codeRedemption = authorizationCodeRules.checkCodeRedemption({
      client: authorizedClient,
      now: new Date(),
      redirectUri: get(req.query, 'redirect_uri') || get(req.body, 'redirect_uri')
    });
    if (!codeRedemption.ok) {
      log.error('Authorization code refused', { authorizedClientId: authorizedClient._id, reason: codeRedemption.description });
      if (!res.headersSent) {
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        res.status(codeRedemption.status).json({
          error: codeRedemption.error,
          error_description: codeRedemption.description
        }).end();
      }
      return;
    }

    // PKCE Validation (RFC 7636 / SMART App Launch 2.x / ONC g(10) 9.18.03)
    // If code_challenge was provided during authorization, code_verifier MUST be validated
    if (authorizedClient.code_challenge) {
      let codeVerifier = get(req.body, 'code_verifier');
      let codeChallengeMethod = authorizedClient.code_challenge_method || 'S256';

      log.debug('PKCE validation', { codeChallengeMethod, hasCodeVerifier: !!codeVerifier });

      if (!codeVerifier) {
        // code_verifier is required when code_challenge was used
        log.error('PKCE validation failed - code_verifier missing');
        if (!res.headersSent) {
          res.setHeader('Content-Type', 'application/json');
          res.status(400).json({
            error: 'invalid_request',
            error_description: 'code_verifier is required when code_challenge was used during authorization'
          }).end();
        }
        return;
      }

      // Validate code_verifier against stored code_challenge
      let computedChallenge;
      if (codeChallengeMethod === 'S256') {
        // S256: BASE64URL(SHA256(code_verifier))
        const hash = crypto.createHash('sha256').update(codeVerifier).digest();
        // BASE64URL encoding: replace + with -, / with _, remove =
        computedChallenge = hash.toString('base64')
          .replace(/\+/g, '-')
          .replace(/\//g, '_')
          .replace(/=+$/, '');
      } else if (codeChallengeMethod === 'plain') {
        // Plain method (not recommended, but must be supported)
        computedChallenge = codeVerifier;
      } else {
        log.error('PKCE validation failed - unsupported code_challenge_method', { codeChallengeMethod });
        if (!res.headersSent) {
          res.setHeader('Content-Type', 'application/json');
          res.status(400).json({
            error: 'invalid_request',
            error_description: 'Unsupported code_challenge_method'
          }).end();
        }
        return;
      }

      log.debug('PKCE challenge comparison', { computedChallenge, storedChallenge: authorizedClient.code_challenge });

      if (computedChallenge !== authorizedClient.code_challenge) {
        log.error('PKCE validation failed - code_verifier does not match code_challenge');
        if (!res.headersSent) {
          res.setHeader('Content-Type', 'application/json');
          res.status(400).json({
            error: 'invalid_grant',
            error_description: 'code_verifier does not match code_challenge'
          }).end();
        }
        return;
      }

      log.debug('PKCE validation successful');
    } else {
      log.debug('PKCE validation skipped - no code_challenge was used during authorization');
    }

    let updatedAuthorizedClient = cloneDeep(authorizedClient);
    delete updatedAuthorizedClient._document;
    delete updatedAuthorizedClient._super_;
    // The new tokens sit on this in-memory copy for the response below; what
    // is written to the record is their hashes (persistIssuedTokens).
    updatedAuthorizedClient.access_token = Random.id();
    updatedAuthorizedClient.access_token_created_at = new Date();
    // Which grant issued the token the record now holds; the resource servers
    // drop system/ scopes from anything client_credentials did not issue.
    updatedAuthorizedClient.issuing_grant = 'authorization_code';

    // Use requested_scope from authorization if available, otherwise fall back to registered scope
    let effectiveScope = authorizedClient.requested_scope || authorizedClient.scope || '';
    // An authorization-code token never carries a system/ scope, whatever
    // the approval or the registration recorded (clientAccessRules.js).
    effectiveScope = clientAccessRules.withoutSystemScopes(effectiveScope);

    // Check for offline_access scope to determine if refresh token should be issued
    let hasOfflineAccess = effectiveScope.includes('offline_access') || process.env.REFRESH_TOKEN;
    if (hasOfflineAccess) {
      updatedAuthorizedClient.refresh_token = Random.id();
      // A new authorization: both refresh-token clocks start now.
      Object.assign(updatedAuthorizedClient, authorizationCodeRules.refreshIssueFields(new Date()));
    }

    // The new tokens are written only when a success response is about to be
    // sent, so a request that fails client-assertion verification below
    // leaves nothing behind.
    let issuedTokensPersisted = false;
    // The same write clears the authorization code, and only succeeds while
    // the record still holds that code: a code is redeemed once, even when two
    // requests race.
    const persistIssuedTokens = async function() {
      if (issuedTokensPersisted) { return true; }
      const clearedFields = {};
      authorizationCodeRules.FIELDS_CLEARED_ON_REDEMPTION.forEach(function(field) {
        delete updatedAuthorizedClient[field];
        clearedFields[field] = '';
      });
      // Tokens are stored as hashes, and a client secret already on the copy
      // is left alone (it is not being changed here).
      const fieldsToWrite = Object.assign({}, updatedAuthorizedClient);
      delete fieldsToWrite._id;
      delete fieldsToWrite.client_secret;
      delete fieldsToWrite.client_secret_hash;
      const modified = await OAuthClients.updateAsync(
        { $and: [{ _id: updatedAuthorizedClient._id }, storedSecrets.holdsValueSelector('authorization_code', authCode)] },
        storedSecrets.storageModifier(fieldsToWrite, clearedFields)
      );
      if (modified !== 1) {
        log.error('Authorization code was already redeemed', { authorizedClientId: updatedAuthorizedClient._id });
        if (!res.headersSent) {
          res.setHeader('Content-Type', 'application/json');
          res.setHeader('Cache-Control', 'no-store');
          res.status(400).json({ error: 'invalid_grant', error_description: 'Authorization code has already been used' }).end();
        }
        return false;
      }
      issuedTokensPersisted = true;
      await SecurityAudit.record({
        event: 'token-issued', success: true, clientId: updatedAuthorizedClient.client_id || updatedAuthorizedClient._id,
        userId: updatedAuthorizedClient.user_id, patientId: updatedAuthorizedClient.patient_id, grant: 'authorization_code', req: req
      });
      return true;
    };

    // Build token response per SMART App Launch 2.x / 170.315(g)(10) AUT-PAT-35
    let returnPayload = {
      code: 200,
      data: {
        "access_token": updatedAuthorizedClient.access_token,
        "token_type": "Bearer",
        "scope": effectiveScope,
        "expires_in": get(Meteor, 'settings.private.fhir.tokenTimeout', 86400)
      }
    };

    // refresh_token - required when offline_access scope is granted (must be valid 3+ months)
    if (hasOfflineAccess) {
      returnPayload.data.refresh_token = updatedAuthorizedClient.refresh_token;
    }

    // patient context - required for context-ehr-patient and context-standalone-patient
    if (authorizedClient.patient_id) {
      returnPayload.data.patient = authorizedClient.patient_id;
    }

    // encounter context - required for US Core 6.1.0+ (context-ehr-encounter)
    if (authorizedClient.encounter_id) {
      returnPayload.data.encounter = authorizedClient.encounter_id;
    }

    // DICOM context - ImagingStudy and GridFS file for DICOM viewer apps
    if (authorizedClient.imaging_study_id) {
      returnPayload.data.imagingStudy = authorizedClient.imaging_study_id;
    }
    if (authorizedClient.gridfs_file_id) {
      returnPayload.data.gridfsFileId = authorizedClient.gridfs_file_id;
    }

    // EHR launch context fields
    if (authorizedClient.launch_type === 'ehr') {
      returnPayload.data.need_patient_banner = true;
      returnPayload.data.smart_style_url = Meteor.absoluteUrl() + 'smart-style.json';
    }

    // FHIRcast launch context - hub.url / hub.topic when fhircast/ scopes are granted
    // (FHIRcast STU3 "launch scope" flow; topic follows public.fhircast.topicMode = patientId)
    if (/(^|\s)fhircast\//.test(effectiveScope)) {
      returnPayload.data['hub.url'] = get(Meteor, 'settings.public.fhircast.hubUrl', Meteor.absoluteUrl('api/hub'));
      if (authorizedClient.patient_id) {
        returnPayload.data['hub.topic'] = authorizedClient.patient_id;
      }
      log.debug('FHIRcast launch context added to token response', {
        'hub.url': returnPayload.data['hub.url'],
        'hub.topic': returnPayload.data['hub.topic']
      });
    }

    // id_token - required when openid scope is requested (sso-openid-connect capability)
    if (effectiveScope.includes('openid')) {
      let privateKey = get(Meteor, 'settings.private.x509.privateKey', '');
      if (privateKey) {
        // Normalize line endings - handle both actual CRLF bytes and escaped strings
        // After JSON parsing, \r\n becomes actual CRLF (0x0D 0x0A)
        privateKey = privateKey.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

        let nowInSeconds = Math.floor(Date.now() / 1000);
        let fhirBasePath = get(Meteor, 'settings.private.fhir.fhirPath', 'baseR4');
        let idTokenPayload = {
          iss: Meteor.absoluteUrl() + fhirBasePath,
          sub: authorizedClient.user_id || authorizedClient._id,
          aud: authorizedClient.client_id || authorizedClient._id,
          exp: nowInSeconds + 3600,
          iat: nowInSeconds
        };

        // Add fhirUser claim if patient context is available
        if (authorizedClient.patient_id && effectiveScope.includes('fhirUser')) {
          idTokenPayload.fhirUser = Meteor.absoluteUrl() + fhirBasePath + '/Patient/' + authorizedClient.patient_id;
        }

        try {
          log.debug('Signing id_token with RS256 algorithm...');
          log.debug('id_token payload', { sub: idTokenPayload.sub, iss: idTokenPayload.iss, aud: idTokenPayload.aud });
          returnPayload.data.id_token = tokenSigner.signJwt(idTokenPayload, privateKey, { algorithm: 'RS256' });
          log.debug('id_token signed successfully', { length: returnPayload.data.id_token.length });
        } catch (idTokenError) {
          log.error('Error signing id_token', { error: idTokenError.message, stack: idTokenError.stack, keyPresent: !!privateKey });
        }
      } else {
        log.warn('openid scope requested but no private key configured for id_token signing');
      }
    }


    // Check if this is a JWT-based request (UDAP or SMART asymmetric) vs standard OAuth (Basic auth)
    let client_assertion = get(req.body, 'client_assertion');

    // Handle JWT-based client authentication (UDAP with x5c or SMART asymmetric with kid)
    if(client_assertion){

      let decoded = jwt.decode(client_assertion, { complete: true });

      log.debug('JWT client assertion', { alg: get(decoded, 'header.alg'), kid: get(decoded, 'header.kid'), hasX5c: !!get(decoded, 'header.x5c') });
      if(!decoded){
        if (!res.headersSent){
          res.setHeader('Content-Type', 'application/json');
          log.debug('Response Headers', { headers: res.getHeaders() });
          res.status(400).send(Buffer.from(JSON.stringify({"error": "invalid_request", "description": "client assertion could not be decoded"}))).end();
        }
        return;
      }

      if (!get(decoded, 'header.alg')) {
        Object.assign(returnPayload, { code: 400, data: { "error": "invalid_request", "description": "decoded header did not contain an alg", "udap_testscript_step": "IIB4a1" } });
        if (!res.headersSent){
          res.setHeader('content-type', 'application/json');
          log.debug('Response Headers', { headers: res.getHeaders() });
          res.status(400).send(Buffer.from(JSON.stringify(returnPayload.data))).end();
        }
        return;
      }

      // Check if this is SMART asymmetric (has kid, no x5c) or UDAP (has x5c)
      const hasKid = get(decoded, 'header.kid');
      const hasX5c = get(decoded, 'header.x5c');

      if (hasKid && !hasX5c) {
        // SMART asymmetric client authentication (ONC g(10) 9.21.4)
        // Verify JWT using client's registered JWKS
        log.debug('SMART asymmetric flow', { kid: hasKid });

        const clientId = get(decoded, 'payload.iss') || get(decoded, 'payload.sub');
        if (!clientId) {
          if (!res.headersSent) {
            res.setHeader('Content-Type', 'application/json');
            res.status(400).json({
              error: 'invalid_client',
              error_description: 'client_assertion must contain iss or sub claim'
            }).end();
          }
          return;
        }

        // Look up the client to get their JWKS
        let asymmetricClient = await findRegisteredClient(clientId);

        if (!asymmetricClient) {
          log.error('SMART asymmetric - client not found', { clientId });
          if (!res.headersSent) {
            res.setHeader('Content-Type', 'application/json');
            res.status(401).json({
              error: 'invalid_client',
              error_description: 'Client not registered'
            }).end();
          }
          return;
        }

        // Verify the client_assertion signature against the client's registered
        // key material. CR-1 (2026-07-24): this SMART-asymmetric path and the
        // client_credentials path above now share the hardened helper
        // (server/lib/verifyClientAssertion.js) — one JWKS-resolution path
        // (inline or jwks_uri), one algorithm whitelist. Previously this block
        // passed decoded.header.alg straight into jwt.verify (trusting any
        // claimed alg); the helper pins verification to asymmetric algorithms,
        // so alg:none / HS* downgrade attempts are rejected on BOTH call sites.
        const assertionCheck = await verifyClientAssertionSignature({
          client: asymmetricClient,
          clientAssertion: client_assertion,
          fetchImpl: fetch,
          // jwks_uri is registration-supplied: guarded before it is fetched.
          urlGuardOptions: outboundUrlGuardModule.outboundGuardOptions(get(Meteor, 'settings.private'), process.env)
        });

        if (!assertionCheck.verified) {
          log.error('SMART asymmetric - client assertion rejected', { clientId, reason: assertionCheck.reason });
          if (!res.headersSent) {
            res.setHeader('Content-Type', 'application/json');
            res.status(401).json({
              error: 'invalid_client',
              error_description: 'Client assertion signature verification failed'
            }).end();
          }
          return;
        }

        log.debug('SMART asymmetric - JWT verified successfully');
        if (!(await persistIssuedTokens())) { return; }
        // Success - return token response
        if (!res.headersSent) {
          res.setHeader('Content-Type', 'application/json');
          res.setHeader('Cache-Control', 'no-store');
          res.setHeader('Pragma', 'no-cache');
          res.status(200).send(Buffer.from(JSON.stringify(returnPayload.data))).end();
        }
        return;

      } else if (hasX5c) {
        // UDAP flow - x5c certificate chain present
        log.debug('UDAP flow - x5c present');

        if (!get(decoded, 'payload.jti')) {
          Object.assign(returnPayload, { code: 400, data: { "error": "invalid_request", "description": "decoded payload did not contain an jti", "udap_testscript_step": "IIB4c6" } });
          if (!res.headersSent){
            res.setHeader('Content-Type', 'application/json').status(400).send(Buffer.from(JSON.stringify(returnPayload.data))).end();
          }
          return;
        }
        if (!get(decoded, 'payload.iss')) {
          Object.assign(returnPayload, { code: 400, data: { "error": "invalid_request", "description": "decoded payload did not contain an iss", "udap_testscript_step": "IIB4c1" } });
          delete returnPayload.data.access_token;
          if (!res.headersSent){
            res.setHeader('Content-Type', 'application/json').status(400).send(Buffer.from(JSON.stringify(returnPayload.data))).end();
          }
          return;
        }
        if (!get(decoded, 'payload.sub')) {
          Object.assign(returnPayload, { code: 400, data: { "error": "invalid_request", "description": "decoded payload did not contain an sub", "udap_testscript_step": "IIB4c2" } });
          delete returnPayload.data.access_token;
          if (!res.headersSent){
            res.setHeader('Content-Type', 'application/json').status(400).send(Buffer.from(JSON.stringify(returnPayload.data))).end();
          }
          return;
        }
        if (get(decoded, 'payload.iss') !== get(decoded, 'payload.sub')) {
          Object.assign(returnPayload, { code: 400, data: { "error": "invalid_request", "description": "decoded payload iss did not equal sub", "udap_testscript_step": "IIB4c" } });
          if (!res.headersSent){
            res.setHeader('Content-Type', 'application/json').status(400).send(Buffer.from(JSON.stringify(returnPayload.data))).end();
          }
          return;
        }

        let softwareStatementPem = "-----BEGIN CERTIFICATE-----\r\n";
        softwareStatementPem += formatPEM(get(decoded, 'header.x5c[0]', ''));
        softwareStatementPem += "\r\n-----END CERTIFICATE-----\r\n";

        // The certificate in the assertion's own header proves nothing by
        // itself. It must be the certificate this client registered with, or
        // chain to a trust anchor and name the registered client
        // (server/lib/udapCertificateChain.js). Checked before the signature,
        // and before any token is stored.
        const certificateCheck = udapCertificateChain.validateRegisteredClientCertificate({
          x5c: get(decoded, 'header.x5c'),
          client: authorizedClient,
          anchors: udapTrustAnchors().anchors
        });
        if (!certificateCheck.valid) {
          log.error('UDAP flow - client certificate rejected', { authorizedClientId: authorizedClient._id, reason: certificateCheck.reason });
          if (!res.headersSent){
            res.setHeader('Content-Type', 'application/json');
            res.setHeader('Cache-Control', 'no-store');
            res.status(401).json({ error: 'invalid_client', error_description: 'Client certificate is not trusted for this client' }).end();
          }
          return;
        }
        softwareStatementPem = certificateCheck.certificatePem;

        tokenSigner.verifyJwt(client_assertion, softwareStatementPem, { algorithms: ['RS256'] }, async (error, verifiedJwt) => {
          if (!error) {
            try {
              if (!(await persistIssuedTokens())) { return; }
            } catch (persistError) {
              log.error('UDAP flow - storing the issued tokens failed', { message: persistError.message });
              if (!res.headersSent){
                res.setHeader('Content-Type', 'application/json').status(500).send(Buffer.from(JSON.stringify({ error: 'server_error' }))).end();
              }
              return;
            }
          }
          if (error) {
            Object.assign(returnPayload, { code: 400, data: { "error": "invalid_request", "description": "jwt could not be verified", "udap_testscript_step": "IIB4a3" } });
            if (!res.headersSent){
              log.debug('Response Headers', { headers: res.getHeaders() });
              res.setHeader('Content-Type', 'application/json').status(400).send(Buffer.from(JSON.stringify(returnPayload.data))).end();
            }
          } else {
            // UDAP server success - add required headers per 170.315(g)(10) AUT-PAT-35
            if (!res.headersSent){
              log.debug('Response Headers', { headers: res.getHeaders() });
              res.setHeader('Content-Type', 'application/json');
              res.setHeader('Cache-Control', 'no-store');
              res.setHeader('Pragma', 'no-cache');
              res.status(200).send(Buffer.from(JSON.stringify(returnPayload.data))).end();
            }
          }
        });
        return;

      } else {
        // JWT has neither kid nor x5c - invalid
        Object.assign(returnPayload, { code: 400, data: { "error": "invalid_request", "description": "client_assertion must contain either x5c or kid header" } });
        if (!res.headersSent){
          res.setHeader('Content-Type', 'application/json').status(400).send(Buffer.from(JSON.stringify(returnPayload.data))).end();
        }
        return;
      }
    } else {
      // Standard OAuth/SMART flow (Basic auth or no client_assertion)
      // This handles both non-UDAP servers and UDAP-capable servers with Basic auth clients
      // Required headers per 170.315(g)(10) AUT-PAT-35
      if (!(await persistIssuedTokens())) { return; }
      if (!res.headersSent){
        log.debug('Standard OAuth flow - returning token response');
        log.debug('Response Headers', { headers: res.getHeaders() });
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Pragma', 'no-cache');
        res.status(200).send(Buffer.from(JSON.stringify(returnPayload.data))).end();
      }
    }


  } else {
    // Unknown, expired-and-cleared or already-redeemed code (RFC 6749 5.2).
    // (This branch used to reference a variable that only exists in the
    // other branch, so the caller got an HTML error page.)
    log.warn('No client found with that authorization code');
    if (!res.headersSent){
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Cache-Control', 'no-store');
      res.status(400).json({ error: 'invalid_grant', error_description: 'Authorization code is not valid' }).end();
    }
  }
});


WebApp.handlers.get("/authorizations/manage", async (req, res) => {

  log.info("GET /authorizations/manage");

  saveToInboundTrafficLog(req);

  res.setHeader('Content-type', 'application/json');
  res.setHeader("Access-Control-Allow-Origin", "*");

  res.json({
    "message": 'authenticate'
  });
});


// Who is calling the introspection endpoint (server/lib/introspectionAccess.js):
// a registered client proving itself with its secret (Basic), the holder of an
// active access token (Bearer), or a signed-in admin or sysadmin (Bearer login
// token). Returns null for anyone else.
async function identifyIntrospectionCaller(req) {
  const authorization = get(req, 'headers.authorization', '');

  const basicCredentials = tokenClientAuthentication.parseBasicCredentials(authorization);
  if (basicCredentials) {
    const callingClient = await findRegisteredClient(basicCredentials.clientId);
    if (callingClient && storedSecrets.matches(callingClient, 'client_secret', basicCredentials.clientSecret).match) {
      return { kind: 'client', recordId: callingClient._id };
    }
    return null;
  }

  if (typeof authorization === 'string' && authorization.startsWith('Bearer ')) {
    const bearer = authorization.substring(7).trim();
    if (!bearer) {
      return null;
    }
    const holder = await storedSecrets.findRecordHolding(OAuthClients, 'access_token', bearer);
    if (holder) {
      const active = introspectionAccess.accessTokenIsActive(holder, new Date(), get(Meteor, 'settings.private.fhir.tokenTimeout', 86400));
      return active ? { kind: 'token-holder', recordId: holder._id } : null;
    }
    // Otherwise a Meteor login token: only an administrator may introspect.
    const rpcAuth = await resolveRpcAuth(req);
    if (get(rpcAuth, 'via') === 'loginToken' && get(rpcAuth, 'userId') && await userIsAdminOrSysadmin(rpcAuth.userId)) {
      return { kind: 'admin', userId: rpcAuth.userId };
    }
  }
  return null;
}

// Token Introspection Endpoint (RFC 7662 / ONC g(10) 9.20.2)
// POST /authorizations/introspect - Introspect an access token or refresh token
WebApp.handlers.post("/authorizations/introspect", async (req, res) => {

  log.info("POST /authorizations/introspect");
  if (oauthRateLimited('introspect', req, res)) { return; }

  saveToInboundTrafficLog(req);

  res.setHeader('Content-Type', 'application/json');
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");

  // Get the token from request body
  const token = get(req.body, 'token');
  const tokenTypeHint = get(req.body, 'token_type_hint'); // optional: 'access_token' or 'refresh_token'

  log.debug('Token introspection request', { hasToken: typeof token === 'string' && token.length > 0, tokenTypeHint: typeof tokenTypeHint === 'string' ? tokenTypeHint : undefined });

  // RFC 7662 section 2.1: the caller must authenticate. Without that, anyone
  // holding (or guessing at) a token value could read its scope and patient.
  const introspectionCaller = await identifyIntrospectionCaller(req);
  if (!introspectionCaller) {
    log.warn('Token introspection refused: caller is not authenticated');
    res.setHeader('WWW-Authenticate', 'Basic realm="introspection", Bearer');
    res.status(401).json({ error: 'invalid_client', error_description: 'Introspection requires client credentials, an active access token or an administrator login' }).end();
    return;
  }

  if (!token || typeof token !== 'string') {
    // RFC 7662: If token is missing, return inactive
    log.debug('Token introspection - no token provided, returning inactive');
    res.status(200).json({ active: false }).end();
    return;
  }

  // Look up the token in OAuthClients collection
  // Check both access_token and refresh_token fields
  let client = null;
  let tokenType = null;

  // Try access_token first (or if hinted)
  if (!tokenTypeHint || tokenTypeHint === 'access_token') {
    client = await storedSecrets.findRecordHolding(OAuthClients, 'access_token', token);
    if (client) {
      tokenType = 'access_token';
    }
  }

  // If not found as access_token, try refresh_token
  if (!client && (!tokenTypeHint || tokenTypeHint === 'refresh_token')) {
    client = await storedSecrets.findRecordHolding(OAuthClients, 'refresh_token', token);
    if (client) {
      tokenType = 'refresh_token';
    }
  }

  if (!client) {
    // Token not found - return inactive
    log.debug('Token introspection - token not found, returning inactive');
    res.status(200).json({ active: false }).end();
    return;
  }

  // A caller learns only about tokens that are theirs (an administrator about
  // any); for anything else the answer is the same as for an unknown token.
  if (!introspectionAccess.mayDescribeToken(introspectionCaller, client._id)) {
    log.debug('Token introspection - token does not belong to the caller, returning inactive', { callerKind: introspectionCaller.kind });
    res.status(200).json({ active: false }).end();
    return;
  }

  // Check if token has been revoked
  if (client.revoked_at) {
    log.debug('Token introspection - token has been revoked, returning inactive');
    res.status(200).json({ active: false }).end();
    return;
  }

  // Check if access token has expired (for access_token type)
  if (tokenType === 'access_token' && client.access_token_created_at) {
    const tokenTimeout = get(Meteor, 'settings.private.fhir.tokenTimeout', 86400); // default 24 hours
    const expiresAt = moment(client.access_token_created_at).add(tokenTimeout, 'seconds');
    if (moment().isAfter(expiresAt)) {
      log.debug('Token introspection - access token has expired, returning inactive');
      res.status(200).json({ active: false }).end();
      return;
    }
  }

  // Token is active - build introspection response per RFC 7662
  log.debug('Token introspection - token is active');
  await SecurityAudit.record({ event: 'token-introspected', success: true, clientId: client.client_id || client._id, patientId: client.patient_id, req: req });

  const tokenTimeout = get(Meteor, 'settings.private.fhir.tokenTimeout', 86400);
  const issuedAt = client.access_token_created_at ? Math.floor(new Date(client.access_token_created_at).getTime() / 1000) : null;
  const expiresAt = issuedAt ? issuedAt + tokenTimeout : null;

  const introspectionResponse = {
    active: true,
    scope: clientAccessRules.tokenScope(client),
    client_id: client.client_id || client._id,
    token_type: 'Bearer'
  };

  // Add optional claims if available
  if (expiresAt) {
    introspectionResponse.exp = expiresAt;
  }
  if (issuedAt) {
    introspectionResponse.iat = issuedAt;
  }
  // sub should match the ID token's sub claim (which is user_id)
  if (client.user_id) {
    introspectionResponse.sub = client.user_id;
    introspectionResponse.username = client.user_id;
  }

  // Add launch context parameters (SMART on FHIR)
  // When launch/patient scope is present, include patient claim
  const grantedScope = introspectionResponse.scope || '';
  if (grantedScope.includes('launch/patient') && client.patient_id) {
    introspectionResponse.patient = client.patient_id;
    log.debug('Token introspection - adding patient launch context:', { patient_id: client.patient_id });
  }
  // Include encounter claim if encounter_id is present
  // (matches token response behavior - encounter is included if present, regardless of scope)
  if (client.encounter_id) {
    introspectionResponse.encounter = client.encounter_id;
    log.debug('Token introspection - adding encounter launch context', { encounter_id: client.encounter_id });
  }
  // Include DICOM context if present (ImagingStudy and GridFS file)
  if (client.imaging_study_id) {
    introspectionResponse.imagingStudy = client.imaging_study_id;
    log.debug('Token introspection - adding imagingStudy launch context', { imaging_study_id: client.imaging_study_id });
  }
  if (client.gridfs_file_id) {
    introspectionResponse.gridfsFileId = client.gridfs_file_id;
    log.debug('Token introspection - adding gridfsFileId launch context', { gridfs_file_id: client.gridfs_file_id });
  }

  // Add issuer
  const fhirBasePath = get(Meteor, 'settings.private.fhir.fhirPath', 'baseR4');
  introspectionResponse.iss = Meteor.absoluteUrl() + fhirBasePath;

  log.debug('Token introspection response', { active: introspectionResponse.active, scope: introspectionResponse.scope, client_id: introspectionResponse.client_id, token_type: introspectionResponse.token_type, hasExp: !!introspectionResponse.exp, hasIat: !!introspectionResponse.iat });

  res.status(200).json(introspectionResponse).end();
});


// Token revocation (RFC 7009).
//
// Security review 2026-11-28: this used to be an unauthenticated GET that ran
// OAuthClients.removeAsync(<query params>) — with no params that is
// removeAsync({}), i.e. every registered client deleted by a link prefetch.
// It now follows RFC 7009: POST only, and the caller must present the token
// being revoked (possession of the token is the authorization). It clears the
// tokens on the one matching record — the same shape as
// oauth.revokePatientAuthorization — and never deletes client registrations.
WebApp.handlers.get("/authorizations/revoke", async (req, res) => {
  log.warn('GET /authorizations/revoke refused; revocation requires POST with a token (RFC 7009)');
  saveToInboundTrafficLog(req);
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Allow', 'POST');
  res.status(405).json({ error: 'invalid_request', error_description: 'Use POST with a token parameter (RFC 7009).' }).end();
});

WebApp.handlers.post("/authorizations/revoke", async (req, res) => {

  log.info("POST /authorizations/revoke");
  if (oauthRateLimited('revoke', req, res)) { return; }

  saveToInboundTrafficLog(req);

  res.setHeader('Content-Type', 'application/json');
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");

  const token = get(req, 'body.token');
  const tokenTypeHint = get(req, 'body.token_type_hint');

  if (typeof token !== 'string' || token.length === 0) {
    log.warn('Token revocation refused; no token in request body');
    res.status(400).json({ error: 'invalid_request', error_description: 'token is required' }).end();
    return;
  }

  // The hint is only an optimization (RFC 7009 §2.1): look where it points
  // first, then fall back to the other token type.
  const lookupOrder = (tokenTypeHint === 'refresh_token') ? ['refresh_token', 'access_token'] : ['access_token', 'refresh_token'];

  let client = null;
  for (const field of lookupOrder) {
    client = await storedSecrets.findRecordHolding(OAuthClients, field, token);
    if (client) {
      break;
    }
  }

  if (client) {
    await OAuthClients.updateAsync(
      { _id: client._id },
      {
        $set: { revoked_at: new Date(), revoked_by: 'token-holder' },
        $unset: storedSecrets.removalFields(['access_token', 'refresh_token', 'authorization_code'])
      }
    );
    log.info('Token revoked', { clientRecordId: client._id });
    await SecurityAudit.record({ event: 'token-revoked', success: true, clientId: client.client_id || client._id, patientId: client.patient_id, req: req, description: 'Revoked by the token holder' });
  } else {
    // RFC 7009 §2.2: an unknown token is not an error — respond 200 so the
    // endpoint can't be used to probe for valid tokens.
    log.debug('Token revocation - token not found; responding 200 per RFC 7009');
  }

  res.status(200).json({}).end();
});


WebApp.handlers.get("/oauth/getIdentity", async (req, res) => {

  log.info("GET /oauth/getIdentity");
  if (oauthRateLimited('identity', req, res)) { return; }

  saveToInboundTrafficLog(req);

  res.setHeader('Content-type', 'application/json');
  res.setHeader("Access-Control-Allow-Origin", "*");

  var accessTokenStr = (req.params && req.params.access_token) || (req.query && req.query.access_token);
  if (!accessTokenStr) {
    if (!res.headersSent) {
      res.status(401).json({ error: 'unauthorized', error_description: 'Missing access_token' }).end();
    }
    return;
  }

  var accessToken = await OAuthServerConfig.collections.accessToken.findOneAsync({
    accessToken: accessTokenStr
  });
  if (!accessToken || !accessToken.userId) {
    if (!res.headersSent) {
      res.status(401).json({ error: 'invalid_token' }).end();
    }
    return;
  }

  var user = await Meteor.users.findOneAsync(accessToken.userId);
  if (!user) {
    if (!res.headersSent) {
      res.status(404).json({ error: 'user_not_found' }).end();
    }
    return;
  }

  if (!res.headersSent){
    res.status(200).json({
      id: user._id,
      email: get(user, 'emails[0].address', null)
    }).end();
  }

});


//===========================================================================
// ServerMethods for OAuth (rpc migration)
//
// Canonical names are lowercased to 'oauth.*' (the registry's name grammar
// requires a lowercase first segment); the legacy 'OAuth.*' names stay
// callable as aliases. AUTH: completeWithPatient / createEhrLaunchContext
// bind a patient to an app's authorization, so both require a signed-in
// caller who may act for that patient (requirePatientAuthority below: a
// clinician or administrator for any patient, anyone else only for their own
// record or a ward's). getPatientAuthorizations / revokePatientAuthorization
// require a signed-in caller (the default). In-handler invalid_request /
// invalid_client validation is kept verbatim (no strict schemaObject) so
// OAuth error semantics are unchanged.

// Look a client up by its Mongo _id first, then by its client_id field. The
// two are never OR-matched in one query (a value can be one record's _id and
// another's client_id; see .claude/rules/anti-patterns/id-lookup.md), and only
// a non-empty string is ever used as a query value (anything else, such as a
// Mongo operator object sent as JSON, finds nothing).
async function findRegisteredClient(clientId) {
  if (typeof clientId !== 'string' || clientId.length === 0) {
    return null;
  }
  const byMongoId = await OAuthClients.findOneAsync({ _id: clientId });
  if (byMongoId) {
    return byMongoId;
  }
  return await OAuthClients.findOneAsync({ client_id: clientId });
}

// Refuses unless the signed-in caller may authorize an app for the patient
// whose id is about to be bound (server/lib/patientAuthorizationRules.js).
async function requirePatientAuthority(context, boundPatientId, methodName) {
  const userId = get(context, 'userId');
  const user = userId
    ? await Meteor.users.findOneAsync({ _id: userId }, { fields: { roles: 1, patientId: 1, guardianshipIds: 1 } })
    : null;
  const decision = patientAuthorizationRules.mayAuthorizePatient({
    user: user,
    boundPatientId: boundPatientId,
    hasAdministrativeRole: user ? await userIsAdminOrSysadmin(userId) : false
  });
  if (!decision.allowed) {
    log.warn('patient authorization refused', { method: methodName, userId: userId || null, reason: decision.reason });
    throw new Meteor.Error('not-authorized', 'You may not authorize an application for this patient.');
  }
  return decision;
}

/**
 * oauth.completeWithPatient
 * Complete OAuth authorization with patient selection (for standalone launch with launch/patient scope)
 * Called from OAuthPatientPickerPage after user selects a patient
 */
ServerMethods.define('oauth.completeWithPatient', {
  // Patient/guardian self-service launch: already bound below via
  // requirePatientAuthority (self/guardian/admin), so declare the auth gate only.
  // NOT 'clinician' — that would block a patient's own standalone SMART launch.
  allow: 'authenticated',
  description: 'Complete a standalone SMART launch by binding the selected patient and minting an authorization code',
  aliases: ['OAuth.completeWithPatient'],
  // The patient picker requires a login; the caller must be signed in and
  // may only bind a patient they may act for.
  requireAuth: true,
  phi: true,   // binds patient context into the OAuth client record
  schemaObject: { type: 'object' }   // validated field-by-field below (preserves invalid_request errors)
}, async function(params, context) {
    log.phi('OAuth.completeWithPatient called with params:', params, { action: 'create' });

    const { clientId, patientId, patientFhirId, state, redirectUri, scope, codeChallenge, codeChallengeMethod, sessionDurationMinutes } = params;

    if (!clientId) {
      throw new Meteor.Error('invalid_request', 'Missing client_id');
    }
    if (!patientId && !patientFhirId) {
      throw new Meteor.Error('invalid_request', 'Missing patient ID');
    }
    if (!redirectUri) {
      throw new Meteor.Error('invalid_request', 'Missing redirect_uri');
    }

    // The id bound below is `patientFhirId || patientId`; the caller must be
    // allowed to act for exactly that patient.
    await requirePatientAuthority(context, patientFhirId || patientId, 'oauth.completeWithPatient');

    // Find the OAuth client record
    const client = await findRegisteredClient(clientId);

    if (!client) {
      log.error('OAuth.completeWithPatient - No client found with client_id:', { clientId });
      throw new Meteor.Error('invalid_client', 'No client found with that client_id');
    }

    // Validate redirect_uri matches registered redirects
    if (Array.isArray(client.redirect_uris) && !client.redirect_uris.includes(redirectUri)) {
      log.error('OAuth.completeWithPatient - Redirect URI mismatch', { redirectUri, expected: client.redirect_uris });
      throw new Meteor.Error('invalid_request', 'Redirect URI does not match registered redirects');
    }

    // What the user is approving: the requested scope (or the registered one
    // when none was requested) without system/ scopes, which only the
    // client_credentials grant can give.
    const approvedScope = clientAccessRules.authorizationCodeScope(scope, client.scope);
    if (!approvedScope.ok) {
      log.warn('OAuth.completeWithPatient - only system scopes requested', { clientId });
      throw new Meteor.Error(approvedScope.error, approvedScope.description);
    }
    if (approvedScope.removedSystemScopes) {
      log.warn('OAuth.completeWithPatient - system scopes removed from the approval', { clientId });
    }

    // Generate new authorization code
    const authorizationCode = Random.id();

    // Update client with patient context and authorization code
    const updateFields = {
      authorization_code: authorizationCode,
      // Valid for ten minutes and only with this redirect_uri.
      ...authorizationCodeRules.codeIssueFields(new Date(), redirectUri),
      patient_id: patientFhirId || patientId,  // Use FHIR ID if available
      launch_type: 'standalone',
      requested_scope: approvedScope.scope
    };

    // Store PKCE params if provided
    if (codeChallenge) {
      updateFields.code_challenge = codeChallenge;
      updateFields.code_challenge_method = codeChallengeMethod || 'S256';
    }

    // Store user_id for ownership tracking (token revocation)
    if (context.userId) {
      updateFields.user_id = context.userId;
      // Who created this authorization: they may see and revoke it on My
      // Profile (server/lib/authorizationOwnerRules.js).
      updateFields.authorized_by_user_id = context.userId;
    }

    // Calculate authorization expiration based on session duration (ONC g(10) 9.3.01)
    if (sessionDurationMinutes && sessionDurationMinutes > 0) {
      updateFields.session_duration_minutes = sessionDurationMinutes;
      updateFields.authorization_expires_at = new Date(Date.now() + (sessionDurationMinutes * 60 * 1000));
      log.debug('OAuth.completeWithPatient - Authorization expires at', { authorization_expires_at: updateFields.authorization_expires_at }); // phi-audit: ok
    }

    // The authorization code is stored as a hash and kept out of the log.
    const approvalModifier = storedSecrets.storageModifier(updateFields);
    log.debug('OAuth.completeWithPatient - Updating client', { fields: Object.keys(approvalModifier.$set || {}) });

    await OAuthClients.updateAsync(
      { _id: client._id },
      approvalModifier
    );

    // Build redirect URL with authorization code
    const redirectUrl = new URL(redirectUri);
    redirectUrl.searchParams.set('code', authorizationCode);
    if (state) {
      redirectUrl.searchParams.set('state', state);
    }

    log.debug('OAuth.completeWithPatient - Redirect URL', { redirectUrl: redirectUrl.toString() }); // phi-audit: ok

    return {
      code: authorizationCode,
      state: state,
      redirectUrl: redirectUrl.toString()
    };
});

/**
 * oauth.createEhrLaunchContext
 * Create a launch context for EHR launch (when launching app from within EHR)
 * Returns a launch token that can be passed to the app's launch URL
 */
ServerMethods.define('oauth.createEhrLaunchContext', {
  // Bound below via requirePatientAuthority (self/guardian/admin). Declared as
  // 'authenticated' rather than 'clinician' so a patient/guardian launch for
  // their own record still works; the per-patient authority check is internal.
  allow: 'authenticated',
  description: 'Create an EHR launch context (launch token, patient, encounter, DICOM context) for a registered SMART client',
  aliases: ['OAuth.createEhrLaunchContext'],
  // The caller must be signed in and may only create a launch for a patient
  // they may act for.
  requireAuth: true,
  phi: true,   // resolves patient/encounter context into the launch
  schemaObject: { type: 'object' }   // validated field-by-field below (preserves invalid_request errors)
}, async function(params, context) {
    log.debug('OAuth.createEhrLaunchContext called', { clientId: params && params.clientId, hasPatient: !!(params && (params.patientId || params.patientFhirId)) });

    const { clientId, patientId, patientFhirId, encounterId, encounterStrategy, imagingStudyId, gridfsFileId } = params;

    if (!clientId) {
      throw new Meteor.Error('invalid_request', 'Missing client_id');
    }
    if (!patientId && !patientFhirId) {
      throw new Meteor.Error('invalid_request', 'Missing patient ID');
    }

    // The launch is bound to the patient's FHIR id (resolved from the Mongo
    // _id when only that was given, exactly as below); the caller must be
    // allowed to act for that patient.
    let patientIdToBind = patientFhirId;
    if (!patientIdToBind && patientId) {
      const patientToBind = await Patients.findOneAsync({ _id: patientId }, { fields: { id: 1 } });
      patientIdToBind = get(patientToBind, 'id') || patientId;
    }
    await requirePatientAuthority(context, patientIdToBind, 'oauth.createEhrLaunchContext');

    // Find the OAuth client record
    const client = await findRegisteredClient(clientId);

    if (!client) {
      log.error('OAuth.createEhrLaunchContext - No client found with client_id', { clientId });
      throw new Meteor.Error('invalid_client', 'No client found with that client_id');
    }

    // Resolve the patient's FHIR id. When only the Mongo _id was provided, look the
    // record up by _id and take the FHIR id FROM the found document — ids are never
    // OR-matched across the two namespaces (see rules/anti-patterns/id-lookup.md).
    let resolvedPatientFhirId = patientFhirId;
    if (!resolvedPatientFhirId && patientId) {
      const patientDoc = await Patients.findOneAsync({ _id: patientId });
      if (patientDoc && get(patientDoc, 'id')) {
        resolvedPatientFhirId = get(patientDoc, 'id');
      } else {
        log.warn('OAuth.createEhrLaunchContext - Could not resolve FHIR id from Mongo _id; using given id as-is', { patientId });
        resolvedPatientFhirId = patientId;
      }
    }

    // Generate launch context token
    const launchToken = Random.id();

    // Update client with launch context
    const updateFields = {
      launch_context: launchToken,
      // /oauth/authorize accepts this launch for ten minutes, once
      // (server/lib/authorizeRules.js).
      launch_context_created_at: new Date(),
      launch_type: 'ehr',
      patient_id: resolvedPatientFhirId,
      // Who started this launch: they may see and revoke the resulting
      // authorization on My Profile (server/lib/authorizationOwnerRules.js).
      authorized_by_user_id: context.userId
    };

    // Encounter context for US Core 6.1.0+ compliance (context-ehr-encounter).
    // Strategy: 'explicit' (caller-provided id) | 'current' (in-progress admission,
    // per the pacio-core bed lifecycle, falling back to latest finished) |
    // 'most-recent' (latest by period.start, any status — the default).
    // A missing Encounter never blocks the launch; the context is simply omitted.
    const effectiveStrategy = encounterStrategy || (encounterId ? 'explicit' : 'most-recent');
    const encounterQuery = {
      'subject.reference': {
        $in: ['Patient/' + resolvedPatientFhirId, 'urn:uuid:' + resolvedPatientFhirId]
      }
    };
    const encounterSort = { sort: { 'period.start': -1 } };

    let resolvedEncounter = null;
    let resolvedEncounterId = null;
    if (effectiveStrategy === 'explicit') {
      if (!encounterId) {
        throw new Meteor.Error('invalid_request', 'encounterStrategy is explicit but no encounterId was provided');
      }
      resolvedEncounterId = encounterId;
    } else if (effectiveStrategy === 'current') {
      resolvedEncounter = await Encounters.findOneAsync(
        Object.assign({ status: 'in-progress' }, encounterQuery), encounterSort);
      if (!resolvedEncounter) {
        resolvedEncounter = await Encounters.findOneAsync(
          Object.assign({ status: 'finished' }, encounterQuery), encounterSort);
      }
    } else {
      resolvedEncounter = await Encounters.findOneAsync(encounterQuery, encounterSort);
    }
    if (resolvedEncounter) {
      resolvedEncounterId = get(resolvedEncounter, 'id');
    }

    if (resolvedEncounterId) {
      updateFields.encounter_id = resolvedEncounterId;
      log.debug('OAuth.createEhrLaunchContext - Encounter context resolved', { strategy: effectiveStrategy, encounterId: resolvedEncounterId });
    } else {
      log.warn('OAuth.createEhrLaunchContext - No Encounter found for patient; launching without encounter context', { strategy: effectiveStrategy });
    }

    // Add DICOM context if provided (ImagingStudy and/or GridFS file)
    if (imagingStudyId) {
      updateFields.imaging_study_id = imagingStudyId;
    }
    if (gridfsFileId) {
      updateFields.gridfs_file_id = gridfsFileId;
    }

    // Clear context fields not part of THIS launch — otherwise a previous
    // launch's encounter/imaging context leaks into the new token response
    // (potentially for a different patient).
    const unsetFields = {};
    if (!updateFields.encounter_id) {
      unsetFields.encounter_id = '';
    }
    if (!updateFields.imaging_study_id) {
      unsetFields.imaging_study_id = '';
    }
    if (!updateFields.gridfs_file_id) {
      unsetFields.gridfs_file_id = '';
    }

    log.debug('OAuth.createEhrLaunchContext - Updating client with', { updateFields, clearing: Object.keys(unsetFields) });

    const launchContextModifier = { $set: updateFields };
    if (Object.keys(unsetFields).length > 0) {
      launchContextModifier.$unset = unsetFields;
    }
    await OAuthClients.updateAsync(
      { _id: client._id },
      launchContextModifier
    );

    // Build launch URL
    const fhirBaseUrl = Meteor.absoluteUrl() + get(Meteor, 'settings.private.fhir.fhirPath', 'baseR4');
    const launchUri = client.launch_uri || client.redirect_uris?.[0];

    if (!launchUri) {
      throw new Meteor.Error('invalid_client', 'Client has no launch_uri configured');
    }

    const launchUrl = new URL(launchUri);
    launchUrl.searchParams.set('iss', fhirBaseUrl);
    launchUrl.searchParams.set('launch', launchToken);
    launchUrl.searchParams.set('patient', resolvedPatientFhirId);
    launchUrl.searchParams.set('client_id', client.client_id || client._id);

    if (imagingStudyId) {
      launchUrl.searchParams.set('imagingStudy', imagingStudyId);
    }
    if (gridfsFileId) {
      launchUrl.searchParams.set('gridfsFileId', gridfsFileId);
    }

    log.debug('OAuth.createEhrLaunchContext - Launch URL', { launchUrl: launchUrl.toString() });

    return {
      launchToken: launchToken,
      launchUrl: launchUrl.toString(),
      iss: fhirBaseUrl
    };
});

/**
 * oauth.getPatientAuthorizations
 * Get all active OAuth authorizations for the current user's linked patient
 * Returns sanitized data (no tokens/secrets) for display in My Profile
 * ONC g(10) 9.3.01 - Patient access to authorized applications
 */
ServerMethods.define('oauth.getPatientAuthorizations', {
  // Self-service read: has NO patient-id param — it reads only the signed-in
  // user's OWN linked patient (user.patientId). 'authenticated', not 'clinician'
  // (a clinician gate would break the patient-facing authorizations list).
  allow: 'authenticated',
  description: 'List active OAuth authorizations for the signed-in user\'s linked patient (sanitized, no tokens)',
  aliases: ['OAuth.getPatientAuthorizations'],
  phi: true   // enumerates apps authorized against the user's patient record
}, async function(params, context) {
    // The caller's own authorizations: those for their linked patient, and
    // those they created (server/lib/authorizationOwnerRules.js).
    const user = await Meteor.users.findOneAsync({ _id: context.userId });
    const patientId = get(user, 'patientId');
    const ownerSelector = authorizationOwnerRules.ownerSelector({ userId: context.userId, patientId: patientId });

    if (!ownerSelector) {
      log.debug('OAuth.getPatientAuthorizations - Caller owns no authorizations:', { userId: context.userId });
      return [];
    }

    const authorizations = await OAuthClients.find({
      $and: [
        ownerSelector,
        { $or: storedSecrets.hasValueSelector('access_token').$or }
      ],
      revoked_at: { $exists: false }
    }).fetchAsync();

    log.debug('OAuth.getPatientAuthorizations - Found authorizations for patient:', { count: authorizations.length, patientId });

    // Return sanitized data (no tokens/secrets)
    return authorizations.map(function(auth) {
      return {
        _id: auth._id,
        client_name: auth.client_name || auth.client_id,
        client_id: auth.client_id,
        authorized_at: auth.access_token_created_at || auth.created_at,
        expires_at: auth.authorization_expires_at,
        scope: auth.requested_scope || auth.scope,
        launch_type: auth.launch_type
      };
    });
});

/**
 * oauth.revokePatientAuthorization
 * Revoke an OAuth authorization for the current user's linked patient
 * Verifies ownership before revocation
 * ONC g(10) 9.3.01 - Patient-initiated token revocation within 1 hour
 */
ServerMethods.define('oauth.revokePatientAuthorization', {
  // Self-service revoke: bound below to the caller's OWN linked patient
  // (authorization.patient_id must equal user.patientId). 'authenticated', not
  // 'clinician' — this is the ONC patient-initiated revocation path.
  allow: 'authenticated',
  description: 'Revoke an OAuth authorization owned by the signed-in user\'s linked patient',
  aliases: ['OAuth.revokePatientAuthorization'],
  phi: true,   // revocation is scoped to the user's patient record
  positionalParams: ['authorizationId'],
  schemaObject: {
    type: 'object',
    properties: { authorizationId: { type: 'string' } },
    required: ['authorizationId']
  }
}, async function(params, context) {
    const authorizationId = params.authorizationId;

    const user = await Meteor.users.findOneAsync({ _id: context.userId });
    const patientId = get(user, 'patientId');

    // Find the authorization - use _id only (per CLAUDE.md anti-pattern guidance)
    const authorization = await OAuthClients.findOneAsync({ _id: authorizationId });

    if (!authorization) {
      throw new Meteor.Error('not-found', 'Authorization not found');
    }

    // Verify ownership: the patient the authorization is for, or the person
    // who created it (server/lib/authorizationOwnerRules.js).
    const ownership = authorizationOwnerRules.mayManageAuthorization(authorization, { userId: context.userId, patientId: patientId });
    if (!ownership.allowed) {
      log.error('OAuth.revokePatientAuthorization - Ownership mismatch', { userId: context.userId, authorizationId: authorizationId });
      throw new Meteor.Error('forbidden', 'You can only revoke your own authorizations');
    }

    // Revoke by clearing tokens and marking revocation time
    const result = await OAuthClients.updateAsync(
      { _id: authorizationId },
      {
        $set: {
          revoked_at: new Date(),
          revoked_by: context.userId
        },
        $unset: storedSecrets.removalFields(['access_token', 'refresh_token', 'authorization_code'])
      }
    );

    log.debug('OAuth.revokePatientAuthorization - Revoked auth:', { authorizationId, via: ownership.via });
    await SecurityAudit.record({
      event: 'token-revoked', success: true, clientId: get(authorization, 'client_id') || authorizationId, userId: context.userId,
      patientId: authorization.patient_id, address: context.ip,
      description: ownership.via === 'patient' ? 'Revoked by the patient' : 'Revoked by the user who authorized the app'
    });

    return { success: true, revoked_at: new Date() };
});





log.debug('-----CERT STORE-----');
caStore.listAllCertificates().forEach(function (cert) {
  log.debug('Cert store entry', { signatureOid: get(cert, 'signatureOid') });
});
log.debug('--------------------');

let defaultInteractions = [{
  "code": "read"
}];

let defaultSearchParams = [
  {
    "name": "_id",
    "type": "token",
    "documentation": "_id parameter always supported."
  },
  {
    "name": "identifier",
    "type": "token",
    "documentation": "this should be the medical record number"
  }]


export function formatPEM(pemString) {
  const PEM_STRING_LENGTH = pemString.length, LINE_LENGTH = 64;
  const wrapNeeded = PEM_STRING_LENGTH > LINE_LENGTH;

  if (wrapNeeded) {
    let formattedString = "", wrapIndex = 0;

    for (let i = LINE_LENGTH; i < PEM_STRING_LENGTH; i += LINE_LENGTH) {
      formattedString += pemString.substring(wrapIndex, i) + "\r\n";
      wrapIndex = i;
    }

    formattedString += pemString.substring(wrapIndex, PEM_STRING_LENGTH);
    return formattedString;
  } else {
    return pemString;
  }
}

export function removeTrailingSlash(inputString) {
  return inputString.slice(-1) === "/" ? inputString.slice(0, -1) : inputString;
}

export function parseCertAttributes(certActor) {
  let result = "";
  if (has(certActor, 'attributes') && Array.isArray(certActor.attributes)) {
    certActor.attributes.forEach(function (attribute) {
      result += "  " + attribute["shortName"] + "=" + attribute["value"]
    });
  }
  return result;
}

// export async function fetchCertificate(url, certificateArray = []) {
//   try {
//     const res = await HTTP.get(url);
//     const chunks = [];
//     console.log('fetchCertificate.res', res);

//     res.on('data', chunk => chunks.push(chunk));
//     await new Promise((resolve, reject) => res.on('end', resolve));

//     const bodyBuffer = Buffer.concat(chunks);
//     let shortcutAsn1, intermediateCert;
//     try {
//       shortcutAsn1 = forge.asn1.fromDer(bodyBuffer.toString('binary'));
//     } catch (error) {
//       console.log('shortcutCert.error', error);
//     }

//     try {
//       intermediateCert = forge.pki.certificateFromAsn1(shortcutAsn1);
//       if (intermediateCert) {
//         certificateArray.push(intermediateCert);
//         caStore.addCertificate(intermediateCert);
//       }
//     } catch (error) {
//       console.log('intermediateCert.error', error);
//     }

//     if (intermediateCert && Array.isArray(intermediateCert.extensions)) {
//       for (const extension of intermediateCert.extensions) {
//         if (get(extension, 'name') === "authorityInfoAccess") {
//           const httpIndex = extension.value.toString().indexOf('http');
//           const recursiveLookupUrl = extension.value.toString().substring(httpIndex);
//           const recursiveCerts = await fetchCertificate(recursiveLookupUrl, certificateArray);
//           if (Array.isArray(recursiveCerts)) {
//             recursiveCerts.forEach(cert => certificateArray.push(cert));
//           } else {
//             certificateArray.push(recursiveCerts);
//             caStore.addCertificate(recursiveCerts);
//           }
//         }
//         if (get(extension, 'name') === "cRLDistributionPoints") {
//           const httpRevocationIndex = extension.value.toString().indexOf('http');
//           const intermediateCertRevokationUrl = extension.value.toString().substring(httpRevocationIndex);
//           await fetchRevokationList(intermediateCertRevokationUrl);
//         }
//       }
//     }

//     return uniq(certificateArray);
//   } catch (error) {
//     console.error('fetchCertificate.error', error);
//   }
// }



function checkRevokedSerialNumbersAgainstCerts(revokedSerialNumbers, recursiveCerts, res) {
  log.debug('checkRevokedSerialNumbersAgainstCerts', { revokedCount: Array.isArray(revokedSerialNumbers) ? revokedSerialNumbers.length : 0, certsCount: Array.isArray(recursiveCerts) ? recursiveCerts.length : 0 });
  log.debug('recursiveCerts count', { count: Array.isArray(recursiveCerts) ? recursiveCerts.length : 0 });
  log.debug('---');
  if (Array.isArray(revokedSerialNumbers)) {
    revokedSerialNumbers.forEach((serialNumber) => {
      log.debug('Checking serialNumber', { serialNumber });
      if (Array.isArray(recursiveCerts)) {
        recursiveCerts.forEach((certSerialNumber) => {
          log.debug('Against cert.serialNumber', { certSerialNumber });
          if (crlVerification.serialIsRevoked(certSerialNumber, [serialNumber])) {
            log.warn('REVOKED CERTIFICATE', { certSerialNumber });
            if (!res.headersSent) {
              res.status(400).json({ "error": "unapproved_software_statement", "description": "revoked client certificate", "udap_testscript_step": "IIA3b1b" }).end();
            }
          }
        });
      }
    });
  }
}

// export async function fetchRevokationList(revokationUrl) {
//   try {
//     const res = await HTTP.get(revokationUrl);
//     const chunks = [];
//     res.on('data', chunk => chunks.push(chunk));
//     await new Promise((resolve, reject) => res.on('end', resolve));

//     const bodyBuffer = Buffer.concat(chunks);
//     let revokationAsn1, revokationBuffer, revokationAsn1crl, revokationCrl, revokedSerialNumbers = [];

//     try {
//       revokationAsn1 = forge.asn1.fromDer(bodyBuffer.toString('binary'));
//     } catch (error) {
//       console.log('shortcutCert.error', error);
//     }

//     try {
//       revokationBuffer = new Uint8Array(bodyBuffer).buffer;
//     } catch (error) {
//       console.log('revokationBuffer.error', error);
//     }

//     try {
//       revokationAsn1crl = asn1js.fromBER(revokationBuffer);
//     } catch (error) {
//       console.log('revokationAsn1crl.error', error);
//     }

//     try {
//       revokationCrl = new pkijs.CertificateRevocationList({ schema: revokationAsn1crl.result });
//       if (revokationCrl.revokedCertificates) {
//         for (const { userCertificate } of revokationCrl.revokedCertificates) {
//           revokedSerialNumbers.push(toLower(pvutils.bufferToHexCodes(userCertificate.valueBlock.valueHex)));
//         }
//       }
//     } catch (error) {
//       console.log('revokationCrl.error', error);
//     }

//     return revokedSerialNumbers;
//   } catch (error) {
//     console.error('fetchRevokationList.error', error);
//   }
// }

// Fetch a revocation list and verify its signature against the certificates
// that could have issued it (server/lib/crlVerification.js).
//   { status: 'ok', revokedSerialNumbers, stale }
//   { status: 'unavailable', reason }   the list could not be fetched
//   { status: 'unverified', reason }    fetched, but its signature does not verify
export async function fetchVerifiedRevocationList(revocationListUrl, issuerCertificatePems) {
  let der;
  try {
    const response = await outboundUrlGuardModule.safeFetch(revocationListUrl, { method: 'GET' }, fetch,
      outboundUrlGuardModule.outboundGuardOptions(get(Meteor, 'settings.private'), process.env, 'udapFetchAllowlist'));
    if (!response.ok) {
      return { status: 'unavailable', reason: 'the revocation list address answered ' + response.status };
    }
    der = Buffer.from(await response.arrayBuffer());
  } catch (fetchError) {
    return { status: 'unavailable', reason: fetchError && fetchError.code === 'unsafe-url' ? 'the revocation list address is not allowed' : 'the revocation list could not be fetched' };
  }
  const list = crlVerification.readCrl(der, issuerCertificatePems, new Date());
  if (!list.verified) {
    return { status: 'unverified', reason: list.reason };
  }
  if (list.stale) {
    log.warn('Revocation list is past its nextUpdate; using it anyway', { nextUpdate: list.nextUpdate });
  }
  return { status: 'ok', revokedSerialNumbers: list.revokedSerialNumbers, stale: list.stale };
}

// Superseded by fetchVerifiedRevocationList (this one parses the list without
// verifying its signature). Kept because it is exported; nothing in this
// repository calls it any more.
export async function fetchRevokationList(revokationUrl) {
  // CR-10 (security audit 2026-07-01): revokationUrl originates from a
  // caller-supplied certificate's CRL extension. Block internal / cloud-metadata
  // / private targets before fetching (SSRF).
  const urlCheck = isSafeOutboundUrl(revokationUrl, { allowlist: get(Meteor, 'settings.private.fhir.udapFetchAllowlist', []) });
  if (!urlCheck.safe) {
    log.warn('fetchRevokationList blocked - unsafe URL', { reason: urlCheck.reason });
    return [];
  }

  try {
    // Fetch the revocation list from the URL using meteor/http
    // const res = HTTP.call('GET', revokationUrl, { npmRequestOptions: { encoding: null } });

    let revokedSerialNumbers = [];

    // Redirect hops and the resolved address are checked as well.
    await outboundUrlGuardModule.safeFetch(revokationUrl, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/x-x509-ca-cert'
      }
    }, fetch, outboundUrlGuardModule.outboundGuardOptions(get(Meteor, 'settings.private'), process.env, 'udapFetchAllowlist'))
    .then(response => {
      if (!response.ok) {
        throw new Error(`Failed to fetch ${url}: ${response.statusText}`);
      }
      return response.arrayBuffer(); // Fetch the response as an ArrayBuffer
    })
    .then(async function(revocationBuffer){
      log.debug('-------------------------------------------------------');
      log.debug('revocationBuffer received', { byteLength: revocationBuffer && revocationBuffer.byteLength });

      const bodyBuffer = Buffer.from(revocationBuffer);
      let revokationAsn1, revokationBuffer, revokationAsn1crl, revokationCrl;


      try {
        // Decode the ASN.1 structure from the DER binary data
        revokationAsn1 = forge.asn1.fromDer(bodyBuffer.toString('binary'));
        // console.log('revokationAsn1', revokationAsn1);
      } catch (error) {
        log.error('shortcutCert.error', { error: error && error.message });
      }

      try {
        // Convert the buffer to the required format for ASN.1 parsing
        revokationBuffer = new Uint8Array(bodyBuffer).buffer;
        log.debug('revokationBuffer parsed', { byteLength: revokationBuffer && revokationBuffer.byteLength });
      } catch (error) {
        log.error('revokationBuffer.error', { error: error && error.message });
      }

      try {
        // Parse the ASN.1 data to obtain the Certificate Revocation List (CRL)
        revokationAsn1crl = asn1js.fromBER(revokationBuffer);
        // console.log('revokationAsn1crl', revokationAsn1);
      } catch (error) {
        log.error('revokationAsn1crl.error', { error: error && error.message });
      }

      try {
        // Convert the parsed ASN.1 structure into a PKIjs CertificateRevocationList object
        revokationCrl = new pkijs.CertificateRevocationList({ schema: revokationAsn1crl.result });
        log.debug('revokationCrl parsed', { hasRevokedCertificates: !!(revokationCrl && revokationCrl.revokedCertificates) });

        if (revokationCrl.revokedCertificates) {
          for (const { userCertificate } of revokationCrl.revokedCertificates) {
            // Collect revoked serial numbers in a lowercase hex format
            revokedSerialNumbers.push(toLower(pvutils.bufferToHexCodes(userCertificate.valueBlock.valueHex)));
            log.debug('revokedSerialNumbers accumulated', { count: revokedSerialNumbers.length });
          }
        }
      } catch (error) {
        log.error('revokationCrl.error', { error: error && error.message });
      }

    }).catch((error) => {
      log.error('fetchRevokationList fetch error', { error: error && error.message });
    });







    return revokedSerialNumbers;
  } catch (error) {
    log.error('fetchRevokationList.error', { error: error && error.message });
    return [];  // Return an empty array if there's an error
  }
}

export function certificateIsExpired(validity) {
  return moment() > moment(get(validity, 'notAfter')) || moment() < moment(get(validity, 'notBefore'));
}

export function certificateIsRevoked(serialNumber, revokationList) {
  return crlVerification.serialIsRevoked(serialNumber, revokationList);
}



export function fuzzyMatch(redirect_uris, redirectUri) {
  let fuzzyMatch = false;
  const redirectHostname = new URL(redirectUri).hostname;
  if (Array.isArray(redirect_uris)) {
    redirect_uris.forEach(uri => {
      const uriHostname = new URL(uri).hostname;
      if (uriHostname === redirectHostname) {
        fuzzyMatch = true;
      }
    });
  }
  return fuzzyMatch;
}

export function setRedirectHeader(res, responseType, redirectUri, appState, newAuthorizationCode) {
  if (!responseType) {
    res.setHeader("Location", `${redirectUri}?response_type=unspecified&error=invalid_request&state=${appState}`);
  } else if (responseType !== "code") {
    res.setHeader("Location", `${redirectUri}?response_type=wrong_type&error=invalid_request&state=${appState}`);
  } else {
    res.setHeader("Location", `${redirectUri}?state=${appState}&code=${newAuthorizationCode}`);
  }
}

