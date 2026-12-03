// tests/rpc/lib/oauthCode.mjs
//
// Obtain an authorization code the way the patient-picker page does: a
// signed-in clinician approves the app for a patient through
// oauth.completeWithPatient. (/oauth/authorize never issues a code to an
// unattended request, so tests cannot get one from it.)

import { rpcCall } from './rpcClient.mjs';

let practitionerToken = null;

export async function practitionerLoginToken() {
  if (!practitionerToken) {
    const minted = await rpcCall('rpcTest.mintLoginToken', { username: 'rpc-smoke-signing-practitioner', roles: ['healthcare practitioner'] });
    practitionerToken = minted.token;
  }
  return practitionerToken;
}

// Returns the authorization code for `clientId`, issued for `redirectUri`.
export async function approveAtPicker(clientId, redirectUri, scope) {
  const result = await rpcCall('oauth.completeWithPatient', {
    clientId: clientId,
    patientId: 'rpc-test-patient-mongo',
    patientFhirId: 'rpc-test-patient',
    state: 'rpc-test-state',
    redirectUri: redirectUri,
    scope: scope || 'patient/Observation.rs'
  }, { token: await practitionerLoginToken() });
  return new URL(result.redirectUrl).searchParams.get('code');
}
