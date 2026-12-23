// npmPackages/order-catalog/server/umls-methods.js
//
// UMLS terminology fetch methods for the order catalog — the BYOK ("bring your
// own key") model. UMLS licenses are individual (NLM issues no product keys),
// so the app ships keyless: each deployment's admin supplies their own UMLS API
// key via the /server-configuration panel (stored in the ServerConfiguration
// collection), Meteor.settings.private.umls.apiKey, or the UMLS_API_KEY env
// var. The key never leaves the server.
//
// RxNorm search: RxNav public API   https://rxnav.nlm.nih.gov/REST  (no key)
// CPT search:    UMLS REST API      https://uts-ws.nlm.nih.gov/rest (needs key —
//                CPT is AMA-licensed and only reachable through a UMLS account)
//
// Hydration stores one PlanDefinition per orderable (type: order-set), the same
// catalog convention server/RadiologyCatalogInitializer.js established for the
// imaging catalog.

import { Meteor } from 'meteor/meteor';
import { check, Match } from 'meteor/check';
import { get } from 'lodash';
import { fetch } from 'meteor/fetch';

import {
  buildMedicationPlanDefinition,
  buildProcedurePlanDefinition,
  flattenCatalogPlanDefinition,
  CATALOG_USE_CONTEXTS
} from '../lib/CatalogPlanDefinitionBuilder.js';
import { methodAccess } from './methodAccess.js';

const log = (Meteor.Logger ? Meteor.Logger.for('order-catalog') : console);

const RXNAV_BASE = 'https://rxnav.nlm.nih.gov/REST';
const UMLS_BASE = 'https://uts-ws.nlm.nih.gov/rest';

// RxNorm term types worth putting in an order catalog — clinical/branded drugs
// with strength + dose form (SCD/SBD) and their pack variants.
const ORDERABLE_TTYS = ['SCD', 'SBD', 'GPCK', 'BPCK'];

// Resolve the UMLS API key. Precedence: ServerConfiguration collection
// (configType 'umls', then 'vsac' — the VSAC key IS a UMLS key, so a key
// already saved on the quality-measures Terminology panel is reused here) →
// Meteor.settings.private.umls.apiKey → UMLS_API_KEY env var.
export async function getUmlsApiKey() {
  const ServerConfiguration = get(global, 'Collections.ServerConfiguration');
  if (ServerConfiguration) {
    for (const configType of ['umls', 'vsac']) {
      const stored = await ServerConfiguration.findOneAsync({ configType: configType });
      const storedKey = get(stored, 'data.apiKey', '');
      if (storedKey) {
        return { apiKey: storedKey, source: configType === 'vsac' ? 'database (shared VSAC key)' : 'database' };
      }
    }
  }

  const settingsKey = get(Meteor, 'settings.private.umls.apiKey', '');
  if (settingsKey) {
    return { apiKey: settingsKey, source: 'settings' };
  }

  const envKey = process.env.UMLS_API_KEY || '';
  if (envKey) {
    return { apiKey: envKey, source: 'env' };
  }

  return { apiKey: '', source: null };
}

async function requireUmlsApiKey() {
  const resolved = await getUmlsApiKey();
  if (!resolved.apiKey) {
    throw new Meteor.Error('feature-disabled',
      'No UMLS API key configured. Paste your UMLS API key in the Order Catalog ' +
      'panel on /server-configuration (or set Meteor.settings.private.umls.apiKey ' +
      '/ the UMLS_API_KEY env var). Keys are issued per person at ' +
      'https://uts.nlm.nih.gov (My Profile).');
  }
  return resolved;
}

function requireCatalogType(catalogType) {
  check(catalogType, Match.Where(function(type) {
    check(type, String);
    return ['medication', 'procedure'].includes(type);
  }));
}

// rpc-migration: Meteor.methods -> Meteor.ServerMethods.define (npmPackages
// exemplar — GLOBAL Meteor.ServerMethods). Names were already dotted-canonical
// (orderCatalog.*), no renames/aliases. checkUmlsSetting was guard-less and
// returns only a boolean/key-suffix (never the key) -> requireAuth: false. The
// rest had `this.userId` guards -> requireAuth (default true). All are terminology
// (UMLS/RxNorm/CPT) — NOT patient data — so phi: false throughout.
//
// CareCommons security assessment 2026-12-23 (review alongside NF-11): any
// signed-in user could replace or delete the server's UMLS key and rewrite the
// shared order catalog, and anyone at all could read the key's last four
// characters. Key management and catalog hydration are now administrator
// operations; the key status needs sign-in and shows the suffix to
// administrators only; the terminology searches stay open to signed-in users.

// ---------------------------------------------------------------------------
// BYOK key management (key never returned to the client)
// ---------------------------------------------------------------------------

Meteor.ServerMethods.define('orderCatalog.checkUmlsSetting', {
  description: 'Report whether a UMLS API key is configured (and its source/suffix) without leaking the key',
  // Returns a configured boolean and where the key came from; the last-4
  // suffix goes to administrators only.
  allow: 'authenticated'
}, async function(params, context){
    const resolved = await getUmlsApiKey();
    const caller = await methodAccess().resolveCaller(context);
    const isAdministrator = !!(caller && caller.isAdministrator);
    return {
      configured: !!resolved.apiKey,
      source: resolved.source,
      keySuffix: (isAdministrator && resolved.apiKey) ? resolved.apiKey.slice(-4) : ''
    };
});

Meteor.ServerMethods.define('orderCatalog.saveUmlsApiKey', {
  description: 'Persist a user-supplied UMLS API key into ServerConfiguration',
  allow: 'admin',
  positionalParams: ['apiKey'],
  schemaObject: {
    type: 'object',
    properties: { apiKey: { type: 'string' } },
    required: ['apiKey']
  }
}, async function(params, context){
    const apiKey = params.apiKey;
    await methodAccess().requireAdmin(context, 'Saving the UMLS API key');

    if (typeof apiKey !== 'string' || apiKey.length > 512) {
      throw new Meteor.Error('invalid-key', 'API key must be a string');
    }
    if (!apiKey.trim()) {
      throw new Meteor.Error('invalid-key', 'API key must not be empty');
    }

    const ServerConfiguration = get(global, 'Collections.ServerConfiguration');
    if (!ServerConfiguration) {
      throw new Meteor.Error('collection-not-found', 'ServerConfiguration collection not available');
    }

    await ServerConfiguration.updateAsync(
      { configType: 'umls' },
      { $set: {
        configType: 'umls',
        data: { apiKey: apiKey.trim() },
        updatedAt: new Date(),
        updatedBy: context.userId
      }},
      { upsert: true }
    );

    log.info('umls-methods UMLS API key saved to ServerConfiguration');
    return { configured: true, source: 'database', keySuffix: apiKey.trim().slice(-4) };
});

Meteor.ServerMethods.define('orderCatalog.clearUmlsApiKey', {
  description: 'Remove the stored UMLS API key from ServerConfiguration and re-resolve remaining sources',
  allow: 'admin'
}, async function(params, context){
    await methodAccess().requireAdmin(context, 'Clearing the UMLS API key');
    const ServerConfiguration = get(global, 'Collections.ServerConfiguration');
    if (!ServerConfiguration) {
      throw new Meteor.Error('collection-not-found', 'ServerConfiguration collection not available');
    }

    await ServerConfiguration.removeAsync({ configType: 'umls' });
    log.info('umls-methods UMLS API key cleared from ServerConfiguration');

    // A shared VSAC key, settings key, or env key may still resolve
    const resolved = await getUmlsApiKey();
    return {
      configured: !!resolved.apiKey,
      source: resolved.source,
      keySuffix: resolved.apiKey ? resolved.apiKey.slice(-4) : ''
    };
});

Meteor.ServerMethods.define('orderCatalog.testUmlsConnection', {
  description: 'Probe the UMLS REST API with the configured key to confirm connectivity',
  allow: 'admin'
}, async function(params, context){
    await methodAccess().requireAdmin(context, 'Testing the UMLS connection');
    const resolved = await requireUmlsApiKey();

    const url = UMLS_BASE + '/search/current?string=aspirin&pageSize=1&apiKey=' +
      encodeURIComponent(resolved.apiKey);

    let response;
    try {
      response = await fetch(url, { headers: { Accept: 'application/json' } });
    } catch (error) {
      throw new Meteor.Error('umls-unreachable', 'Could not reach the UMLS API: ' + error.message);
    }

    if (response.status === 401 || response.status === 403) {
      throw new Meteor.Error('umls-auth-failed',
        'UMLS rejected the API key (HTTP ' + response.status + '). Verify the key at https://uts.nlm.nih.gov (My Profile).');
    }
    if (!response.ok) {
      throw new Meteor.Error('umls-error', 'UMLS responded with HTTP ' + response.status);
    }

    const body = await response.json();
    const resultCount = get(body, 'result.results', []).length;
    log.info('umls-methods UMLS connection test OK', { source: resolved.source, resultCount: resultCount });
    return { ok: true, source: resolved.source, resultCount: resultCount };
});

// ---------------------------------------------------------------------------
// Terminology search
// ---------------------------------------------------------------------------

// RxNorm drug search via the public RxNav API — no key required.
// Returns orderable concepts ({ rxcui, name, tty, synonym }) filtered to
// clinical/branded drugs (SCD/SBD) and packs.
Meteor.ServerMethods.define('orderCatalog.searchRxNorm', {
  description: 'Search RxNorm (public RxNav API) for orderable clinical/branded drug concepts',
  allow: 'authenticated',
  positionalParams: ['searchTerm'],
  schemaObject: {
    type: 'object',
    properties: { searchTerm: { type: 'string' } },
    required: ['searchTerm']
  }
}, async function(params, context){
    const searchTerm = params.searchTerm;

    if (typeof searchTerm !== 'string' || searchTerm.length > 200) {
      throw new Meteor.Error('invalid-search', 'Search term must be a short string');
    }
    if (!searchTerm.trim()) {
      throw new Meteor.Error('invalid-search', 'Search term must not be empty');
    }

    const url = RXNAV_BASE + '/drugs.json?name=' + encodeURIComponent(searchTerm.trim());

    let response;
    try {
      response = await fetch(url, { headers: { Accept: 'application/json' } });
    } catch (error) {
      throw new Meteor.Error('rxnav-unreachable', 'Could not reach RxNav: ' + error.message);
    }
    if (!response.ok) {
      throw new Meteor.Error('rxnav-error', 'RxNav responded with HTTP ' + response.status);
    }

    const body = await response.json();
    const conceptGroups = get(body, 'drugGroup.conceptGroup', []);

    const concepts = [];
    conceptGroups.forEach(function(group) {
      const tty = get(group, 'tty', '');
      if (!ORDERABLE_TTYS.includes(tty)) {
        return;
      }
      get(group, 'conceptProperties', []).forEach(function(property) {
        concepts.push({
          rxcui: get(property, 'rxcui', ''),
          name: get(property, 'name', ''),
          synonym: get(property, 'synonym', ''),
          tty: tty
        });
      });
    });

    log.info('umls-methods RxNorm search', { searchTerm: searchTerm.trim(), resultCount: concepts.length });
    return { searchTerm: searchTerm.trim(), concepts: concepts };
});

// CPT procedure-code search via the UMLS REST API — CPT is AMA-licensed, so
// this requires a configured UMLS API key (settings-gated feature pattern).
Meteor.ServerMethods.define('orderCatalog.searchCptCodes', {
  description: 'Search CPT procedure codes via the UMLS REST API (requires a configured UMLS key)',
  allow: 'authenticated',
  positionalParams: ['searchTerm'],
  schemaObject: {
    type: 'object',
    properties: { searchTerm: { type: 'string' } },
    required: ['searchTerm']
  }
}, async function(params, context){
    const searchTerm = params.searchTerm;

    if (typeof searchTerm !== 'string' || searchTerm.length > 200) {
      throw new Meteor.Error('invalid-search', 'Search term must be a short string');
    }
    if (!searchTerm.trim()) {
      throw new Meteor.Error('invalid-search', 'Search term must not be empty');
    }

    const resolved = await requireUmlsApiKey();

    const url = UMLS_BASE + '/search/current' +
      '?string=' + encodeURIComponent(searchTerm.trim()) +
      '&sabs=CPT&returnIdType=code&inputType=atom&pageSize=25' +
      '&apiKey=' + encodeURIComponent(resolved.apiKey);

    let response;
    try {
      response = await fetch(url, { headers: { Accept: 'application/json' } });
    } catch (error) {
      throw new Meteor.Error('umls-unreachable', 'Could not reach the UMLS API: ' + error.message);
    }
    if (response.status === 401 || response.status === 403) {
      throw new Meteor.Error('umls-auth-failed',
        'UMLS rejected the API key (HTTP ' + response.status + '). Verify the key at https://uts.nlm.nih.gov (My Profile).');
    }
    if (!response.ok) {
      throw new Meteor.Error('umls-error', 'UMLS responded with HTTP ' + response.status);
    }

    const body = await response.json();
    const concepts = get(body, 'result.results', [])
      .filter(function(result) {
        // The API pads empty result sets with a NONE placeholder row
        return get(result, 'ui', 'NONE') !== 'NONE';
      })
      .map(function(result) {
        return {
          code: get(result, 'ui', ''),
          name: get(result, 'name', '')
        };
      });

    log.info('umls-methods CPT search', { searchTerm: searchTerm.trim(), resultCount: concepts.length });
    return { searchTerm: searchTerm.trim(), concepts: concepts };
});

// ---------------------------------------------------------------------------
// Catalog hydration — upsert selected concepts as catalog PlanDefinitions
// ---------------------------------------------------------------------------

Meteor.ServerMethods.define('orderCatalog.hydrateCatalogItems', {
  description: 'Upsert selected medication/procedure concepts into the order catalog as PlanDefinitions',
  allow: 'admin',
  positionalParams: ['items', 'catalogType'],
  schemaObject: {
    type: 'object',
    properties: {
      items: { type: 'array', items: { type: 'object' } },
      catalogType: { type: 'string', enum: ['medication', 'procedure'] }
    },
    required: ['items', 'catalogType']
  }
}, async function(params, context){
    const items = params.items;
    const catalogType = params.catalogType;
    requireCatalogType(catalogType);

    // The shared catalog is server configuration; items are copied into the
    // stored PlanDefinitions, so they may not carry Mongo operators.
    const access = methodAccess();
    await access.requireAdmin(context, 'Adding items to the order catalog');
    if (!Array.isArray(items) || items.length > 500) {
      throw new Meteor.Error('invalid-params', 'items must be a list of at most 500 catalog items.');
    }
    access.assertNoOperators(items, 'items');

    if (items.length === 0) {
      throw new Meteor.Error('nothing-to-hydrate', 'No catalog items supplied');
    }

    const PlanDefinitions = get(global, 'Collections.PlanDefinitions');
    if (!PlanDefinitions) {
      throw new Meteor.Error('collection-not-found', 'PlanDefinitions collection not available');
    }

    const build = catalogType === 'medication'
      ? buildMedicationPlanDefinition
      : buildProcedurePlanDefinition;

    let inserted = 0;
    let updated = 0;
    const errors = [];

    for (const item of items) {
      const planDefinition = build(item);
      if (!planDefinition) {
        errors.push({ item: get(item, 'rxcui', get(item, 'code', '')), error: 'Missing code — could not build PlanDefinition' });
        continue;
      }

      try {
        const existing = await PlanDefinitions.findOneAsync({ _id: planDefinition._id }, { fields: { _id: 1 } });
        await PlanDefinitions.updateAsync(
          { _id: planDefinition._id },
          { $set: planDefinition },
          { upsert: true }
        );
        if (existing) {
          updated++;
        } else {
          inserted++;
        }
      } catch (error) {
        errors.push({ item: get(item, 'rxcui', get(item, 'code', '')), error: error.message });
      }
    }

    log.info('umls-methods Catalog hydration complete', {
      catalogType: catalogType,
      inserted: inserted,
      updated: updated,
      errorCount: errors.length
    });

    return { catalogType: catalogType, inserted: inserted, updated: updated, errors: errors };
});

export { flattenCatalogPlanDefinition, CATALOG_USE_CONTEXTS };

console.log('[order-catalog] UMLS terminology methods registered');
