// npmPackages/provider-directory/client/pickerTerminology.js
//
// Gives the classic page's pickers their value sets and code systems.
//
// The pickers used to read ValueSets / CodeSystems straight from the client
// collections and relied on something else having subscribed to them. Only the
// development auto-publish ever did, so in a production build (for example the
// Chronicle desktop app) every picker opened empty even with the sets loaded
// on the server. Here each set is fetched once from the server
// (providerDirectory.terminologySet) and kept in a client-only collection.
//
// A set that is already in the subscribed client collection is used as is.

import { useEffect } from 'react';
import { Meteor } from 'meteor/meteor';
import { Mongo } from 'meteor/mongo';
import { Tracker } from 'meteor/tracker';
import { useTracker } from 'meteor/react-meteor-data';
import { get } from 'lodash';

import { ValueSets } from '/imports/lib/schemas/SimpleSchemas/ValueSets';
import { CodeSystems } from '/imports/lib/schemas/SimpleSchemas/CodeSystems';

// Client-only (never synced, never published).
const PickerSets = new Mongo.Collection(null);

const SUBSCRIBED = { ValueSet: ValueSets, CodeSystem: CodeSystems };
const inFlight = {};

function cacheKey(resourceType, id) {
  return resourceType + '/' + id;
}

// Reactive read: the subscribed collection first, then the fetched copy.
export function readPickerSet(resourceType, id) {
  if (!id || !SUBSCRIBED[resourceType]) {
    return undefined;
  }
  // Terminology resources are identified by their FHIR id.
  const subscribed = SUBSCRIBED[resourceType].findOne({ id: id });
  if (subscribed) {
    return subscribed;
  }
  return PickerSets.findOne({ _id: cacheKey(resourceType, id) });
}

// The same read without registering a reactive dependency.
function peekPickerSet(resourceType, id) {
  let found;
  Tracker.nonreactive(function() {
    found = readPickerSet(resourceType, id);
  });
  return found;
}

// Fetch a set from the server unless it is already here. Resolves to the set,
// or null when the server does not have it. `force` re-fetches.
export function loadPickerSet(resourceType, id, options) {
  if (!id || !SUBSCRIBED[resourceType]) {
    return Promise.resolve(null);
  }
  const force = get(options, 'force') === true;
  if (!force) {
    const existing = peekPickerSet(resourceType, id);
    if (existing) {
      return Promise.resolve(existing);
    }
  }
  const key = cacheKey(resourceType, id);
  if (inFlight[key]) {
    return inFlight[key];
  }
  inFlight[key] = Meteor.rpc('providerDirectory.terminologySet', { resourceType: resourceType, id: id })
    .then(function(resource) {
      PickerSets.remove({ _id: key });
      if (resource) {
        PickerSets.insert(Object.assign({}, resource, { _id: key }));
      }
      return resource || null;
    })
    .finally(function() {
      delete inFlight[key];
    });
  return inFlight[key];
}

// For components: returns the set (reactively) and fetches it when missing.
export function usePickerSet(resourceType, id) {
  useEffect(function() {
    if (!id) {
      return;
    }
    loadPickerSet(resourceType, id).catch(function(error) {
      console.warn('[provider-directory] could not load ' + resourceType + ' ' + id, get(error, 'message'));
    });
  }, [resourceType, id]);

  return useTracker(function() {
    return readPickerSet(resourceType, id);
  }, [resourceType, id]);
}
