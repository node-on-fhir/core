// server/lib/shareRules.js
//
// Pure rules for share.send (imports/api/share/methods.js): which resource
// types may be shared, and whether the record that was loaded really is one
// (security sweep 2026-12-22, H-6). The method looks collections up by name,
// "<ResourceType>s", and the registry also holds collections that are not FHIR
// resources (OAuth clients, import runs), so the name alone is not enough.
//
// CommonJS, no dependencies: used by Meteor and by node --test.

const RESOURCE_TYPE_PATTERN = /^[A-Z][A-Za-z]{1,63}$/;

// A plausible FHIR resource type name: letters only, leading capital.
function isShareableResourceType(resourceType) {
  return typeof resourceType === 'string' && RESOURCE_TYPE_PATTERN.test(resourceType);
}

// The stored record declares itself to be that resource type.
function recordMatchesType(record, resourceType) {
  return Boolean(record) && typeof record === 'object' &&
    isShareableResourceType(resourceType) && record.resourceType === resourceType;
}

module.exports = { isShareableResourceType, recordMatchesType };
