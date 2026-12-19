// imports/lib/onrampingChecklist.js
//
// What the /onramping setup checklist shows, worked out from plain facts.
// Dependency-free CommonJS so node --test can load it on a bare checkout.

// Services whose key counts as "an AI model key".
var AI_MODEL_PROVIDERS = ['anthropic', 'openai', 'google', 'xai'];

function hasAiModelKey(apiKeys) {
  var keys = Array.isArray(apiKeys) ? apiKeys : [];
  return keys.some(function(entry) {
    return Boolean(entry) && AI_MODEL_PROVIDERS.indexOf(entry.provider) !== -1;
  });
}

// facts: { apiKeys: [{ provider }], patientId: string }
function buildOnrampingChecklist(facts) {
  var input = facts || {};
  var items = [
    {
      id: 'demographics',
      title: 'Tell us about yourself',
      detail: 'Creates your own patient record and links it to this account.',
      done: Boolean(input.patientId)
    },
    {
      id: 'aiModelKey',
      title: 'Add support for language models',
      detail: 'Your own key for Anthropic, OpenAI, Google or xAI. It is stored on your account and used for features such as document scanning and chart summaries.',
      done: hasAiModelKey(input.apiKeys)
    }
  ];
  var remaining = items.filter(function(item) { return !item.done; }).length;
  return { items: items, remaining: remaining, complete: remaining === 0 };
}

module.exports = {
  AI_MODEL_PROVIDERS: AI_MODEL_PROVIDERS,
  hasAiModelKey: hasAiModelKey,
  buildOnrampingChecklist: buildOnrampingChecklist
};
