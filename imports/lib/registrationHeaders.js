// imports/lib/registrationHeaders.js
//
// Headers for a browser POST to /oauth/registration. The signed-in user's
// login token goes along so that a client registered by an administrator is
// stored as verified. A client registered without one (or by anyone who is
// not an administrator) stays unverified until an administrator approves it,
// and can only run the user-approved authorization-code flow until then
// (server/lib/clientAccessRules.js).

import { Accounts } from 'meteor/accounts-base';

export function registrationHeaders() {
  const headers = { 'Content-Type': 'application/json' };
  const loginToken = (typeof Accounts._storedLoginToken === 'function') ? Accounts._storedLoginToken() : null;
  if (loginToken) {
    headers['Authorization'] = 'Bearer ' + loginToken;
  }
  return headers;
}
