# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased] — Post-quantum signatures, Meteor 3.5.5

Meteor 3.5.5 on Node 24, a tightened signing and OAuth surface, and ML-DSA
(FIPS 204, RFC 9964) signatures as an option beside the existing algorithms.
Nothing switches to ML-DSA by itself. See `docs/SIGNING-CONFIGURATION.md`.

### Added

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

### Changed

- **Meteor 3.5.5 / Node 24.22.3**; CI images and `.nvmrc` on the same Node
  line; `engines.node >= 24.7.0`.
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

### Removed

- Private keys, client secrets and signed tokens from server logs and from the
  OAuth client publication.
- The built-in default for the Basic-auth system secret; one must be
  configured.

### Upgrade notes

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
  (`_build` belongs to the rspack plugin), and the shell needs an Electron
  whose built-in Node is 24.7 or later (Electron 45 is used).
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
