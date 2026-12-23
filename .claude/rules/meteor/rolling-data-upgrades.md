---
paths:
  - "server/**"
  - "**/server/**"
  - "imports/api/**"
  - "imports/lib/**"
  - "imports/collections/**"
---

# Rolling Data Upgrades

## The rule

Honeycomb has no migration runner and no schema versions. When the stored
shape of a record has to change, the change ships as a **rolling upgrade**:
the code tolerates both shapes for a while, and the data converges on its own.
A deployment is never required to stop, run a script, and start again.

Four steps, in this order:

1. **Read both.** Every reader accepts the old shape and the new one. Try the
   new shape first.
2. **Write new.** Every writer writes only the new shape. Nothing creates
   old-shape data any more.
3. **Converge.** A reader that meets an old-shape record converts it on the
   spot, and an idempotent pass at startup converts whatever nobody touches.
   The startup pass logs how many records it converted and how many remain.
4. **Remove the old reader, later.** Once every deployment's boot log shows
   zero remaining, a later release deletes the old-shape code path.

## What each step needs

- **One module owns both shapes.** Put the field names, the lookup that tries
  both, the storage transform and the conversion in a single pure helper under
  `server/lib/`, with unit tests for each shape. Call sites never spell out
  the old field themselves. Reference: `server/lib/storedSecrets.js`.
- **The startup pass is safe to run every boot.** A converted record must no
  longer match its selector. It must not block startup, and a failure is
  logged as an error, never swallowed. Reference:
  `server/startup/convertStoredSecrets.js`.
- **The boot log carries the count.** `{ converted, remaining }` at info, so
  "is it safe to drop the old reader" has an answer anyone can read.
- **A malformed value never becomes a query.** A lookup helper returns nothing
  for an absent or non-string value; it does not build a selector that would
  match records where the field is missing.
- **Writes that depend on a value check both shapes.** A conditional update
  ("only while the record still holds this code") uses a selector that matches
  either shape, or it silently stops matching old records.
- **Everything that lists the field learns the new name**: publication strip
  lists, indexes, schema files, `$unset` lists, "has a value" queries.
- **Tests cover the old shape on purpose.** Plant an old-shape record and
  prove it still works, converts on use, converts in the startup pass, and
  that a second pass changes nothing. Reference:
  `tests/rpc/methods/storedSecrets.test.mjs`.

## ❌ WRONG

```javascript
// A one-off script someone has to remember to run
// scripts/migrate-tokens.js  →  "run this before deploying"

// A reader that only knows the new shape: old records stop working at deploy
const client = await OAuthClients.findOneAsync({ access_token_hash: hash });

// A writer that still writes the old shape "for compatibility"
await OAuthClients.updateAsync({ _id }, { $set: { access_token: token, access_token_hash: hash } });
```

## ✅ CORRECT

```javascript
// One helper tries the new shape, then the old, and converts on a hit
const client = await storedSecrets.findRecordHolding(OAuthClients, 'access_token', bearerToken);

// Writers go through the storage transform: hash in, plain field removed
await OAuthClients.updateAsync({ _id }, storedSecrets.storageModifier({ access_token: token }));
```

## When this is not enough

A change that cannot be read both ways (the old value cannot be derived from
the new, and both cannot be kept) needs a decision from the operator, not a
rolling upgrade. Say so and stop; do not invent a one-way conversion.

## Related

- `.claude/rules/meteor/v3-async.md`
- First use: security sweep 2026-12-22, H-1 (OAuth tokens and client secrets
  stored as hashes).
