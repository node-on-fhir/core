import { get, has } from 'lodash';
import { Meteor } from 'meteor/meteor';
import { Random } from 'meteor/random';
import { WebApp } from "meteor/webapp";

import moment from 'moment';

import LoggerModule from '/imports/lib/Logger.js';
const log = LoggerModule.Logger.for('Metadata');

// Imported directly (not via the Meteor.ServerMethods global) because this
// module is loaded from server/main.js BEFORE server/rpc/rpcSetup.js runs.
import ServerMethods from '/imports/lib/ServerMethods.js';

let fhirPath = get(Meteor, 'settings.private.fhir.fhirPath', 'baseR4');

import jwt from 'jsonwebtoken';
import tokenSigner from '/server/lib/TokenSigner.js';
import jwkSet from '/server/lib/jwkSet.js';
import { listMlDsaPublicJwks } from '/server/lib/mlDsaKeyStore.js';

import forge from 'node-forge';
var pki = forge.pki;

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

// =============================================================================
// ProfileSet Discovery
// Discover ProfileSet exports from packages (similar to DynamicRoutes pattern)
// Supports multiple IGs: US Core, PACIO ADI, specialty profiles, etc.

// Discover ProfileSets from the global Package registry LAZILY (at use time).
// Atmosphere packages register via api.export('ProfileSet'); npm workflow packages
// are registered into Package['<pkg>'] by the generated workflow server-loader
// (see workflows/rspack.workflowParser.js + .claude/rules/fhir/package-registry.md).
// Lazy discovery is required because npm packages register during module load,
// which may run after this module — the CapabilityStatement is built on demand
// (post-startup), by which point every package has registered.
function discoverProfileSets() {
  let discoveredProfileSets = [];
  Object.keys(Package || {}).forEach(function(packageName){
    if(Package[packageName] && Package[packageName].ProfileSet){
      discoveredProfileSets.push(Package[packageName].ProfileSet);
    }
  });
  return discoveredProfileSets;
}

// Helper: Get all profiles for a resource type across all ProfileSets
function getProfilesForResource(resourceType) {
  let profiles = [];
  discoverProfileSets().forEach(function(profileSet){
    if(profileSet.profiles && profileSet.profiles[resourceType]){
      profiles = profiles.concat(profileSet.profiles[resourceType]);
    }
  });
  return profiles;
}

// =============================================================================

const MetadataServerMethods = {
  // The published JWK Set: the classic keys (below) followed by the public
  // ML-DSA keys of every loaded ML-DSA signing key, with no private member
  // (server/lib/jwkSet.js).
  getJwkSet: function(){
    const classic = MetadataServerMethods.getClassicJwkSet();
    return jwkSet.buildJwkSet({
      classicKeys: get(classic, 'keys', []),
      mlDsaPublicJwks: listMlDsaPublicJwks()
    });
  },
  // The RSA signing key (or the keys configured under settings.private.jwk.keys).
  getClassicJwkSet: function(){
    log.debug('getClassicJwkSet()');

    // Check if we have JWK configuration in settings
    let jwkConfig = get(Meteor, 'settings.private.jwk');

    if (jwkConfig && jwkConfig.keys) {
      // If JWK keys are directly configured
      return {
        keys: jwkConfig.keys
      };
    }

    // Generate JWK from X.509 certificate or private key
    let x509privateKeyRaw = get(Meteor, 'settings.private.x509.privateKey');
    let x509publicCertRaw = get(Meteor, 'settings.private.x509.publicCertPem');

    // Convert \r\n escape sequences to actual line breaks
    let x509privateKey = x509privateKeyRaw ? x509privateKeyRaw.replace(/\\r\\n/g, '\n').replace(/\r\n/g, '\n').replace(/\r/g, '\n') : '';
    let x509publicCert = x509publicCertRaw ? x509publicCertRaw.replace(/\\r\\n/g, '\n').replace(/\r\n/g, '\n').replace(/\r/g, '\n') : '';

    let publicKey = null;

    // Try to get public key from certificate first
    if (x509publicCert) {
      try {
        let certPem = x509publicCert
          .replace(/-----BEGIN CERTIFICATE-----/g, '')
          .replace(/-----END CERTIFICATE-----/g, '')
          .replace(/[\r\n]/g, '');

        let certDer = forge.util.decode64(certPem);
        let cert = pki.certificateFromAsn1(forge.asn1.fromDer(certDer));
        publicKey = cert.publicKey;
        log.debug('getClassicJwkSet: Extracted public key from certificate');
      } catch (certError) {
        log.error('Error parsing certificate', { error: certError.message });
      }
    }

    // If no public key from cert, try to derive from private key
    if (!publicKey && x509privateKey) {
      try {
        let privateKeyObj = pki.privateKeyFromPem(x509privateKey);
        // RSA private key contains the public key components (n and e)
        publicKey = {
          n: privateKeyObj.n,
          e: privateKeyObj.e
        };
        log.debug('getClassicJwkSet: Derived public key from private key');
      } catch (keyError) {
        log.error('Error parsing private key', { error: keyError.message });
      }
    }

    if (publicKey && publicKey.n && publicKey.e) {
      try {
        // Convert RSA public key components to base64url format
        let nHex = publicKey.n.toString(16);
        let eHex = publicKey.e.toString(16);

        // Ensure even number of hex digits
        if (nHex.length % 2 !== 0) nHex = '0' + nHex;
        if (eHex.length % 2 !== 0) eHex = '0' + eHex;

        // Convert to base64url using Node.js Buffer
        let nBuffer = Buffer.from(nHex, 'hex');
        let eBuffer = Buffer.from(eHex, 'hex');

        // Base64url encode (base64 with URL-safe characters and no padding)
        let nBase64url = nBuffer.toString('base64')
          .replace(/\+/g, '-')
          .replace(/\//g, '_')
          .replace(/=/g, '');

        let eBase64url = eBuffer.toString('base64')
          .replace(/\+/g, '-')
          .replace(/\//g, '_')
          .replace(/=/g, '');

        let jwk = {
          kty: "RSA",
          use: "sig",
          kid: get(Meteor, 'settings.private.jwk.keyId', 'honeycomb-signing-key-001'),
          alg: "RS256",
          n: nBase64url,
          e: eBase64url
        };

        log.debug('getClassicJwkSet: Generated JWK successfully');
        return {
          keys: [jwk]
        };
      } catch (error) {
        log.error('Error converting to JWK', { error: error && error.message });
      }
    } else {
      log.warn('getClassicJwkSet: No x509.privateKey or x509.publicCertPem configured in settings');
    }

    // Return empty key set if no keys available
    return {
      keys: []
    };
  },
  getCapabilityStatement: function(){
    log.debug('getCapabilityStatement()');

    var CapabilityStatement = {
      "resourceType": "CapabilityStatement",
      "url": Meteor.absoluteUrl() + get(Meteor, 'settings.private.fhir.fhirPath'),
      "name": get(Meteor, 'settings.public.title'),
      "version": get(Meteor, 'settings.public.appVersion', "0.1.0"),
      "status": "draft",
      "experimental": true,
      "publisher": "Example Publisher", // QWERTY - Removed Publisher
      "kind": "capability",
      "date": new Date(),
      "contact": get(Meteor, 'settings.public.contact'),
      "instantiates": [
        "http://hl7.org/fhir/uv/bulkdata/CapabilityStatement/bulk-data"
      ],
      "software": {
        "version" : "6.1.0",
        "name" : "Vault Server",
        "releaseDate" : new Date()
      },
      "fhirVersion": get(Meteor, 'settings.public.fhirVersion', '4.0.1'),
      "format": [
        "json"
      ],
      "rest": [{
          "mode": "server",
          "resource": []
      }]
    };

    // let oAuthServerRunning = false;
    // if(oAuthServerRunning){
    //   CapabilityStatement.security = {
    //     "service": [],
    //   };
    // }


    if(get(Meteor, 'settings.private.fhir.disableSmartOnFhir') !== true){
      CapabilityStatement.rest[0].security = {
        "service": [],
        "extension": []
      };
      CapabilityStatement.rest[0].security.service.push({
        "coding": [
          {
            "system": "http://terminology.hl7.org/CodeSystem/restful-security-service",
            "code": "SMART-on-FHIR"
          }
        ],
        "text": "OAuth2 using SMART-on-FHIR profile (see http://docs.smarthealthit.org)"
      }, {
        "coding" : [
          {
            "system" : "http://fhir.udap.org/CodeSystem/capability-rest-security-service",
            "code" : "UDAP"
          }
        ],
        "text" : "OAuth 2 using UDAP profile (see http://www.udap.org)"
      })

      CapabilityStatement.rest[0].security.extension.push({
        "extension": [
          {
            "url": "token",
            "valueUri": Meteor.absoluteUrl() + get(Meteor, 'settings.private.fhir.security.tokenEndpoint', "oauth/token")
          },
          {
            "url": "authorize",
            "valueUri": Meteor.absoluteUrl() + get(Meteor, 'settings.private.fhir.security.authorizationEndpoint', "oauth/authorize")
          },
          {
            "url": "register",
            "valueUri": Meteor.absoluteUrl() + get(Meteor, 'settings.private.fhir.security.registrationEndpoint', "oauth/registration")
          },
          {
            "url": "manage",
            "valueUri": Meteor.absoluteUrl() + get(Meteor, 'settings.private.fhir.security.manageEndpoint', "authorizations/manage")
          },
          {
            "url": "introspect",
            "valueUri": Meteor.absoluteUrl() + get(Meteor, 'settings.private.fhir.security.introspectEndpoint', "authorizations/introspect")
          },
          {
            "url": "revoke",
            "valueUri": Meteor.absoluteUrl() + get(Meteor, 'settings.private.fhir.security.revokeEndpoint', "authorizations/revoke")
          }
        ],
        "url": "http://fhir-registry.smarthealthit.org/StructureDefinition/oauth-uris"
      })
    }

    if (has(Meteor, 'settings.private.fhir.rest')) {
      Object.keys(Meteor.settings.private.fhir.rest).forEach(function(key){
        let newResourceStatement = {
          "type": key,
          "interaction": defaultInteractions,
          // "versioning": "no-version"
          // "readHistory": false,
          // "updateCreate": false,
          // "conditionalCreate": false,
          // "conditionalUpdate": false,
          // "conditionalDelete": "not-supported"
          // "searchParam": defaultSearchParams
        }

        if (Array.isArray(Meteor.settings.private.fhir.rest[key].operations)) {
          newResourceStatement.operation = [];
          Meteor.settings.private.fhir.rest[key].operations.forEach(function(op){
            newResourceStatement.operation.push(op);
          });
        }

        if (Array.isArray(Meteor.settings.private.fhir.rest[key].interactions)) {
          newResourceStatement.interaction = [];
          Meteor.settings.private.fhir.rest[key].interactions.forEach(function(item){
            // Normalize interaction codes to FHIR R4 TypeRestfulInteraction
            // Settings can use either DSTU2 ("search") or R4 ("search-type")
            // CapabilityStatement always outputs R4-compliant codes
            // Valid R4 codes: read, vread, update, patch, delete, create, search-type, history-instance, history-type
            let interactionCode = item;
            if (item === 'search') {
              interactionCode = 'search-type';
            } else if (item === 'history') {
              interactionCode = 'history-instance';
            }
            newResourceStatement.interaction.push({
              "code": interactionCode
            })
            newResourceStatement.versioning = get(Meteor, 'settings.private.fhir.rest[' + key + '].versioning', "no-version")
          })
        }

        // Add supportedProfile from all discovered ProfileSets (US Core, PACIO, etc.)
        let resourceProfiles = getProfilesForResource(key);
        if (resourceProfiles.length > 0) {
          newResourceStatement.supportedProfile = resourceProfiles;
        }

        // Add searchParam declarations for resources that support search
        // This is required for ONC (g)(10) certification test 12.50.01 (Screening and Assessments)
        if (key === 'Observation') {
          newResourceStatement.searchParam = [
            {
              "name": "patient",
              "type": "reference",
              "documentation": "The subject that the observation is about (if patient)"
            },
            {
              "name": "category",
              "type": "token",
              "documentation": "The classification of the type of observation"
            },
            {
              "name": "code",
              "type": "token",
              "documentation": "The code of the observation type"
            },
            {
              "name": "date",
              "type": "date",
              "documentation": "Obtained date/time. If the obtained element is a period, a date that falls in the period"
            },
            {
              "name": "status",
              "type": "token",
              "documentation": "The status of the observation"
            }
          ];
        } else if (key === 'Condition') {
          newResourceStatement.searchParam = [
            {
              "name": "patient",
              "type": "reference",
              "documentation": "Who has the condition?"
            },
            {
              "name": "category",
              "type": "token",
              "documentation": "The category of the condition"
            },
            {
              "name": "clinical-status",
              "type": "token",
              "documentation": "The clinical status of the condition"
            },
            {
              "name": "code",
              "type": "token",
              "documentation": "Code for the condition"
            },
            {
              "name": "onset-date",
              "type": "date",
              "documentation": "Date related onsets (dateTime and Period)"
            }
          ];
        }

        CapabilityStatement.rest[0].resource.push(newResourceStatement);
      })
    }

    if(get(Meteor, 'settings.private.fhir')){
      if (Array.isArray(Meteor.settings.private.fhir.systemOperations)) {
        CapabilityStatement.rest[0].operation = [];
        Meteor.settings.private.fhir.systemOperations.forEach(function(op){
          CapabilityStatement.rest[0].operation.push(op);
        });
      }
    }

    // =============================================================================
    // BULK DATA EXPORT SUPPORT
    // =============================================================================
    // This section adds Group resource with $export operation to comply with:
    // - FHIR Bulk Data Access IG (http://hl7.org/fhir/uv/bulkdata/)
    // - ONC 21st Century Cures Act certification requirements (170.315(g)(10))
    //
    // OPEN QUESTIONS / TODO:
    // 1. Settings Configuration: Should bulk data be toggle-able via settings file?
    //    e.g., Meteor.settings.private.fhir.enableBulkData: true
    //
    // 2. Getting Started: Should this be documented in a Getting Started guide?
    //    Users need to understand Group/$export workflow.
    //
    // 3. Group Auto-Selection: Should we auto-select Group resource in UI?
    //    Or require explicit patient group membership management?
    //
    // 4. Additional Endpoints Required:
    //    - POST/GET Group/[id]/$export (kick off export)
    //    - GET [polling location] (check export status)
    //    - GET [file location] (download NDJSON files)
    //    - DELETE [polling location] (cancel export)
    //
    // 5. Dynamic Groups: Can we dynamically generate Groups like Provenance?
    //    e.g., virtual groups based on Condition, Location, Practitioner, etc.
    //    Similar pattern to how Provenance is auto-generated for audit trail.
    //
    // 6. Patient Export: Also support Patient/$export for all patients?
    //
    // Reference: http://hl7.org/fhir/uv/bulkdata/OperationDefinition/group-export
    // =============================================================================

    // Add Group resource with $export operation for Bulk Data IG compliance
    // Check if Group is already declared, if not add it
    let groupResourceExists = CapabilityStatement.rest[0].resource.some(function(r){
      return r.type === 'Group';
    });

    if (!groupResourceExists) {
      CapabilityStatement.rest[0].resource.push({
        "type": "Group",
        "interaction": [
          { "code": "read" },
          { "code": "search-type" }
        ],
        "versioning": "no-version",
        "operation": [
          {
            "name": "export",
            "definition": "http://hl7.org/fhir/uv/bulkdata/OperationDefinition/group-export"
          }
        ]
      });
    } else {
      // Group exists but may not have the $export operation - add it if missing
      let groupResource = CapabilityStatement.rest[0].resource.find(function(r){
        return r.type === 'Group';
      });
      if (!groupResource.operation) {
        groupResource.operation = [];
      }
      let hasExportOp = groupResource.operation.some(function(op){
        return op.name === 'export';
      });
      if (!hasExportOp) {
        groupResource.operation.push({
          "name": "export",
          "definition": "http://hl7.org/fhir/uv/bulkdata/OperationDefinition/group-export"
        });
      }
    }

    // =============================================================================
    // Patient/$ehi-export Operation (EHIgnite Challenge)
    // =============================================================================

    // Add $ehi-export operation to Patient resource in CapabilityStatement
    let patientResourceExists = CapabilityStatement.rest[0].resource.some(function(r){
      return r.type === 'Patient';
    });

    if (patientResourceExists) {
      let patientResource = CapabilityStatement.rest[0].resource.find(function(r){
        return r.type === 'Patient';
      });
      if (!patientResource.operation) {
        patientResource.operation = [];
      }
      let hasEhiExportOp = patientResource.operation.some(function(op){
        return op.name === 'ehi-export';
      });
      if (!hasEhiExportOp) {
        patientResource.operation.push({
          "name": "ehi-export",
          "definition": Meteor.absoluteUrl() + fhirPath + "/OperationDefinition/patient-ehi-export",
          "documentation": "Export all electronic health information for a single patient (EHIgnite Challenge). Returns NDJSON files via the Bulk Data pattern (202 Accepted + Content-Location polling)."
        });
      }
    }

    return CapabilityStatement;
  },
  getWellKnownSmartConfiguration: function(){
    log.debug('getWellKnownSmartConfiguration()');

    return {
      // Required endpoints per 170.315(g)(10)
      // Issuer must match the FHIR base URL per SMART App Launch 2.0
      "issuer": Meteor.absoluteUrl() + fhirPath,
      "authorization_endpoint": Meteor.absoluteUrl() + get(Meteor, 'settings.private.fhir.security.authorizationEndpoint', "oauth/authorize"),
      "token_endpoint": Meteor.absoluteUrl() + get(Meteor, 'settings.private.fhir.security.tokenEndpoint', "oauth/token"),
      "jwks_uri": Meteor.absoluteUrl() + ".well-known/jwks.json",

      // Full g(10) required capabilities per AUT-PAT-25
      "capabilities": [
        "launch-ehr",
        "launch-standalone",
        "authorize-post",
        "client-public",
        "client-confidential-symmetric",
        "client-confidential-asymmetric",
        "sso-openid-connect",
        "context-banner",
        "context-style",
        "context-ehr-patient",
        "context-ehr-encounter",
        "context-standalone-patient",
        "permission-offline",
        "permission-patient",
        "permission-user",
        "permission-v1",
        "permission-v2"
      ],

      // Required grant types per 170.315(g)(10)
      "grant_types_supported": [
        "authorization_code",
        "client_credentials"
      ],

      // Required code challenge methods - S256 only, NO plain
      "code_challenge_methods_supported": [
        "S256"
      ],

      "response_types_supported": [
        "code"
      ],

      // Supported scopes
      "scopes_supported": [
        "openid",
        "fhirUser",
        "launch",
        "launch/patient",
        "launch/encounter",
        "offline_access",
        "patient/*.read",
        "patient/*.rs",
        "user/*.read",
        "user/*.rs",
        "system/*.read",
        "system/*.rs"
      ],

      // Optional but useful endpoints
      "management_endpoint": Meteor.absoluteUrl() + get(Meteor, 'settings.private.fhir.security.manageEndpoint', "authorizations/manage"),
      "introspection_endpoint": Meteor.absoluteUrl() + get(Meteor, 'settings.private.fhir.security.introspectEndpoint', "authorizations/introspect"),
      "registration_endpoint": Meteor.absoluteUrl() + get(Meteor, 'settings.private.fhir.security.registrationEndpoint', "oauth/registration"),
      "revocation_endpoint": Meteor.absoluteUrl() + get(Meteor, 'settings.private.fhir.security.revokeEndpoint', "authorizations/revoke")
    };
  },
  getWellKnownOpenIdConfiguration: function(){
    log.debug('getWellKnownOpenIdConfiguration()');

    return {
      // Required per § 170.215(e)(1) and OpenID Connect Discovery 1.0
      "issuer": Meteor.absoluteUrl() + fhirPath,
      "authorization_endpoint": Meteor.absoluteUrl() + get(Meteor, 'settings.private.fhir.security.authorizationEndpoint', "oauth/authorize"),
      "token_endpoint": Meteor.absoluteUrl() + get(Meteor, 'settings.private.fhir.security.tokenEndpoint', "oauth/token"),
      "jwks_uri": Meteor.absoluteUrl() + ".well-known/jwks.json",

      // Required OpenID Connect claims
      "response_types_supported": ["code"],
      "subject_types_supported": ["public"],
      "id_token_signing_alg_values_supported": ["RS256"],

      // SMART on FHIR specific
      "scopes_supported": [
        "openid",
        "fhirUser",
        "profile",
        "launch",
        "launch/patient",
        "offline_access"
      ],

      // Token endpoint auth methods
      "token_endpoint_auth_methods_supported": [
        "client_secret_basic",
        "client_secret_post",
        "private_key_jwt"
      ],

      // Claims supported
      "claims_supported": [
        "sub",
        "iss",
        "fhirUser"
      ]
    };
  },
  getWellKnownUdapConfiguration: function(){
    let response = {
      "resourceType": "UdapMetadata",
      "x5c": [],
      "udap_versions_supported": ["1"],
      // No client certifications are understood or required by this server.
      // (These used to advertise a placeholder URL as REQUIRED, which told
      // conforming clients to present a certification that does not exist.)
      "udap_certifications_supported": [],
      "udap_certifications_required": [],
      "grant_types_supported": ["authorization_code", "refresh_token",  "client_credentials"],
      "scopes_supported": ["openid", "launch/patient"],
      "authz_endpoint": Meteor.absoluteUrl() + get(Meteor, 'settings.private.fhir.security.authorization_endpoint', "oauth/authorize"),
      "authorization": Meteor.absoluteUrl() + get(Meteor, 'settings.private.fhir.security.authorization_endpoint', "oauth/authorize"),
      "authz": Meteor.absoluteUrl() + get(Meteor, 'settings.private.fhir.security.authorization_endpoint', "oauth/authorize"),
      "authorization_endpoint": Meteor.absoluteUrl() + get(Meteor, 'settings.private.fhir.security.authorization_endpoint', "oauth/authorize"),
      "token": Meteor.absoluteUrl() + get(Meteor, 'settings.private.fhir.security.tokenEndpoint', "oauth/token"),
      "token_endpoint": Meteor.absoluteUrl() + get(Meteor, 'settings.private.fhir.security.tokenEndpoint', "oauth/token"),
      "token_endpoint_auth_methods_supported": ["private_key_jwt"],
      "token_endpoint_auth_signing_alg_values_supported": ["RS256", "ES384"],
      "registration": Meteor.absoluteUrl() + get(Meteor, 'settings.private.fhir.security.registrationEndpoint', "oauth/registration"),
      "registration_endpoint": Meteor.absoluteUrl() + get(Meteor, 'settings.private.fhir.security.registrationEndpoint', "oauth/registration"),
      "registration_endpoint_jwt_signing_alg_values_supported": ["RS256", "ES384"],
      "signed_metadata": null,
      "udap_profiles_supported": ["udap_authz", "udap_dcr"],
      "udap_authorization_extensions_supported": [],
      "udap_authorization_extensions_required": [],
      "signed_endpoints": []
    }

    let fhirRestEndpoints = get(Meteor, 'settings.private.fhir.rest');
    if(fhirRestEndpoints){
      Object.keys(fhirRestEndpoints).forEach(function(key){
        let resourceConfig = fhirRestEndpoints[key];

        // Get scope types (default to ["system"] for backward compatibility)
        let scopeTypes = get(resourceConfig, 'scopes', ['system']);
        let enableWrite = get(resourceConfig, 'write', false);

        // Generate scopes for each type
        scopeTypes.forEach(function(scopeType){
          response.scopes_supported.push(scopeType + "/" + key + ".read");
          if(enableWrite){
            response.scopes_supported.push(scopeType + "/" + key + ".write");
          }
        });
      })
    }

    // Get x509 credentials from settings
    let privateKey = get(Meteor, 'settings.private.x509.privateKey', '');
    let x509publicCert = get(Meteor, 'settings.private.x509.publicCertPem', '');
    log.debug('UDAP x509 credential status', { x509publicCert: x509publicCert ? 'present' : 'missing', privateKey: privateKey ? 'present' : 'missing' });

    // Add certificate to x5c array (must be pure base64, no PEM headers/newlines per UDAP spec)
    if (x509publicCert) {
      let x5cCleaned = x509publicCert
        .replace(/\\r\\n/g, '\n')
        .replace(/\r\n/g, '\n')
        .replace(/-----BEGIN CERTIFICATE-----/g, '')
        .replace(/-----END CERTIFICATE-----/g, '')
        .replace(/[\r\n]/g, '')
        .trim();
      response.x5c.push(x5cCleaned);
    }

    // Sign the metadata JWT if private key is available
    if (privateKey) {
      // Normalize line endings
      privateKey = privateKey.replace(/\\r\\n/g, '\n').replace(/\r\n/g, '\n').replace(/\r/g, '\n');

      // Build the metadata to sign (per UDAP spec)
      let metadataToSign = {
        "iss": Meteor.absoluteUrl() + fhirPath,
        "sub": Meteor.absoluteUrl() + fhirPath,
        "exp": moment().add(1, 'year').unix(),
        "iat": moment().unix(),
        "jti": Random.id(),
        "authorization_endpoint": Meteor.absoluteUrl() + get(Meteor, 'settings.private.fhir.security.authorization_endpoint', "oauth/authorize"),
        "token_endpoint": Meteor.absoluteUrl() + get(Meteor, 'settings.private.fhir.security.tokenEndpoint', "oauth/token"),
        "registration_endpoint": Meteor.absoluteUrl() + get(Meteor, 'settings.private.fhir.security.registrationEndpoint', "oauth/registration")
      };

      // Get x5c value (base64 DER certificate without PEM headers)
      let x5cValue = '';
      if (x509publicCert) {
        x5cValue = x509publicCert
          .replace(/\\r\\n/g, '\n')
          .replace(/\r\n/g, '\n')
          .replace('-----BEGIN CERTIFICATE-----', '')
          .replace('-----END CERTIFICATE-----', '')
          .replace(/\n/g, '')
          .trim();
      }

      try {
        response.signed_metadata = tokenSigner.signJwt(metadataToSign, privateKey, {
          algorithm: 'RS256',
          header: {
            alg: 'RS256',
            x5c: x5cValue ? [x5cValue] : undefined
          }
        });
        log.debug('UDAP signed_metadata generated successfully');
      } catch (error) {
        log.error('Error signing UDAP metadata', { error: error.message });
        response.signed_metadata = null;
      }
    } else {
      log.warn('UDAP: No private key configured, signed_metadata will be null');
    }

    return response;
  }
}

// ServerMethods registry — bodies stay in MetadataServerMethods (the WebApp
// HTTP handlers below call them directly). All five are requireAuth: false BY
// DESIGN: they return the same conformance/discovery documents already served
// unauthenticated at /metadata and the /.well-known/* endpoints (nothing
// secret; method SCHEMAS and capability metadata are public by spec).

ServerMethods.define('metadata.getJwkSet', {
  description: 'Return the server JSON Web Key Set (public signing keys)',
  aliases: ['getJwkSet'],
  requireAuth: false   // public by design — same payload as /.well-known/jwks.json
}, async function(){
  return MetadataServerMethods.getJwkSet();
});

ServerMethods.define('metadata.getCapabilityStatement', {
  description: 'Return the FHIR CapabilityStatement for this server',
  aliases: ['getCapabilityStatement'],
  requireAuth: false   // public by design — same payload as /metadata
}, async function(){
  return MetadataServerMethods.getCapabilityStatement();
});

ServerMethods.define('metadata.getSmartConfiguration', {
  description: 'Return the SMART on FHIR well-known configuration document',
  aliases: ['getWellKnownSmartConfiguration'],
  requireAuth: false   // public by design — same payload as /.well-known/smart-configuration
}, async function(){
  return MetadataServerMethods.getWellKnownSmartConfiguration();
});

ServerMethods.define('metadata.getOpenIdConfiguration', {
  description: 'Return the OpenID Connect discovery configuration document',
  aliases: ['getWellKnownOpenIdConfiguration'],
  requireAuth: false   // public by design — same payload as /.well-known/openid-configuration
}, async function(){
  return MetadataServerMethods.getWellKnownOpenIdConfiguration();
});

ServerMethods.define('metadata.getUdapConfiguration', {
  description: 'Return the UDAP well-known metadata document (signed when keys are configured)',
  aliases: ['getWellKnownUdapConfiguration'],
  requireAuth: false   // public by design — same payload as /.well-known/udap
}, async function(){
  return MetadataServerMethods.getWellKnownUdapConfiguration();
});


WebApp.handlers.get("/" + fhirPath + "/metadata", async (req, res) => {

    log.debug('GET ' + fhirPath + '/metadata');

    res.setHeader('Content-type', 'application/json');
    res.setHeader("Access-Control-Allow-Origin", "*");

    let returnPayload = MetadataServerMethods.getCapabilityStatement()
    log.trace('metadata return payload', { payload: returnPayload });

  res.json(returnPayload);
});

WebApp.handlers.get("/metadata", async (req, res) => {

  log.debug('GET /metadata');

  res.setHeader('Content-type', 'application/json');
  res.setHeader("Access-Control-Allow-Origin", "*");

  let returnPayload = MetadataServerMethods.getCapabilityStatement()
  log.trace('metadata return payload', { payload: returnPayload });

res.json(returnPayload);
});


WebApp.handlers.get( "/.well-known/smart-configuration", async (req, res) => {

  log.debug('GET /.well-known/smart-configuration');

  res.setHeader('Content-type', 'application/json');
  res.setHeader("Access-Control-Allow-Origin", "*");

  let returnPayload = MetadataServerMethods.getWellKnownSmartConfiguration()
  log.trace('smart-configuration return payload', { payload: returnPayload });

  res.json(returnPayload);
});

// Also serve at FHIR base URL per SMART App Launch spec
WebApp.handlers.get("/" + fhirPath + "/.well-known/smart-configuration", async (req, res) => {

  log.debug('GET /' + fhirPath + '/.well-known/smart-configuration');

  res.setHeader('Content-type', 'application/json');
  res.setHeader("Access-Control-Allow-Origin", "*");

  let returnPayload = MetadataServerMethods.getWellKnownSmartConfiguration()
  log.trace('smart-configuration return payload', { payload: returnPayload });

  res.json(returnPayload);
});

WebApp.handlers.get("/" + fhirPath + "/.well-known/udap", async (req, res) => {

  log.debug('GET /' + fhirPath + '/.well-known/udap');

  res.setHeader('Content-type', 'application/json');
  res.setHeader("Access-Control-Allow-Origin", "*");

  let returnPayload = MetadataServerMethods.getWellKnownUdapConfiguration()
  log.trace('udap return payload', { payload: returnPayload });

  res.json(returnPayload);
});

WebApp.handlers.get("/.well-known/udap", async (req, res) => {

  log.debug('GET /.well-known/udap');

  res.setHeader('Content-type', 'application/json');
  res.setHeader("Access-Control-Allow-Origin", "*");

  let returnPayload = MetadataServerMethods.getWellKnownUdapConfiguration()
  log.trace('udap return payload', { payload: returnPayload });

  res.json(returnPayload);
});

// JWK Set endpoint for Epic SMART v2
// Available at both base route and FHIR path route
WebApp.handlers.get("/.well-known/jwks.json", async (req, res) => {

  log.debug('GET /.well-known/jwks.json');

  res.setHeader('Content-type', 'application/json');
  res.setHeader("Access-Control-Allow-Origin", "*");

  let returnPayload = MetadataServerMethods.getJwkSet()
  log.trace('JWK Set return payload', { keyCount: returnPayload && returnPayload.keys && returnPayload.keys.length });

  res.json(returnPayload);
});

// Also expose at FHIR base path for spec compliance
WebApp.handlers.get("/" + fhirPath + "/.well-known/jwks.json", async (req, res) => {

  log.debug('GET /' + fhirPath + '/.well-known/jwks.json');

  res.setHeader('Content-type', 'application/json');
  res.setHeader("Access-Control-Allow-Origin", "*");

  let returnPayload = MetadataServerMethods.getJwkSet()
  log.trace('JWK Set return payload', { keyCount: returnPayload && returnPayload.keys && returnPayload.keys.length });

  res.json(returnPayload);
});

// OpenID Connect Discovery endpoint per § 170.215(e)(1)
// Available at both base route and FHIR path route
WebApp.handlers.get("/.well-known/openid-configuration", async (req, res) => {

  log.debug('GET /.well-known/openid-configuration');

  res.setHeader('Content-type', 'application/json');
  res.setHeader("Access-Control-Allow-Origin", "*");

  let returnPayload = MetadataServerMethods.getWellKnownOpenIdConfiguration()
  log.trace('openid-configuration return payload', { payload: returnPayload });

  res.json(returnPayload);
});

// Also expose at FHIR base path for spec compliance
WebApp.handlers.get("/" + fhirPath + "/.well-known/openid-configuration", async (req, res) => {

  log.debug('GET /' + fhirPath + '/.well-known/openid-configuration');

  res.setHeader('Content-type', 'application/json');
  res.setHeader("Access-Control-Allow-Origin", "*");

  let returnPayload = MetadataServerMethods.getWellKnownOpenIdConfiguration()
  log.trace('openid-configuration return payload', { payload: returnPayload });

  res.json(returnPayload);
});

// SMART Style endpoint per SMART App Launch spec
// Returns styling information that apps can use to match EHR look-and-feel
// https://build.fhir.org/ig/HL7/smart-app-launch/scopes-and-launch-context.html#styling
function getSmartStyle() {
  return {
    color_background: "#edeae3",
    color_error: "#9e2d2d",
    color_highlight: "#69b5ce",
    color_modal_backdrop: "",
    color_success: "#498e49",
    color_text: "#303030",
    dim_border_radius: "6px",
    dim_font_size: "13px",
    dim_spacing_size: "20px",
    font_family_body: "Georgia, Times, 'Times New Roman', serif",
    font_family_heading: "'HelveticaNeue-Light', Helvetica, Arial, 'Lucida Grande', sans-serif"
  };
}

WebApp.handlers.get("/smart-style.json", async (req, res) => {

  log.debug('GET /smart-style.json');

  res.setHeader('Content-Type', 'application/json');
  res.setHeader("Access-Control-Allow-Origin", "*");

  res.status(200).json(getSmartStyle());
});

// Also expose at FHIR base path for spec compliance
WebApp.handlers.get("/" + fhirPath + "/smart-style.json", async (req, res) => {

  log.debug('GET /' + fhirPath + '/smart-style.json');

  res.setHeader('Content-Type', 'application/json');
  res.setHeader("Access-Control-Allow-Origin", "*");

  res.status(200).json(getSmartStyle());
});
