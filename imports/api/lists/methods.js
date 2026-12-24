// imports/api/lists/methods.js
// Server methods for FHIR List resource CRUD operations

import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';
import { Random } from 'meteor/random';

// Import Lists collection
import { Lists } from '/imports/lib/schemas/SimpleSchemas/Lists';

// List resources can be patient-scoped (subject reference, entries pointing at
// clinical resources) — PHI-flagged.
//
// Read scoping (coatcheck-ticket guard): elevated roles may search/fetch any
// List (bulk export is a clinician feature); everyone else — patient-role and
// unknown roles alike, mirroring the deny-by-default posture of
// FhirAuth.getAuthorizedRole and the BulkData.js / selectedPatient.js
// precedents — only sees Lists subjected to their own linked Patient, plus
// `hex-tiles` simulator Lists (game artifacts, PHI-free by contract — see
// extensions/hexgrid/design/tile-catalog.md).
//
// Write scoping (CareCommons hardening 2026-12-23, closes the follow-up below):
// the write mutations (lists.insert/update/remove/addEntry/removeEntry/
// markEntryDeleted/updateEntryQuantity) now enforce the SAME ownership scoping
// as the reads — elevated roles write any List; everyone else only Lists
// subjected to their own linked Patient, plus hex-tiles simulator Lists. This
// uses the file's own coatcheck scope (user.patientId / ELEVATED_LIST_ROLES)
// rather than Meteor.MethodAccess, so patient self-access and the PHI-free
// hex-tiles game artifacts keep working; `allow: 'authenticated'` gates the
// methods and the per-record guard below does the binding.

// Raw-roles check (not getAuthorizedRole): an admin account carries only
// 'admin', which getAuthorizedRole would collapse to 'patient'.
const ELEVATED_LIST_ROLES = [
  'admin', 'sysadmin', 'practitioner', 'clinician',
  'healthcare practitioner', 'healthcare provider',
  'healthcare-practitioner', 'healthcare-provider', 'system'
];

async function resolveListScope(userId) {
  if (!userId) {
    return { elevated: false, patientId: null };
  }
  const user = await Meteor.users.findOneAsync({ _id: userId });
  const roles = get(user, 'roles', []);
  const elevated = Array.isArray(roles) && roles.some(function(role) {
    return ELEVATED_LIST_ROLES.includes(role);
  });
  if (elevated) {
    return { elevated: true };
  }
  return {
    elevated: false,
    // user.patientId only: profile.patientId was browser-writable (C-2)
    patientId: get(user, 'patientId') || null
  };
}

function scopedListConditions(scope) {
  const conditions = [{ 'category.coding.code': 'hex-tiles' }];
  if (scope.patientId) {
    conditions.push({ 'subject.reference': 'Patient/' + scope.patientId });
    conditions.push({ 'subject.reference': scope.patientId });
  }
  return conditions;
}

function listMatchesScope(list, scope) {
  if (!list) return false;
  const categoryCodes = get(list, 'category', []).flatMap(function(category) {
    return get(category, 'coding', []).map(function(coding) { return coding.code; });
  });
  if (categoryCodes.includes('hex-tiles')) return true;
  const subjectRef = get(list, 'subject.reference', '');
  return !!scope.patientId &&
    (subjectRef === 'Patient/' + scope.patientId || subjectRef === scope.patientId);
}

// Write guard: elevated roles may write any List; everyone else only Lists
// matching their read scope (own linked Patient, or a hex-tiles simulator
// List). `list` is the stored record for mutations, or the new record for
// inserts. Non-matching is refused with the same opaque message as a missing
// record so ids can't be probed. Returns the resolved scope.
async function assertListWritable(userId, list) {
  const scope = await resolveListScope(userId);
  if (scope.elevated) {
    return scope;
  }
  if (!listMatchesScope(list, scope)) {
    throw new Meteor.Error('not-authorized', 'You do not have access to that list.');
  }
  return scope;
}

Meteor.ServerMethods.define('lists.insert', {
  allow: 'authenticated',
  description: 'Create a FHIR List resource',
  phi: true,
  schemaObject: { type: 'object' }
}, async function(params, context){
  const listData = params;
  Meteor.MethodAccess.assertNoOperators(listData, 'list');

  const list = {
    resourceType: 'List',
    id: get(listData, 'id', Random.id()),
    status: get(listData, 'status', 'current'),
    mode: get(listData, 'mode', 'working'),
    title: get(listData, 'title', ''),
    code: get(listData, 'code', {}),
    subject: get(listData, 'subject', {}),
    encounter: get(listData, 'encounter', {}),
    date: get(listData, 'date', new Date().toISOString()),
    source: get(listData, 'source', {}),
    orderedBy: get(listData, 'orderedBy', {}),
    note: get(listData, 'note', []),
    entry: get(listData, 'entry', []),
    emptyReason: get(listData, 'emptyReason', {})
  };

  // Ensure _id matches id for MongoDB
  list._id = list.id;

  // Non-elevated callers may only create a List subjected to their own linked
  // Patient (or a hex-tiles simulator List).
  await assertListWritable(get(context, 'userId'), list);

  context.log.info('Creating list', { title: list.title, _id: list._id });

  const result = await Lists.insertAsync(list);
  return result;
});

Meteor.ServerMethods.define('lists.update', {
  allow: 'authenticated',
  description: 'Update fields on an existing FHIR List resource',
  phi: true,
  positionalParams: ['listId', 'listData'],
  schemaObject: {
    type: 'object',
    properties: {
      listId: { type: 'string' },
      listData: { type: 'object' }
    },
    required: ['listId', 'listData']
  }
}, async function(params, context){
  const listId = params.listId;
  const listData = params.listData;

  const existing = await Lists.findOneAsync({ _id: listId });
  if (!existing) {
    throw new Meteor.Error('not-found', 'List not found');
  }
  Meteor.MethodAccess.assertNoOperators(listData, 'listData');
  const scope = await assertListWritable(get(context, 'userId'), existing);
  // Non-elevated callers may not repoint a List to a patient outside their scope.
  if (!scope.elevated && listData.subject !== undefined) {
    const resulting = {
      subject: listData.subject,
      category: listData.category !== undefined ? listData.category : existing.category
    };
    if (!listMatchesScope(resulting, scope)) {
      throw new Meteor.Error('not-authorized', 'You cannot reassign this list to another patient.');
    }
  }

  // Build update object with only provided fields
  const updates = {};

  if (listData.status !== undefined) updates.status = listData.status;
  if (listData.mode !== undefined) updates.mode = listData.mode;
  if (listData.title !== undefined) updates.title = listData.title;
  if (listData.code !== undefined) updates.code = listData.code;
  if (listData.subject !== undefined) updates.subject = listData.subject;
  if (listData.encounter !== undefined) updates.encounter = listData.encounter;
  if (listData.date !== undefined) updates.date = listData.date;
  if (listData.source !== undefined) updates.source = listData.source;
  if (listData.orderedBy !== undefined) updates.orderedBy = listData.orderedBy;
  if (listData.note !== undefined) updates.note = listData.note;
  if (listData.entry !== undefined) updates.entry = listData.entry;
  if (listData.emptyReason !== undefined) updates.emptyReason = listData.emptyReason;

  context.log.info('Updating list', { listId: listId });

  const result = await Lists.updateAsync({ _id: listId }, { $set: updates });
  return result;
});

Meteor.ServerMethods.define('lists.remove', {
  allow: 'authenticated',
  description: 'Delete a FHIR List resource by id',
  phi: true,
  positionalParams: ['listId'],
  schemaObject: {
    type: 'object',
    properties: { listId: { type: 'string' } },
    required: ['listId']
  }
}, async function(params, context){
  const existing = await Lists.findOneAsync({ _id: params.listId });
  if (existing) {
    await assertListWritable(get(context, 'userId'), existing);
  }

  context.log.info('Removing list', { listId: params.listId });

  const result = await Lists.removeAsync({ _id: params.listId });
  return result;
});

Meteor.ServerMethods.define('lists.findOne', {
  // Internally coatcheck-scoped: patient-role callers see their own / simulator
  // Lists, so 'authenticated' (not 'clinician') preserves patient self-access.
  allow: 'authenticated',
  description: 'Fetch a single FHIR List resource by id',
  phi: true,
  // Pre-migration this method had NO auth guard; requireAuth now applies
  // (default true) — behavior change, noted in the migration report.
  positionalParams: ['listId'],
  schemaObject: {
    type: 'object',
    properties: { listId: { type: 'string' } },
    required: ['listId']
  }
}, async function(params, context){
  const list = await Lists.findOneAsync({ _id: params.listId });

  // Coatcheck guard: non-elevated callers only get their own / simulator
  // Lists. Non-matching returns null — indistinguishable from not-found, so
  // ids can't be probed for existence.
  const scope = await resolveListScope(get(context, 'userId'));
  if (!scope.elevated && !listMatchesScope(list, scope)) {
    return null;
  }

  return list;
});

Meteor.ServerMethods.define('lists.search', {
  // Internally coatcheck-scoped: patient-role callers see their own / simulator
  // Lists, so 'authenticated' (not 'clinician') preserves patient self-access.
  allow: 'authenticated',
  description: 'Search FHIR List resources by status, mode, title, or code',
  phi: true,
  // Pre-migration this method had NO auth guard; requireAuth now applies
  // (default true) — behavior change, noted in the migration report.
  schemaObject: {
    type: 'object',
    properties: {
      status: { type: 'string' },
      mode: { type: 'string' },
      title: { type: 'string' },
      code: { type: 'string' }
    }
  }
}, async function(params, context){
  const searchOptions = params || {};

  const query = {};

  // Filter by status
  if (searchOptions.status) {
    query.status = searchOptions.status;
  }

  // Filter by mode
  if (searchOptions.mode) {
    query.mode = searchOptions.mode;
  }

  // Filter by title (partial match)
  if (searchOptions.title) {
    query.title = { $regex: searchOptions.title, $options: 'i' };
  }

  // Filter by code
  if (searchOptions.code) {
    query['code.coding.code'] = searchOptions.code;
  }

  // Coatcheck guard: elevated roles search unscoped (bulk export is a
  // clinician feature); everyone else is constrained to their own subjected
  // Lists plus hex-tiles simulator Lists.
  const scope = await resolveListScope(get(context, 'userId'));
  if (!scope.elevated) {
    query.$or = scopedListConditions(scope);
  }

  context.log.debug('Searching lists', { query: query, elevated: scope.elevated });

  const lists = await Lists.find(query).fetchAsync();
  return lists;
});

Meteor.ServerMethods.define('lists.addEntry', {
  allow: 'authenticated',
  description: 'Append an entry (item reference) to a FHIR List',
  phi: true,
  positionalParams: ['listId', 'entry'],
  schemaObject: {
    type: 'object',
    properties: {
      listId: { type: 'string' },
      entry: { type: 'object' }
    },
    required: ['listId', 'entry']
  }
}, async function(params, context){
  const listId = params.listId;
  const entry = params.entry;

  Meteor.MethodAccess.assertNoOperators(entry, 'entry');

  const list = await Lists.findOneAsync({ _id: listId });
  if (!list) {
    throw new Meteor.Error('not-found', 'List not found');
  }
  await assertListWritable(get(context, 'userId'), list);

  // Validate entry has required item field
  if (!entry.item) {
    throw new Meteor.Error('invalid-entry', 'Entry must have an item reference');
  }

  // Add date if not provided
  if (!entry.date) {
    entry.date = new Date().toISOString();
  }

  context.log.info('Adding entry to list', { listId: listId, item: get(entry, 'item.reference', 'unknown') });

  const result = await Lists.updateAsync(
    { _id: listId },
    { $push: { entry: entry } }
  );

  return result;
});

Meteor.ServerMethods.define('lists.removeEntry', {
  allow: 'authenticated',
  description: 'Remove an entry from a FHIR List by index',
  phi: true,
  positionalParams: ['listId', 'entryIndex'],
  schemaObject: {
    type: 'object',
    properties: {
      listId: { type: 'string' },
      entryIndex: { type: 'number' }
    },
    required: ['listId', 'entryIndex']
  }
}, async function(params, context){
  const listId = params.listId;
  const entryIndex = params.entryIndex;

  const list = await Lists.findOneAsync({ _id: listId });
  if (!list) {
    throw new Meteor.Error('not-found', 'List not found');
  }
  await assertListWritable(get(context, 'userId'), list);

  const entries = get(list, 'entry', []);
  if (entryIndex < 0 || entryIndex >= entries.length) {
    throw new Meteor.Error('invalid-index', 'Entry index out of bounds');
  }

  // Remove entry at index
  entries.splice(entryIndex, 1);

  context.log.info('Removing entry from list', { entryIndex: entryIndex, listId: listId });

  const result = await Lists.updateAsync(
    { _id: listId },
    { $set: { entry: entries } }
  );

  return result;
});

Meteor.ServerMethods.define('lists.updateEntryQuantity', {
  allow: 'authenticated',
  description: 'Update the quantity extension on a FHIR List entry (inventory tracking)',
  phi: true,
  positionalParams: ['listId', 'entryIndex', 'quantity'],
  schemaObject: {
    type: 'object',
    properties: {
      listId: { type: 'string' },
      entryIndex: { type: 'number' },
      quantity: { type: 'object' }
    },
    required: ['listId', 'entryIndex', 'quantity']
  }
}, async function(params, context){
  const listId = params.listId;
  const entryIndex = params.entryIndex;
  const quantity = params.quantity;

  Meteor.MethodAccess.assertNoOperators(quantity, 'quantity');

  const list = await Lists.findOneAsync({ _id: listId });
  if (!list) {
    throw new Meteor.Error('not-found', 'List not found');
  }
  await assertListWritable(get(context, 'userId'), list);

  const entries = get(list, 'entry', []);
  if (entryIndex < 0 || entryIndex >= entries.length) {
    throw new Meteor.Error('invalid-index', 'Entry index out of bounds');
  }

  // Update entry quantity using extension
  if (!entries[entryIndex].extension) {
    entries[entryIndex].extension = [];
  }

  // Find or create quantity extension
  const quantityExtIndex = entries[entryIndex].extension.findIndex(
    ext => ext.url === 'http://hl7.org/fhir/StructureDefinition/list-quantity'
  );

  const quantityExtension = {
    url: 'http://hl7.org/fhir/StructureDefinition/list-quantity',
    valueQuantity: quantity
  };

  if (quantityExtIndex >= 0) {
    entries[entryIndex].extension[quantityExtIndex] = quantityExtension;
  } else {
    entries[entryIndex].extension.push(quantityExtension);
  }

  // Update date
  entries[entryIndex].date = new Date().toISOString();

  context.log.info('Updating entry quantity', { entryIndex: entryIndex, value: quantity.value, unit: quantity.unit });

  const result = await Lists.updateAsync(
    { _id: listId },
    { $set: { entry: entries } }
  );

  return result;
});

Meteor.ServerMethods.define('lists.markEntryDeleted', {
  allow: 'authenticated',
  description: 'Soft-delete a FHIR List entry by index (per FHIR spec)',
  phi: true,
  positionalParams: ['listId', 'entryIndex'],
  schemaObject: {
    type: 'object',
    properties: {
      listId: { type: 'string' },
      entryIndex: { type: 'number' }
    },
    required: ['listId', 'entryIndex']
  }
}, async function(params, context){
  const listId = params.listId;
  const entryIndex = params.entryIndex;

  const list = await Lists.findOneAsync({ _id: listId });
  if (!list) {
    throw new Meteor.Error('not-found', 'List not found');
  }
  await assertListWritable(get(context, 'userId'), list);

  const entries = get(list, 'entry', []);
  if (entryIndex < 0 || entryIndex >= entries.length) {
    throw new Meteor.Error('invalid-index', 'Entry index out of bounds');
  }

  // Mark as deleted
  entries[entryIndex].deleted = true;
  entries[entryIndex].date = new Date().toISOString();

  context.log.info('Marking entry as deleted', { entryIndex: entryIndex, listId: listId });

  const result = await Lists.updateAsync(
    { _id: listId },
    { $set: { entry: entries } }
  );

  return result;
});
