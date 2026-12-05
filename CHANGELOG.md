# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Fixed

- The server-configuration and UDAP registration pages can show the server
  certificate's JWK again. `udapCore.getJwkFromCertificate` threw on every call
  and returned nothing; it now reads the key with `node:crypto`, returns `n`
  and `e` in base64url, and uses the same default `kid` as the published JWK
  Set. The published JWK Set itself was not affected.

## [post-quantum] — 2026-12-04

Meteor 3.6.2 on Node 26, a tightened signing and OAuth surface, and ML-DSA
(FIPS 204, RFC 9964) signatures as an option beside the existing algorithms.
Nothing switches to ML-DSA by itself. See `docs/SIGNING-CONFIGURATION.md`.

The release also clears the dependency and code-scanning backlog: every open
Dependabot alert and CodeQL finding is resolved, apart from two alerts for a
test-only package that has no fixed version.

### Added

- Inferno (g)(10) session report of 2026-12-05 (suite 8.1.0, PASS) in
  `certification/inferno-reports/`, run against this release.
- **ML-DSA signing keys** — one key per purpose (`oauth`, `auditEvent`,
  `provenance`, `clientAssertion`) loaded from `settings.private.mlDsa.keys`; new keys default to
  ML-DSA-87 and can be generated from the server-configuration page. Their
  public keys are published in the JWK Set as `AKP` keys.
- **Per-flow signing algorithm** — AuditEvent and Provenance signatures stay on
  RS256 until an admin or sysadmin switches the flow
  (`serverConfiguration.setSigningAlgorithm`), and can be switched back, at run
  time with no deploy. Records signed either way keep verifying.
- **ML-DSA client assertions** — a `settings.public.smartOnFhir` entry that
  sets `client_assertion_signing_alg` to an ML-DSA parameter set has its
  outbound client assertion signed with the new `clientAssertion` ML-DSA key.
  There is no fallback to RSA. `docs/SIGNING-CONFIGURATION.md` has the
  procedure for two nodes exchanging with ML-DSA-87.
- **ML-DSA verification** — client assertions and inbound Provenance signatures
  made with ML-DSA-44/65/87 are accepted; a key answers to exactly one
  algorithm.
- **One token module** — all JWT signing and verification goes through
  `server/lib/TokenSigner.js`.
- **Start-up check** that the runtime has ML-DSA and ML-KEM (`npm run
  test:pqc-smoke`).
- **UDAP trust anchors** from `settings.private.x509.trustAnchors`; outbound
  fetch allowlist and development opt-in settings.
- **`settings.private.fhir.security.additionalAudiences`**: a list of other FHIR
  base URLs the deployment answers on (a hosting alias, for example). The
  `/oauth/authorize` `aud` check accepts the server's own base URL or an exact
  match with one of these. Empty by default, so nothing changes unless it is set.

### Changed

- **`@node-on-fhir/reference-app` is now `@node-on-fhir/g10-certification`**,
  in `npmPackages/g10-certification`. Routes, component names and element ids
  are unchanged. Replace the old name in `EXTRA_WORKFLOWS` and run
  `npm install` once so the new `node_modules` link is created.
- The (g)(10) certification page keeps its open tab in the URL
  (`/g10-certification?tab=visual-inspection`), so a tab can be linked to and
  survives a reload. The Visual Inspection answers now start at Yes; review
  them before exporting the Inferno configuration and set any that does not
  hold to No. A configuration saved in the browser before this change has its
  untouched No answers moved to Yes once.
- **Meteor 3.6.2 / Node 26.13.1** (from Meteor 3.4 / Node 22, by way of
  3.5.5 / Node 24); CI images and `.nvmrc` on the same Node line;
  `engines.node >= 26.13.0`. Local development uses MongoDB 8.
- **Rspack 2** (`@rspack/core` 2.3, `@meteorjs/rspack` 3.0). `rspack.config.js`
  keeps the Rspack 1 handling of missing exports and of `.wasm` files.
- **react-router-dom 7.18**. The app uses the component router and the
  navigation hooks, which are unchanged.
- **fhirclient 3.0.2**, imported from `fhirclient/browser`. It no longer sends
  the `Authorization` header to origins other than the configured FHIR server.
- **dcmjs from npm**: `@dcmjs-org/dcmjs` and `@dcmjs-org/fhir` 1.1.0 replace
  the `libraries/dcmjs` submodule. A plain `npm install` is all a fresh clone
  needs.
- **xlsx 0.20.3**, installed from the SheetJS distribution because the npm
  registry copy has no fixed release.
- **Dependency updates** for security advisories across the tree, including
  `tar`, `ws`, `js-yaml`, `minimatch`, `glob`, `uuid`, `d3-color`,
  `follow-redirects`, `websocket-driver` and `meteor-node-stubs`.
- **Signing methods need the `admin` or `sysadmin` role**, sign only for
  configured targets, and no longer accept a caller-chosen algorithm.
- **Authorization-code grant**: the client is authenticated before tokens are
  issued; codes are single use, expire after ten minutes and are bound to the
  redirect URI; codes are issued only after a signed-in user approves.
- **Client-credentials grant**: assertion audience must be the token endpoint,
  lifetime at most five minutes, `jti` single use, scopes limited to those
  registered.
- **Token introspection** requires an authenticated caller.
- **UDAP**: certificate chains are validated against trust anchors, revocation
  lists are signature-checked, and a token request's certificate must be the
  registered one.
- **Inbound Provenance** is acted on only when its signature verifies against
  a trusted key.
- **Outbound requests** to client-supplied URLs pass a guard that refuses
  private and loopback addresses unless allowed in settings.
- Generated certificates are signed with SHA-256.
- JWT verification always names the accepted algorithms.
- **AuditEvents are written by the server only**; the collection takes no
  client-side insert, update or remove.
- **`x-provenance`** accompanies a single-resource read only when the read is
  granted, and is left off when the server has no Provenance signing key.
- **Audit exports** (`hipaa.exportAuditTrail`, `hipaa.auditEvents.exportCsv`)
  report malformed options as a validation error.

### Fixed

- An app the user authorizes again after revoking it gets working tokens.
  The revocation mark stayed on the client record, so every later token for
  that client was refused.
- The (g)(10) certification page registers three Inferno clients (confidential
  symmetric, public, confidential asymmetric) and exports a preset that uses
  each where Inferno expects it, with the introspection `Authorization` header
  filled in. One client registered as `client_secret_basic` can no longer
  stand in for a public or `private_key_jwt` client at the token endpoint.
- A patient-scoped app can read a `Medication` that a `MedicationRequest`
  points to. Medication is outside the FHIR patient compartment and is now
  authorized by scope alone, like Location and Organization.
- The URL pattern in the SMART Web Messaging schemas no longer backtracks
  exponentially on crafted input.
- Narrative text extracted for questionnaire prefill leaves no markup behind
  and decodes each HTML entity once.
- Names read from imported files and settings paths are never used as
  `__proto__`, `constructor` or `prototype` keys.
- Routes for resource types enabled in settings, but absent from the built-in
  collection list, find their collection.

### Removed

- Private keys, client secrets and signed tokens from server logs and from the
  OAuth client publication.
- The built-in default for the Basic-auth system secret; one must be
  configured.
- The `libraries/dcmjs` submodule, its `postinstall` build and the `dcmjs:*`
  scripts.
- Unused packages: the npm `meteor` installer, `babelfhir-ts`,
  `@nightwatch/react` and `material-ui-rc-color-picker`.

### Upgrade notes

- **Local database.** Meteor 3.6 bundles MongoDB 8. A local database written
  by an earlier Meteor must have its feature compatibility version at 7.0
  before MongoDB 8 opens it; set it while still on the previous release, or
  run `meteor reset` if the local data is disposable. Databases reached
  through `MONGO_URL` are not touched.
- **Node 26.** Run `meteor npm install` after updating so native modules are
  rebuilt.
- **Workflow packages** that declare a `react-router-dom` peer of `^6` need
  the range widened to accept 7.
- **DICOM imports.** An imported `ImagingStudy.started` is date-only when the
  DICOM file states no UTC offset.
- Apps that relied on the old behaviour need changes: confidential clients must
  send their secret at the token endpoint, introspection callers must
  authenticate, and Backend Services assertions must use the token endpoint as
  `aud`.
- A client key (JWK) that names an `alg` is accepted only for that algorithm;
  a client signing RS384 with a key marked `RS256` is now refused.
- The default request-body limit is 50 MB (was 1000 MB); raise it with
  `settings.private.fhir.maxRequestBodySize` if large Bundles are posted.
- A local Inferno or other tool on a private address needs
  `settings.private.fhir.allowPrivateOutboundUrls`.
- Desktop shells: the Meteor bundle is built into `.desktop-build/meteor`
  (`_build` belongs to the rspack plugin). The bundle now targets Node 26;
  Electron 45, the version last tested, embeds Node 24.
- An ML-DSA-87 signature is about 6.5 KB. A Provenance signed with it can
  exceed 8 KB in the `x-provenance` response header; check proxy limits
  before switching that flow.

## [Unreleased] — CMS Connectathon 2026

Work prepared for the July 2026 CMS / PACIO Connectathon: new clinical workflow
packages, ONC 170.315 certification criteria, inpatient workflow support, and a
reorganization of the connectathon example data.

### Added

- **Real-Time Prescription Benefit (RTPB)** — `prescription-benefit` package for
  ONC 170.315(b)(4): benefit/alternatives lookup, a provider page, and
  inventory/responder libraries with example inventory data.
- **Decision Support Interventions (DSI)** — `decision-support` package for ONC
  170.315(b)(11), including a DSI initialization component.
- **`allergy-testing`** — new guided allergy-testing workflow package (route
  `/allergy-testing`).
- **Structured Data Capture** — standalone survey page, Likert-scale question
  type, a question-renderer registry, and reusable widget components.
- **PACIO inpatient workflow** — inpatient mode, admit/discharge, bed management,
  and manual RelatedPerson entry in `pacio-core` (new `BedsCollection`,
  publications, and server methods).
- **Patient share modal** — `imports/api/share` plus `ShareModalDialog` and its
  resolver, opened through the shared main-app dialog.
- **Server versioning card** — `ServerVersioningCard` surfaced on the vault-server
  configuration page.
- **Implantable devices** — device assets/library and the `DeviceUseStatements`
  SimpleSchema.
- **Deduplication** — `Deduplicator` library in `patient-matching` and a
  `useDeduplicator` hook + import-params panel in `data-importer`.
- **Print auditing** — `print-auditor` agent and `/audit-print` command for
  catching dark-on-paper / screen-chrome print hazards.

### Changed

- **PACIO example data reorganized** into per-patient folders
  (BetsySmithJohnson, VioletGartner, WilmaMarina) plus Organizations,
  Practitioners, and Questionnaires groupings, and a new
  `2026-07-cms-connectathon` FHIR set.
- Connectathon polish across `order-catalog`, `secure-messaging`,
  `quality-measures`, and `admin-tools`.
- Registered the new workflow packages in `workflows.json` / workspaces, wired
  collections in `server/main.js`, and added settings gating
  (`decisionSupport.seedSamples`, `survey`/PROMIS-10, `inpatientMode`).
- App chrome, theming, hotkeys, and documentation refreshed.
- `prescription-benefit` route normalized to the singular `/prescription-benefit`.

### Removed

- Per-package `FooterButtons` from `prescription-benefit` and
  `international-patient-summary` in favor of the shared footer.
- `personal-characteristics` relocated out of the tracked `npmPackages` tree into
  a private `extensions/` repo.

### Merged from `main`

- Access control migrated from `role-acl` to `@casl/ability`
  (`server/lib/CaslAccessControl.js`, `PermissionModel.js`, parity test +
  `test:acl` script).
- Dependency security overrides and bumps (axios, lodash, meteor-node-stubs,
  node-forge, ws; overrides for qs, hono, dompurify, protobufjs, and others).
