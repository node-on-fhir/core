// imports/api/oauthClients/methods.js
//
// Admin helpers over the OAuthClients registry (mark verified, edit
// whitelisted client fields). They do NOT mint or validate tokens and are NOT
// part of the public OAuth dynamic client-registration flow (which lives in
// the OAuth server routes).
//
// AUTH: a signed-in admin or sysadmin only. A registration has no owner
// field (registration is anonymous; `user_id` on a record is the person who
// authorized the app, not someone entitled to edit its redirect URIs or key
// URL), so there is no owner path. The role check runs before the record
// lookup, so a caller without the role cannot probe which ids exist.

import { Meteor } from 'meteor/meteor';

import { OAuthClients } from '/imports/collections/OAuthClients';
import { userIsAdminOrSysadmin } from '/server/lib/requireSigningRole.js';
import clientAccessRules from '/server/lib/clientAccessRules.js';

// A client's role is what it acts as when it authenticates with HTTP Basic
// auth; only a verified client with a role is recognised there
// (server/lib/clientAccessRules.js). The list is fixed.
function requireAssignableRole(role) {
  if (!clientAccessRules.isAssignableClientRole(role)) {
    throw new Meteor.Error('validation-failed', 'role must be one of: ' + clientAccessRules.ASSIGNABLE_CLIENT_ROLES.join(', '));
  }
}

async function requireClientAdministrator(context, methodName) {
  if (await userIsAdminOrSysadmin(context.userId)) {
    return;
  }
  context.log.warn('OAuth client change refused: caller is not an admin or sysadmin', { method: methodName, userId: context.userId || null });
  throw new Meteor.Error('not-authorized', 'This action requires the admin or sysadmin role.');
}

Meteor.ServerMethods.define('oauthClients.validate', {
  allow: 'admin',
  description: 'Mark a registered OAuth client record as verified, optionally assigning its Basic-auth role',
  phi: false,
  positionalParams: ['oauthClientId'],
  schemaObject: {
    type: 'object',
    properties: {
      oauthClientId: { type: 'string' },
      role: { type: 'string' }
    },
    required: ['oauthClientId']
  }
}, async function(params, context){
  await requireClientAdministrator(context, 'oauthClients.validate');
  const verification = { verified: true };
  if (params.role !== undefined) {
    requireAssignableRole(params.role);
    verification.role = params.role;
  }
  const existing = await OAuthClients.findOneAsync({ _id: params.oauthClientId });
  if (!existing) {
    throw new Meteor.Error('not-found', 'OAuth client not found.');
  }

  context.log.info('Validating client', { _id: params.oauthClientId, role: verification.role || null, by: context.userId });
  const result = await OAuthClients.updateAsync(
    { _id: params.oauthClientId },
    { $set: verification }
  );
  return result;
});

Meteor.ServerMethods.define('oauthClients.update', {
  allow: 'admin',
  description: 'Update the whitelisted editable fields of a registered OAuth client',
  phi: false,
  positionalParams: ['oauthClientId', 'updateData'],
  schemaObject: {
    type: 'object',
    properties: {
      oauthClientId: { type: 'string' },
      updateData: { type: 'object' }
    },
    required: ['oauthClientId', 'updateData']
  }
}, async function(params, context){
  await requireClientAdministrator(context, 'oauthClients.update');
  const oauthClientId = params.oauthClientId;
  const updateData = params.updateData;

  const existing = await OAuthClients.findOneAsync({ _id: oauthClientId });
  if (!existing) {
    throw new Meteor.Error('not-found', 'OAuth client not found.');
  }

  // Only allow updating specific editable fields (client_id and client_secret are NOT editable)
  const allowedFields = [
    'client_name', 'scope', 'redirect_uris', 'grant_types', 'response_types',
    'token_endpoint_auth_method', 'pkce_enabled', 'pkce_method',
    'auth_request_method', 'launch_uri', 'jwks_uri', 'tos_uri', 'role'
  ];
  if (Object.hasOwn(updateData, 'role')) {
    requireAssignableRole(updateData.role);
  }

  const updates = {};
  allowedFields.forEach(function(field) {
    if (Object.hasOwn(updateData, field)) {
      updates[field] = updateData[field];
    }
  });

  if (Object.keys(updates).length === 0) {
    throw new Meteor.Error('no-fields', 'No valid fields to update.');
  }

  context.log.info('Updating client', { _id: oauthClientId, fields: Object.keys(updates) });
  const result = await OAuthClients.updateAsync(
    { _id: oauthClientId },
    { $set: updates }
  );
  return result;
});
