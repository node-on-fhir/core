# Signing configuration

How the server decides what it will sign with its own key, and the settings an
operator controls. The key itself is `settings.private.x509.privateKey`; it is
never sent to a browser and never belongs in a tracked settings file.

## Who may ask the server to sign

| Method or route | Rule |
|---|---|
| `udapCore.signJwt` (alias `generateAndSignJwt`) | Signed-in `admin` or `sysadmin`. The caller may set the `typ`, `kid` and `x5c` header fields; the server sets `alg`. |
| `udapCore.generateCertificate` (alias `generateCertificate`) | Signed-in `admin` or `sysadmin`. |
| `rfc7523.generateJwtAssertion` | Signed-in `admin` or `sysadmin`. |
| `udap.signJwt` (provider-directory package) | Signed-in `admin` or `sysadmin`. |
| `udapCore.generateClientAssertionJwt` | No login required; signs only for a configured target (next section). |
| `POST /generateAndSignJwt` | Test utility, off by default (last section). |

A role is accepted from the `roles` array on the user document or from
`alanning:roles`.

## Outbound client assertions: configured targets only

When this server acts as a SMART or backend-services **client** of another
FHIR server, it authenticates with a signed client assertion (RFC 7523). The
browser asks for that assertion during the token exchange, before any user is
signed in, so the method cannot require a login. Instead:

> The server signs a client assertion only when the requested **client id**
> and **audience** both match one entry of `settings.public.smartOnFhir`.
> Anything else is refused with `not-authorized`.

For each entry, the audience is that entry's token endpoint, resolved in this
order (the same order the client uses):

1. `token_endpoint`
2. `tokenUri`
3. `fhirServiceUrl` with `/api/FHIR/R4` replaced by `/oauth2/token`

The comparison is exact: same scheme, host, path and trailing slash. The
audience must be `https`, except `http` on `localhost`, `127.0.0.1` or `[::1]`
for local development. The assertion lifetime is at most 300 seconds whatever
the caller asks for.

### Settings

```json
{
  "public": {
    "smartOnFhir": [
      {
        "vendor": "Example EHR",
        "client_id": "your-registered-client-id",
        "fhirServiceUrl": "https://ehr.example.org/api/FHIR/R4",
        "iss": "https://ehr.example.org/api/FHIR/R4",
        "token_endpoint": "https://ehr.example.org/oauth2/token",
        "redirect_uri": "./patient-quickchart",
        "scope": "launch/patient patient/*.read"
      }
    ]
  }
}
```

Set `token_endpoint` explicitly whenever the token endpoint is not at
`/oauth2/token` beside an `/api/FHIR/R4` base. Take the value from the other
server's `.well-known/smart-configuration`. `settings/settings.fhir.smart.json`
is a working example.

Two entries may share a `client_id` (the same registration against two
servers); each is matched with its own token endpoint.

### Signing the assertion with ML-DSA

An entry signs with RS256 unless it names another algorithm:

```json
{
  "vendor": "Care Commons",
  "client_id": "the-client-id-the-other-server-issued",
  "token_endpoint": "https://other-node.example.org/oauth/token",
  "client_assertion_signing_alg": "ML-DSA-87"
}
```

- Accepted values are `RS256`, `ML-DSA-44`, `ML-DSA-65` and `ML-DSA-87`.
  Anything else makes the server refuse to sign for that entry.
- An ML-DSA assertion is signed with the server's `clientAssertion` ML-DSA key
  (`settings.private.mlDsa.keys.clientAssertion`, below) and names that key's
  `kid`. The key's parameter set must be the one the entry asks for.
- There is no fallback. If the key is missing or of another parameter set,
  the server signs nothing for that entry; it does not sign with RSA instead.
- A key supplied by the caller is not accepted for an ML-DSA entry.
- The other server must hold this key's public half. It is published in this
  server's JWK Set (`/.well-known/jwks.json`) as an `AKP` key; give it to the
  other server at client registration, inline as `jwks` or by `jwks_uri`.

The whole procedure for two nodes is in
[Two nodes exchanging with ML-DSA-87](#two-nodes-exchanging-with-ml-dsa-87).

### When a launch stops working

A refused assertion is logged on the server as
`client assertion refused: not a configured target` with the reason:

| Reason | Fix |
|---|---|
| no targets are configured | Add a `settings.public.smartOnFhir` entry. |
| client id is not a configured target | The `client_id` in settings differs from the one being launched. |
| audience is not the token endpoint configured for this client id | Add or correct `token_endpoint` on the entry. |
| audience must be an https URL | The token endpoint is plain `http` on a non-local host. |

Settings are read at start-up; restart the server after changing them.

## The test signing route

`POST /generateAndSignJwt` signs a posted `{ jwtHeader, jwtPayload }` with the
server key. It exists to prove signing works during testing. It answers `404`
unless the server was started with:

```bash
HONEYCOMB_TEST_SIGNING_ROUTE=true meteor run --settings <settings file>
```

The variable is ignored when `NODE_ENV=production`. When enabled, the request
must carry `Authorization: Bearer <login token>` for an `admin` or `sysadmin`.
The application does not use this route.

## Inbound Provenance signatures

A Provenance resource can carry a signature (`signature[0].data`, a compact
JWS, RS256) over the record it vouches for. The server acts on that signed
record only when the signature verifies against a key it trusts:

- its own public key, `settings.private.x509.publicKey`, and
- any PEM public keys listed in `settings.private.fhir.provenanceTrustedPublicKeys`.

```json
{
  "private": {
    "fhir": {
      "provenanceTrustedPublicKeys": [
        "-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----\n"
      ]
    }
  }
}
```

With no trusted key configured, nothing verifies.

| Input | Signature verifies | Signature does not verify |
|---|---|---|
| `POST [base]/Provenance` | The Provenance is stored. Its signed payload is also stored if it is an Organization, Practitioner, PractitionerRole, Location, Endpoint, HealthcareService, OrganizationAffiliation, InsurancePlan or Network and no record with that id exists. | The Provenance is stored; the payload is not acted on. |
| `x-provenance` request header | The header's Provenance is stored. | The header is ignored; the request carries on. |

Public keys are not secrets, but treat the list as a trust decision: every key
on it can create directory records on this server.

## Outbound requests to caller-supplied addresses

Several flows make the server fetch an address that came from outside: a
registered client's `jwks_uri`, a UDAP `.well-known/udap` document, a software
statement's destination, the RFC 7523 backend-services helpers and the proxy
relay. The server refuses loopback, private-network, link-local and internal
hostnames for all of them, and any URL that is not `http(s)` or that carries
credentials.

| Setting | Effect |
|---|---|
| `settings.private.fhir.outboundFetchAllowlist` | Optional list of hostnames. When set, only those hosts and their subdomains may be fetched. |
| `settings.private.fhir.allowPrivateOutboundUrls` | Development opt-in. `true` allows loopback and private targets (a local Inferno, a local test server). Ignored when `NODE_ENV=production`. |
| `settings.private.fhir.udapFetchAllowlist` | Existing allowlist for certificate and revocation-list fetches during UDAP registration. |

A local Inferno whose `jwks_uri` is on `localhost` needs the development
opt-in; without it the client's assertions are rejected because its keys
cannot be fetched.

## UDAP trust anchors

A UDAP client signs its software statement (and later its client assertions)
with a key whose certificate travels in the `x5c` header. The server accepts
that certificate only when it chains to a trust anchor:

```json
{
  "private": {
    "x509": {
      "trustAnchors": [
        "-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----\n"
      ]
    }
  }
}
```

| `trustAnchors` | Outside production | In production (`NODE_ENV=production`) |
|---|---|---|
| one or more PEM certificates | those anchors | those anchors |
| empty or absent | the bundled EMR Direct **test** CA | no anchors: every UDAP client certificate is refused |

The server logs which source is in use at start-up (`UDAP trust anchors`).
A trust store is built for each validation from the anchors alone; a
certificate received in a request, or fetched from an address named in one
(`authorityInfoAccess`), is only an untrusted link in the chain. The chain
must verify up to an anchor with every certificate inside its validity
period, and when the client certificate lists URIs in its `subjectAltName`,
the statement's `iss` must be one of them.

Trust anchors are public certificates, not secrets, but the list decides who
can register as a UDAP client: add a certificate authority only when you
mean to trust every client it issues to.

## ML-DSA (post-quantum) signing keys

The server can sign with ML-DSA (FIPS 204; JOSE algorithms `ML-DSA-44`,
`ML-DSA-65`, `ML-DSA-87` from RFC 9964) as well as with its RSA key. ML-DSA
needs Node 24.7 or later; the server logs a `post-quantum smoke check` line at
start-up that says whether its runtime has it.

ML-DSA keys live in settings beside `private.x509`, **one key per purpose**:

```json
{
  "private": {
    "x509": { "...": "the existing RSA key and certificate" },
    "mlDsa": {
      "keys": {
        "oauth":      { "algorithm": "ML-DSA-87", "privateKey": "<PKCS#8 PEM, as written by the key generator>" },
        "auditEvent": { "algorithm": "ML-DSA-87", "privateKey": "..." },
        "provenance": { "algorithm": "ML-DSA-87", "privateKey": "..." },
        "clientAssertion": { "algorithm": "ML-DSA-87", "privateKey": "..." }
      }
    }
  }
}
```

| Purpose | Signs |
|---|---|
| `oauth` | OAuth / OpenID Connect tokens issued by this server |
| `auditEvent` | AuditEvent signatures |
| `provenance` | Provenance signatures |
| `clientAssertion` | Client assertions this server presents to another server, for entries that ask for ML-DSA |

- `privateKey` is a PKCS#8 PEM. An ML-DSA private key in this form is short
  (the 32-byte seed). `privateJwk`, an `AKP` JWK that includes `priv`, is
  accepted instead.
- `algorithm` is optional. When present it must match the key, which catches
  a key pasted under the wrong entry.
- A purpose that is left out has no ML-DSA key; nothing else changes.
- The same key under two purposes is refused for both. A signature made for
  one purpose must never verify as another's.
- These are secrets. Keep them in a settings file that is not committed, the
  same as `private.x509.privateKey`. They are never stored in the database.

At start-up the server logs one line per loaded key with its purpose,
algorithm and `kid` (the RFC 9964 thumbprint of the public key), and a warning
for any entry it could not use. It never logs the key.

### Generating ML-DSA keys

On the server-configuration page (`/server-configuration`), the card
**Post-quantum signing keys (ML-DSA)** generates one key per purpose on the
server and shows them once, as the `mlDsa` block to paste under `private`.
Choose the parameter set first (ML-DSA-87 by default), copy the snippet into a
settings file that is not committed, and restart the server. The page needs
the `admin` or `sysadmin` role.

The server does not keep the generated keys: they are not stored in the
database and not written to the log (the log records the purpose, algorithm
and `kid` of each). If the snippet is lost, generate new keys.

The same thing from a script, with an administrator's login token:

```bash
curl -s -X POST "$ROOT_URL/api/rpc" \
  -H "Content-Type: application/json" -H "Authorization: Bearer $LOGIN_TOKEN" \
  -d '{"jsonrpc":"2.0","id":1,"method":"serverConfiguration.generateMlDsaKeys","params":{"algorithm":"ML-DSA-87"}}'
```

### Choosing the algorithm per flow, at run time

Having an ML-DSA key does not change what a flow signs with. Each flow keeps
its current algorithm (RSA with SHA-256, `RS256`) until someone switches it,
and it can be switched back the same way, with no deploy and no restart.

| Flow | Default | ML-DSA key it would use |
|---|---|---|
| `auditEvent` | `RS256` | `private.mlDsa.keys.auditEvent` |
| `provenance` | `RS256` | `private.mlDsa.keys.provenance` |

Three places are consulted, the first that is set wins:

1. the run-time choice (stored in the database, changed with the methods below);
2. `settings.private.signing.algorithms.<flow>`;
3. the flow's default.

```bash
# what each flow uses now, and what it can be switched to
curl -s -X POST "$ROOT_URL/api/rpc" -H "Content-Type: application/json" -H "Authorization: Bearer $LOGIN_TOKEN" \
  -d '{"jsonrpc":"2.0","id":1,"method":"serverConfiguration.getSigningAlgorithms","params":{}}'

# switch AuditEvent signatures to ML-DSA-87
curl -s -X POST "$ROOT_URL/api/rpc" -H "Content-Type: application/json" -H "Authorization: Bearer $LOGIN_TOKEN" \
  -d '{"jsonrpc":"2.0","id":1,"method":"serverConfiguration.setSigningAlgorithm","params":{"flow":"auditEvent","algorithm":"ML-DSA-87"}}'

# switch back ("algorithm": null clears the run-time choice instead)
curl -s -X POST "$ROOT_URL/api/rpc" -H "Content-Type: application/json" -H "Authorization: Bearer $LOGIN_TOKEN" \
  -d '{"jsonrpc":"2.0","id":1,"method":"serverConfiguration.setSigningAlgorithm","params":{"flow":"auditEvent","algorithm":"RS256"}}'
```

Both methods need the `admin` or `sysadmin` role.

- A switch is refused when it could not take effect: no ML-DSA key for that
  flow, or a key of another parameter set. The algorithm named must be the
  one the flow's key is.
- A switch takes effect at once on the server that received it and within
  about 15 seconds on other instances.
- If a choice later stops being possible (the key is removed from settings),
  the flow signs with its default again and the server logs a warning. A
  setting never stops signing.
- Records signed before a switch stay verifiable: verification uses the
  algorithm and key each record names.

### AuditEvent signatures

Every audit event carries a tamper-evidence signature over a fixed subset of
its fields, with the id of the key that made it. With the `auditEvent` flow on
its default the signature is RSA with SHA-256 from `private.x509.privateKey`,
exactly as before. With the flow switched to ML-DSA it is a compact JWS made
with `private.mlDsa.keys.auditEvent`, and the key id is that key's `kid`.

- Events signed either way verify side by side; switching the flow does not
  touch stored events.
- A server with no `private.x509` key can still sign audit events once the
  flow is switched to ML-DSA.
- If ML-DSA signing fails while the flow is switched, the event is signed
  with the RSA key instead (when there is one) and an error is logged.
- When an ML-DSA audit key is replaced, list the old key's public JWK under
  `settings.private.mlDsa.retiredPublicJwks` so the events it signed keep
  verifying:

```json
{ "private": { "mlDsa": { "retiredPublicJwks": [ { "kty": "AKP", "alg": "ML-DSA-87", "kid": "...", "pub": "..." } ] } } }
```

An ML-DSA-87 signature is about 6.5 KB of text per event, against about 350
characters for RSA. Use a smaller parameter set for the audit key if the
size of the audit log matters more than the security margin.

### Provenance signatures

A FHIR read can return an `x-provenance` response header: a Provenance
resource whose `signature[0].data` is a compact JWS over the record. With the
`provenance` flow on its default the JWS is `RS256` from
`private.x509.privateKey`, as before. With the flow switched to ML-DSA it is
signed with `private.mlDsa.keys.provenance` and its header names that key's
`kid`.

Inbound Provenance signatures verify against:

- `private.x509.publicKey` (RS256);
- this server's own ML-DSA provenance key;
- every entry of `private.fhir.provenanceTrustedPublicKeys`, which may be PEM
  public keys (RS256) or public AKP JWKs (ML-DSA):

```json
{ "private": { "fhir": { "provenanceTrustedPublicKeys": [
  "-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----",
  { "kty": "AKP", "alg": "ML-DSA-65", "pub": "..." }
] } } }
```

RS256 Provenances keep verifying whatever the flow is set to. A key verifies
only its own algorithm.

Size: an ML-DSA-87 Provenance for a small record is close to 9 KB, and it
travels in a response header. Many proxies and clients refuse headers over
8 KB. Check what sits in front of the server, or use a smaller parameter set
for the provenance key, before switching this flow where clients read the
header.

## Two nodes exchanging with ML-DSA-87

Two Node on FHIR servers can authenticate to each other, and vouch for records,
with ML-DSA-87 (the CNSA 2.0 parameter set). Below, **A** is the node that
calls and signs (a Chronicle workstation, say) and **B** is the node that
receives and verifies (a Care Commons server).

Both nodes need a runtime with ML-DSA: Node 24.7 or later. Check the
`post-quantum smoke check` line each one logs at start-up.

### 1. A: generate keys

On A's server-configuration page, generate ML-DSA-87 keys and paste the `mlDsa`
block into A's settings file (see [Generating ML-DSA keys](#generating-ml-dsa-keys)).
Restart A. Its log lists each key's purpose and `kid`; the two that matter
here are `clientAssertion` and `provenance`.

### 2. A: read its public keys

`GET /.well-known/jwks.json` on A returns its public keys. The ML-DSA ones are
the entries with `"kty": "AKP"`; match them to the `kid`s from A's log.

### 3. B: register A as a client

Register A at B with its `clientAssertion` public key:

```bash
curl -s -X POST "$B/oauth/registration" -H "Content-Type: application/json" -d '{
  "client_name": "Chronicle workstation",
  "grant_types": ["client_credentials"],
  "token_endpoint_auth_method": "private_key_jwt",
  "scope": "system/Patient.rs",
  "jwks": { "keys": [ { "kty": "AKP", "alg": "ML-DSA-87", "kid": "...", "pub": "...", "use": "sig" } ] }
}'
```

B answers with a `client_id`. B accepts an assertion for this client only when
it is signed by that key, with that algorithm.

### 4. A: add B as a target

```json
{
  "public": {
    "smartOnFhir": [
      {
        "vendor": "Care Commons",
        "client_id": "<the client_id B issued>",
        "fhirServiceUrl": "https://b.example.org/baseR4",
        "token_endpoint": "https://b.example.org/oauth/token",
        "client_assertion_signing_alg": "ML-DSA-87",
        "tokenExchange": { "method": "client_credentials", "clientAuth": "jwt_bearer" }
      }
    ]
  }
}
```

Take `token_endpoint` from B's `/.well-known/smart-configuration`; the match is
exact. From here, the client assertions A's SMART client makes for B
(`udapCore.generateClientAssertionJwt`, used by the `jwt_bearer` and
`client_credentials` token exchanges) are ML-DSA-87, and B's token endpoint
issues A an access token in exchange.

The backend-authentication test page (`rfc7523.generateJwtAssertion`) is a
separate signing path and still signs with RS256.

### 5. Provenance, in either direction

To have A's Provenance signatures accepted by B:

1. On A, switch the `provenance` flow to `ML-DSA-87`
   (see [Choosing the algorithm per flow](#choosing-the-algorithm-per-flow-at-run-time)).
2. On B, add A's `provenance` public key (the `AKP` JWK from step 2) to
   `settings.private.fhir.provenanceTrustedPublicKeys`.

B then acts on a Provenance from A only when its ML-DSA-87 signature verifies,
and only for the directory resource types listed under
[Inbound Provenance signatures](#inbound-provenance-signatures).

### What to check before relying on it

- **What the token may read** is decided by B's consent and access-control
  records, not by the signature. A node with none initialised answers FHIR
  reads with `501`.
- **Size.** An ML-DSA-87 client assertion is about 6.5 KB and travels in a
  form body. A signed Provenance for a small record is close to 9 KB and can
  travel in the `x-provenance` response header; check proxy header limits.
- **Transport is separate.** These are signatures. Whether the connection
  between the nodes uses a post-quantum key exchange depends on what
  terminates TLS in front of each node.
