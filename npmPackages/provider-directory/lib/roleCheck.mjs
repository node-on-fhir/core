// npmPackages/provider-directory/lib/roleCheck.mjs
//
// Pure role test over the `roles` value stored on a user document. This app
// writes roles as a plain string array at account creation; older data may
// hold { _id: 'role' } objects. No Meteor imports: runs under node --test.

export function hasRole(roles, role) {
  if (!Array.isArray(roles)) {
    return false;
  }
  return roles.some(function(entry) {
    if (typeof entry === 'string') {
      return entry === role;
    }
    return Boolean(entry) && typeof entry === 'object' && entry._id === role;
  });
}
