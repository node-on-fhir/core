// npmPackages/provider-directory/server/methods.umls.js
//
// The package's National Library of Medicine (NLM) calls. Both need a UMLS
// key; see server/umlsKey.js for where one comes from. The client guard is
// client/UmlsKeyGuard.jsx.

import { Meteor } from 'meteor/meteor';
import { fetch } from 'meteor/fetch';
import { get } from 'lodash';

import {
  NUCC_OID,
  isValidOid,
  vsacAuthHeader,
  vsacValueSetUrl,
  vsacExpandUrl,
  keySuffix
} from '../lib/umlsKey.mjs';
import { resolveUmlsKey } from './umlsKey.js';
import { requireSysadmin, userIsSysadmin } from './requireSysadmin.js';
import { storeTerminologyResource, TERMINOLOGY_SOURCE } from './terminologyLoader.js';

const log = (Meteor.Logger ? Meteor.Logger.for('provider-directory') : console);

function nlmHeaders(apiKey) {
  return { Authorization: vsacAuthHeader(apiKey), Accept: 'application/fhir+json' };
}

// true = NLM accepted the key, false = NLM refused it, null = could not tell.
async function verifyKey(apiKey) {
  let response;
  try {
    response = await fetch(vsacValueSetUrl(NUCC_OID), { headers: nlmHeaders(apiKey) });
  } catch (error) {
    return { verified: null, verifyMessage: 'The National Library of Medicine could not be reached: ' + error.message };
  }
  if (response.status === 401 || response.status === 403) {
    return { verified: false, verifyMessage: 'The National Library of Medicine did not accept this key (HTTP ' + response.status + ').' };
  }
  if (!response.ok) {
    return { verified: null, verifyMessage: 'The National Library of Medicine answered with HTTP ' + response.status + '.' };
  }
  return { verified: true, verifyMessage: null };
}

Meteor.ServerMethods.define('providerDirectory.umlsKeyStatus', {
  description: 'Whether a UMLS key is available to the caller, where it came from, and (optionally) whether NLM accepts it. Never returns the key.',
  requireAuth: true,
  schemaObject: { type: 'object', properties: { verify: { type: 'boolean' } } }
}, async function (params, context) {
  const resolved = await resolveUmlsKey(context.userId);
  const status = {
    configured: Boolean(resolved.apiKey),
    source: resolved.source,
    keySuffix: keySuffix(resolved.apiKey),
    canFetch: await userIsSysadmin(context.userId),
    verified: null,
    verifyMessage: null
  };
  if (status.configured && get(params, 'verify') === true) {
    Object.assign(status, await verifyKey(resolved.apiKey));
    log.info('UMLS key verification', { source: status.source, verified: status.verified });
  }
  return status;
});

Meteor.ServerMethods.define('valueSets.fetchFromNlm', {
  description: 'Fetch one value set expansion from the NLM Value Set Authority Center by OID and store it (sysadmin only; needs a UMLS key).',
  requireAuth: true,
  schemaObject: { type: 'object', properties: { oid: { type: 'string' } } }
}, async function (params, context) {
  await requireSysadmin(context);

  const oid = get(params, 'oid', NUCC_OID);
  if (!isValidOid(oid)) {
    throw new Meteor.Error('invalid-oid', 'A value set OID is digits and dots only, for example ' + NUCC_OID + '.');
  }

  const resolved = await resolveUmlsKey(context.userId);
  if (!resolved.apiKey) {
    throw new Meteor.Error('umls-key-required', 'A UMLS key is needed to fetch value sets from the National Library of Medicine.');
  }

  let response;
  try {
    response = await fetch(vsacExpandUrl(oid), { headers: nlmHeaders(resolved.apiKey) });
  } catch (error) {
    throw new Meteor.Error('nlm-unreachable', 'The National Library of Medicine could not be reached: ' + error.message);
  }
  if (response.status === 401 || response.status === 403) {
    throw new Meteor.Error('nlm-auth-failed', 'The National Library of Medicine did not accept the UMLS key (HTTP ' + response.status + ').');
  }
  if (!response.ok) {
    throw new Meteor.Error('nlm-error', 'The National Library of Medicine answered with HTTP ' + response.status + ' for ' + oid + '.');
  }

  let valueSet;
  try {
    valueSet = await response.json();
  } catch (error) {
    throw new Meteor.Error('nlm-error', 'The National Library of Medicine did not return JSON for ' + oid + '.');
  }
  if (get(valueSet, 'resourceType') !== 'ValueSet') {
    throw new Meteor.Error('nlm-error', 'The National Library of Medicine returned a ' + get(valueSet, 'resourceType', 'non-FHIR response') + ' for ' + oid + '.');
  }
  if (!get(valueSet, 'id')) {
    valueSet.id = oid;
  }

  const outcome = await storeTerminologyResource(valueSet, TERMINOLOGY_SOURCE.nlm);
  const result = {
    oid: oid,
    id: get(valueSet, 'id'),
    name: get(valueSet, 'name', get(valueSet, 'title', oid)),
    concepts: get(valueSet, 'expansion.contains', []).length,
    outcome: outcome
  };
  log.info('value set fetched from NLM', Object.assign({ keySource: resolved.source }, result));
  return result;
});
