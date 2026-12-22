// tests/rpc/lib/oauthClients.mjs
//
// Registration headers for a test that needs a VERIFIED OAuth client.
// POST /oauth/registration is open, but a client registered without an
// administrator's login is stored unverified and may not use the
// client_credentials grant, system/ scopes or Basic auth
// (server/lib/clientAccessRules.js). A backend-services test therefore
// registers its client the way an operator would: signed in as an
// administrator.

import { rpcCall } from './rpcClient.mjs';

let administratorToken = null;

export async function administratorLoginToken() {
  if (!administratorToken) {
    const minted = await rpcCall('rpcTest.mintLoginToken', { username: 'rpc-smoke-registration-admin', roles: ['admin'] });
    administratorToken = minted.token;
  }
  return administratorToken;
}

export async function administratorRegistrationHeaders() {
  return { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + await administratorLoginToken() };
}
