// server/lib/complianceMode.js
//
// HIPAA compliance mode — the switch that separates TECHNICAL-production (a
// deployed sandbox / connectathon / Inferno box that still needs synthetic-data
// and demo tooling) from CLINICAL-production (real PHI, locked down). The
// CareCommons assessment (2026-12-23) found the pacio settings conflated the
// two: a box running as `meteor` "production" still shipped Synthea utilities,
// practitioner-by-default registration, patient hard-delete and an open
// undeclared-method default. This module is the single floor-raising switch.
//
//   settings.private.compliance.hipaaMode  (boolean, default false)
//
// When ON it RAISES THE FLOOR — it never loosens anything a deployment set
// explicitly, it only tightens:
//   - synthetic-data utilities (synthea.*) are refused
//   - dev/debug tooling is refused (independent of the dev/prod build)
//   - undeclared server methods fail closed (undeclaredAccess -> 'deny')
//   - self-registration no longer grants clinician/practitioner by default
//   - patient hard-deletion is refused
// A sibling of assertSecureConfig.js's `sandboxAcknowledged`: that flag declares
// an intentionally-open technical sandbox; this one declares a locked clinical
// deployment. Default false keeps every existing sandbox (and the Nightwatch
// suite that runs against it) behaving exactly as before.
//
// Pure + CommonJS (dual-context: Meteor server bundle + `node --test` on CI).
// See memory dual-context-lib-must-be-cjs. TODO(node24): revert to ESM export.
const { get } = require('lodash');

const CLINICAL_DEFAULT_ROLES = ['user', 'patient'];

// Is clinical (HIPAA) compliance mode declared for this deployment?
function hipaaModeEnabled(settings) {
  return get(settings, 'private.compliance.hipaaMode') === true;
}

// May the synthetic-data (synthea.*) utilities run? The existing feature gate
// (public.enableSyntheaDbUtils) still decides outside HIPAA mode; HIPAA mode
// forces them off whatever the feature gate says.
function syntheaEnabled(settings) {
  if (hipaaModeEnabled(settings)) {
    return false;
  }
  return get(settings, 'public.enableSyntheaDbUtils') === true;
}

// May dev/debug tooling (test.*, debug.*, dev.* helpers) be registered/run?
// The caller still applies its own dev-build / ENABLE_TEST_METHODS gate; this
// only subtracts — HIPAA mode forbids them even on a development boot.
function devToolsAllowed(settings) {
  return !hipaaModeEnabled(settings);
}

// The effective access rule for a server method that declares no `allow:`.
// HIPAA mode forces fail-closed 'deny'. Otherwise the deployment's configured
// value (settings.private.rpc.undeclaredAccess) is returned unchanged, and
// `undefined` lets the method authorizer apply its own built-in default.
function effectiveUndeclaredAccess(settings) {
  if (hipaaModeEnabled(settings)) {
    return 'deny';
  }
  return get(settings, 'private.rpc.undeclaredAccess');
}

// May a Patient record be hard-deleted? HIPAA mode forbids it; otherwise the
// configured public.defaults.allowPatientDeletion decides (default false).
function patientHardDeleteAllowed(settings) {
  if (hipaaModeEnabled(settings)) {
    return false;
  }
  return get(settings, 'public.defaults.allowPatientDeletion') === true;
}

// The roles a newly self-registered account receives. HIPAA mode pins the
// least-privilege set regardless of a permissive sandbox default; otherwise the
// configured private.accounts.defaultRole is used (then the caller's own
// fallback when unset).
function effectiveDefaultRoles(settings) {
  if (hipaaModeEnabled(settings)) {
    return CLINICAL_DEFAULT_ROLES.slice();
  }
  const configured = get(settings, 'private.accounts.defaultRole');
  return Array.isArray(configured) ? configured.slice() : configured;
}

module.exports = {
  CLINICAL_DEFAULT_ROLES,
  hipaaModeEnabled,
  syntheaEnabled,
  devToolsAllowed,
  effectiveUndeclaredAccess,
  patientHardDeleteAllowed,
  effectiveDefaultRoles
};
