# NodeOnFHIR (Quantum) Cookbook

Reference documentation and recipes for NodeOnFHIR (Quantum), generated from
the code in this repository.

This folder is self-contained. It has its own `package.json`, uses only Node
built-ins, and is not a workspace of the application. Nothing here is loaded
by the app.

## Layout

| Path | What it is |
|---|---|
| `reference/openrpc.json` | The RPC snapshot: every public server method, as OpenRPC. Generated. |
| `reference/rpc/` | The RPC reference, one page per namespace. Generated. |
| `reference/openrpc-ratchet.json` | Counts of undescribed methods. They may only go down. |
| `reference/seeds/` | Inputs harvested for later reference work. |
| `recipes/` | How-to guides. |
| `scripts/` | The generators. |
| `tests/` | Tests for the generators, and guards over the generated files. |
| `legacy-ig/` | The retired FHIR IG that used to live here. See `legacy-ig/RETIRED.md`. |

## Commands

Run from the repository root.

```bash
npm --prefix cookbook test             # generator tests and guards on the committed reference
npm --prefix cookbook run rpc:render   # rebuild reference/rpc/ from reference/openrpc.json
npm --prefix cookbook run rpc:profile  # list the packages in the documented profile
```

### Refreshing the RPC snapshot

The documented profile is core plus every tracked `@node-on-fhir/*` workflow
package. Boot it, then write the snapshot from the live registry:

```bash
# terminal 1 (port 3100 keeps it clear of a dev server on 3000)
EXTRA_WORKFLOWS="$(node cookbook/scripts/distributionProfile.mjs)" TEST_RUN=true ENABLE_SYNCED_CRON=false \
  meteor run --settings settings/settings.honeycomb.tdd.json --port 3100

# terminal 2
RPC_BASE_URL=http://localhost:3100 npm --prefix cookbook run rpc:snapshot
npm --prefix cookbook run rpc:render
npm --prefix cookbook test
```

`npm --prefix cookbook run rpc:check` compares the committed snapshot with a
running server and exits 1 when they differ.

Without a server, `npm --prefix cookbook run rpc:import` rebuilds the snapshot
from the repository's existing `docs/openrpc.json`. The current snapshot was
made this way, from the file as regenerated on 2026-12-16. That file came from
a boot whose package list was not recorded, so the snapshot has not yet been
produced from the documented profile.

Test fixtures (`rpcTest.*`) are always stripped, and the title is always
"NodeOnFHIR (Quantum)", whatever the server reports.

## Not wired up yet

- **Access, error codes and result schemas.** The server's `rpc.discover` does
  not report them yet, so every method page says access is "Not published by
  the server yet". The renderer already understands the fields (`x-auth`,
  `errors`, `result.schema`); they will appear once the server reports them.
- **Continuous integration.** Nothing runs these tests or the drift check
  automatically.
- **The other references.** Environment variables, settings, and the extension
  API are planned and not started.
- **A website.** The Markdown is meant to be read on GitHub for now.
