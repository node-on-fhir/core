// server/lib/publicationRules.js
//
// What a PHI publication may send to a subscriber (security sweep 2026-12-22,
// finding C-2). Most publications used to check only that someone was signed
// in, and several passed the subscriber's own selector and options to Mongo.
//
//   - an administrator, and a clinician while practitionerFullAccess is on
//     (the default), may receive any patient's records;
//   - anyone else receives only records about their own patient set, whatever
//     ids the subscription asks for;
//   - audit events go to administrators only;
//   - a subscriber never supplies a Mongo selector or options. Where a search
//     publication has to take a query from the client, only a short list of
//     comparison operators is let through, and limit / sort are rebuilt here.
//
// Pure and CommonJS (tests/unit/server/lib/publicationRules.test.mjs).

const patientLinkRules = require('./patientLinkRules.js');

// Where a resource names the patient it belongs to. Each path is matched in
// its plain form and its first-array-element form, because some resources
// (and some older records) hold the reference inside an array.
const PATIENT_REFERENCE_PATHS = ['subject.reference', 'patient.reference', 'beneficiary.reference', 'for.reference'];

// The only operators a client-supplied search query may contain. Anything
// that runs code or reshapes the query ($where, $expr, $function, ...) is not
// on the list.
const ALLOWED_QUERY_OPERATORS = [
  '$or', '$and', '$regex', '$options', '$in', '$nin', '$eq', '$ne',
  '$exists', '$gt', '$gte', '$lt', '$lte', '$elemMatch', '$all'
];

const NOTHING = { _id: { $in: [] } };

function nonEmptyStrings(list) {
  return (Array.isArray(list) ? list : []).filter(function(value) {
    return typeof value === 'string' && value.length > 0;
  });
}

// input: { userId, roles, practitionerId, memberPatientIds, practitionerFullAccess }
function describeCaller(input) {
  const roles = input && Array.isArray(input.roles) ? input.roles : [];
  const isAdministrator = patientLinkRules.isAdministrator(roles);
  const isClinician = patientLinkRules.isClinician(roles);
  return {
    userId: input && typeof input.userId === 'string' ? input.userId : null,
    roles: roles,
    practitionerId: input && typeof input.practitionerId === 'string' && input.practitionerId.length > 0 ? input.practitionerId : null,
    memberPatientIds: nonEmptyStrings(input && input.memberPatientIds),
    practitionerFullAccess: !(input && input.practitionerFullAccess === false),
    isAdministrator: isAdministrator,
    isClinician: isClinician,
    fullAccess: isAdministrator || (isClinician && !(input && input.practitionerFullAccess === false))
  };
}

// Which patients may this subscription cover?
//   { all: true }             every patient (full access, none asked for)
//   { patientIds: [...] }     just these
//   { none: true }            nothing
// requestedPatientId is what the client asked for; it must be a plain string
// (anything else, an operator object for instance, yields none).
function patientScope(caller, requestedPatientId) {
  if (!caller || !caller.userId) {
    return { none: true };
  }
  const asked = requestedPatientId !== undefined && requestedPatientId !== null && requestedPatientId !== '';
  if (asked && typeof requestedPatientId !== 'string') {
    return { none: true };
  }
  if (caller.fullAccess) {
    return asked ? { patientIds: [requestedPatientId] } : { all: true };
  }
  const mine = nonEmptyStrings(caller.memberPatientIds);
  if (mine.length === 0) {
    return { none: true };
  }
  if (asked) {
    return mine.includes(requestedPatientId) ? { patientIds: [requestedPatientId] } : { none: true };
  }
  return { patientIds: mine };
}

function patientReferences(patientIds) {
  const references = [];
  nonEmptyStrings(patientIds).forEach(function(id) {
    references.push('Patient/' + id, 'urn:uuid:' + id, id);
  });
  return references;
}

// The Mongo selector for "records about these patients", or for a Patient
// collection, "these patient records". Never matches anything for an empty list.
function patientScopeSelector(scope, options) {
  if (!scope || scope.none === true) {
    return NOTHING;
  }
  if (scope.all === true) {
    return {};
  }
  const ids = nonEmptyStrings(scope.patientIds);
  if (ids.length === 0) {
    return NOTHING;
  }
  if (options && options.patientCollection === true) {
    // Two separate clauses over the caller's own id list: a membership filter,
    // not a lookup of one record by either id.
    return { $or: [{ _id: { $in: ids } }, { id: { $in: ids } }] };
  }
  const references = patientReferences(ids);
  const paths = (options && Array.isArray(options.paths) && options.paths.length > 0) ? options.paths : PATIENT_REFERENCE_PATHS;
  return { $or: paths.map(function(path) {
    const clause = {};
    clause[path] = { $in: references };
    return clause;
  }) };
}

// AND selectors together, dropping empty ones. Kept as $and so one selector's
// $or cannot overwrite another's.
function andSelectors() {
  const parts = Array.prototype.slice.call(arguments).filter(function(part) {
    return part && typeof part === 'object' && Object.keys(part).length > 0;
  });
  if (parts.length === 0) {
    return {};
  }
  if (parts.length === 1) {
    return parts[0];
  }
  return { $and: parts };
}

// A positive whole number no larger than maximum; anything else is fallback.
// (Mongo reads a limit of 0 as "no limit", so 0 is never passed through.)
function clampLimit(value, fallback, maximum) {
  const number = Number(value);
  if (typeof value === 'boolean' || !Number.isInteger(number) || number < 1) {
    return Math.min(fallback, maximum);
  }
  return Math.min(number, maximum);
}

// Find options rebuilt from what the client sent: a clamped limit, a sort on
// plain field names with direction 1 or -1, and nothing else (no field
// projection, no skip, no hint).
function safeFindOptions(clientOptions, defaults) {
  const maximum = (defaults && Number.isInteger(defaults.maxLimit) && defaults.maxLimit > 0) ? defaults.maxLimit : 1000;
  const fallback = (defaults && Number.isInteger(defaults.limit) && defaults.limit > 0) ? defaults.limit : maximum;
  const options = { limit: clampLimit(clientOptions && clientOptions.limit, fallback, maximum) };
  const requestedSort = clientOptions && clientOptions.sort;
  const sort = {};
  if (requestedSort && typeof requestedSort === 'object' && !Array.isArray(requestedSort)) {
    Object.keys(requestedSort).slice(0, 5).forEach(function(field) {
      const direction = requestedSort[field];
      if (/^[A-Za-z_][A-Za-z0-9_.]*$/.test(field) && (direction === 1 || direction === -1)) {
        sort[field] = direction;
      }
    });
  }
  if (Object.keys(sort).length > 0) {
    options.sort = sort;
  } else if (defaults && defaults.sort) {
    options.sort = defaults.sort;
  }
  return options;
}

// Is this client-supplied search query safe to hand to Mongo? Field names are
// plain paths, every operator is on the short list, nesting is bounded, and
// no key reaches into the prototype chain.
function isSafeClientQuery(query, depth) {
  const level = depth || 0;
  if (level > 8) {
    return false;
  }
  if (query === null || typeof query === 'string' || typeof query === 'number' || typeof query === 'boolean') {
    return true;
  }
  if (query instanceof Date || query instanceof RegExp) {
    return true;
  }
  if (Array.isArray(query)) {
    return query.length <= 200 && query.every(function(entry) { return isSafeClientQuery(entry, level + 1); });
  }
  if (typeof query !== 'object') {
    return false;
  }
  return Object.keys(query).every(function(key) {
    if (key.charAt(0) === '$') {
      if (!ALLOWED_QUERY_OPERATORS.includes(key)) {
        return false;
      }
    } else if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(key) || key.includes('__proto__') || key.includes('constructor') || key.includes('prototype')) {
      return false;
    }
    return isSafeClientQuery(query[key], level + 1);
  });
}

// Equality filters picked from a client object by name: only the listed
// fields, only string / number / boolean values. Used where a publication
// offers a few filters rather than a query.
function pickEqualityFilters(clientQuery, allowedFields) {
  const filter = {};
  if (!clientQuery || typeof clientQuery !== 'object' || Array.isArray(clientQuery)) {
    return filter;
  }
  (Array.isArray(allowedFields) ? allowedFields : []).forEach(function(field) {
    const value = Object.prototype.hasOwnProperty.call(clientQuery, field) ? clientQuery[field] : undefined;
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      filter[field] = value;
    }
  });
  return filter;
}

// Is this a production deployment? Any one of the three signals says yes, so
// a profile that forgets to set settings.public.environment is still treated
// as production when Meteor or NODE_ENV says it is.
function isProductionDeployment(input) {
  return Boolean(input) && (
    input.meteorIsProduction === true ||
    input.nodeEnv === 'production' ||
    input.settingsEnvironment === 'production'
  );
}

// Should the autopublish.* publications be registered? They take the
// subscriber's own query, so they are a development and test convenience:
//   - the settings flag turns them on in development only;
//   - ENABLE_AUTOPUBLISH=true turns them on in development and test;
//   - in production neither does, unless the deployment has declared itself
//     an open sandbox (the same declaration the boot guard asks for before it
//     will run with authentication off).
// input: { settingsFlag, environmentFlag, isProduction, isDevelopment, openSandbox }
function autopublishEnabled(input) {
  if (!input || typeof input !== 'object') {
    return false;
  }
  const wanted = input.settingsFlag === true || input.environmentFlag === true;
  if (!wanted) {
    return false;
  }
  if (input.isProduction === true) {
    return input.openSandbox === true;
  }
  return input.environmentFlag === true || input.isDevelopment === true;
}

module.exports = {
  autopublishEnabled,
  PATIENT_REFERENCE_PATHS,
  ALLOWED_QUERY_OPERATORS,
  NOTHING,
  describeCaller,
  patientScope,
  patientScopeSelector,
  andSelectors,
  clampLimit,
  safeFindOptions,
  isSafeClientQuery,
  pickEqualityFilters,
  isProductionDeployment
};
