# @node-on-fhir/byollmk

Shared bring-your-own-LLM-key (BYOLLMK) UI picker, live model discovery, and zero-dependency HTTP completion runner for Honeycomb workflow packages.

## What it provides

- **Client**:
  - `LlmProviderPicker` — compact 3-mode selector (`Cloud API (BYOK)`, `Browser (WebLLM)`, `Ollama (Local)`), saved-key status from `/my-profile`, live provider model lists with featured chips + searchable dropdown, and autofill-safe key entry.
  - `runWebLlmCompletion` / `detectCachedWebLlmModels` — browser-side WebLLM execution.
  - Pure isomorphic libs: `lib/modelCatalog.js` and `lib/llmEndpoint.js`.
- **Server** (`./server`):
  - `byollmk.savedKeyStatus` — masked saved-key availability per cloud provider.
  - `byollmk.listModels` — live model discovery reusing core's `imports/lib/apiKeyChecks.js` endpoints (plus Ollama `/api/tags`), with a 15-minute server-side cache and curated fallback.
  - `byollmk.complete` — patient-access-bound, audited completion across Anthropic, OpenAI, Google Gemini, xAI, Ollama, and Azure OpenAI. Reads saved keys server-side via `Meteor.UserApiKeys`.
  - `Meteor.Byollmk` — server-side helper for sibling workflow packages.

## License

MIT
