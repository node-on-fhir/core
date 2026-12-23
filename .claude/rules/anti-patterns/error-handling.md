# Anti-Pattern: Undocumented or Silent `catch {}` Blocks

## The Problem

Silent `catch` blocks (`catch (e) {}`, `.catch(() => {})`, or log-only `catch` blocks on state-mutating paths) hide broken migrations, dropped writes, and failed RPC calls while the UI continues rendering as if everything succeeded.

A 2026-12-17 AST audit of Honeycomb's core app found 56 empty `catch` blocks (92.9% from AI-co-authored commits) and several live bugs hidden by swallowed errors — including `SafeNoAuth.js` silently swallowing Meteor v3 sync `AuditEvents.insert()` failures and AI-migrated RPC handlers preserving `// original callback silently ignored errors`.

## The Rule

1. **Never leave a bare, undocumented empty `catch {}` or `.catch(() => {})`.**
2. **If a `catch` block is an intentional defensive guard, it MUST carry a concise inline comment explaining *why* the failure is safe to ignore.**
   - Acceptable defensive guards (with comment):
     - `localStorage` / `sessionStorage` in private browsing or restricted webviews
     - `process.stderr.write` inside logger failure fallbacks
     - `decodeURIComponent` / `JSON.parse` fallthrough when invalid input is handled on the next line
     - Idempotent third-party library registration (e.g., Cornerstone tool already registered)
3. **Never swallow failures on security, database, auth, or user-facing RPC paths.**
   - **Server DB/auth/security writes:** Re-throw, return a `5xx`/`4xx` response, or fail closed. Never return HTTP `200 { success: true }` after catching a failed metadata/authorization write.
   - **Client RPC / Meteor method calls:** Log via `Logger` / `console.error` and surface error state (or explicitly reset loading state) rather than ignoring the rejection.
   - **When migrating legacy callbacks (`Meteor.call(..., (err, res) => ...)` to `async/await`):** Do **not** preserve silent error-ignoring with `// original callback silently ignored errors` — fix the error handling as part of the migration.

## ❌ WRONG Patterns

```javascript
// Undocumented empty catch
try {
  await saveMetadata();
} catch (err) {}

// Swallowing a failed DB/security write and returning 200
try {
  await filesCollection.updateOne({ _id }, { $set: { 'metadata.patientId': explicitPatientId } });
} catch (err) {
  console.warn('Failed to set patientId:', err.message);
}
res.writeHead(200);

// Preserving silent failure during async/RPC migration
try {
  const result = await Meteor.rpc('getServerConfig');
  setConfig(result);
} catch (error) {
  // original callback silently ignored errors
}

// Bare empty promise catch
Meteor.rpc('referenceRanges.resolveBatch', payload)
  .then(applyRanges)
  .catch(() => {});
```

## ✅ CORRECT Patterns

```javascript
// Documented defensive guard on non-fatal browser storage
try {
  window.localStorage.setItem(THEME_KEY, value);
} catch (err) {
  // Defensive guard: private browsing / quota exceeded — theme still works in-memory.
}

// Fail closed on server metadata/auth writes
try {
  await filesCollection.updateOne({ _id }, { $set: { 'metadata.patientId': explicitPatientId } });
} catch (err) {
  log.error('[DicomEndpoints] Failed to persist patientId:', err.message);
  res.writeHead(500, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Failed to assign patient to uploaded file' }));
  return;
}

// Surface or log client RPC failures
try {
  const result = await Meteor.rpc('getServerConfig');
  setConfig(result);
} catch (error) {
  console.error('[ServerConfigurationPage] getServerConfig failed:', error);
}
```
