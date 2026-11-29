// server/lib/portraitPrompt.js
//
// Pure prompt composition for generated portraits. Layers, in order:
// core base instructions → house style (settings) → package fragments →
// the person's own prompt. Everything except the person's words becomes
// `instructions`, so a provider can send it as a system instruction.
//
// CommonJS on purpose: loaded by the Meteor server (default import) and by
// `node --test` on CI's node 20. See server/lib/writeSanitization.js.

const PORTRAIT_BASE_PROMPT = [
  'Create a single illustrated portrait of one person.',
  'Square composition, head and shoulders, the face clearly visible and centered.',
  'It is an illustration, not a photograph.',
  'No text, lettering, captions, borders, frames, or watermarks in the image.'
].join(' ');

const MAX_USER_PROMPT_LENGTH = 600;
const DEFAULT_USER_PROMPT = 'A portrait of this settler.';

function cleanText(value) {
  if (typeof value !== 'string') { return ''; }
  return value.trim();
}

function composePortraitPrompt(input) {
  const options = input || {};
  const parts = [];
  const layers = [];

  const base = cleanText(options.basePrompt) || PORTRAIT_BASE_PROMPT;
  parts.push(base);
  layers.push('base');

  const houseStyle = cleanText(options.houseStyle);
  if (houseStyle) {
    parts.push(houseStyle);
    layers.push('houseStyle');
  }

  const fragments = Array.isArray(options.fragments) ? options.fragments : [];
  fragments.forEach(function(fragment) {
    const text = cleanText(fragment && fragment.text);
    if (text) {
      parts.push(text);
      layers.push(String((fragment && fragment.name) || 'unnamed'));
    }
  });

  const userPrompt = cleanText(options.userPrompt).slice(0, MAX_USER_PROMPT_LENGTH);
  if (userPrompt) { layers.push('user'); }

  return {
    instructions: parts.join('\n\n'),
    prompt: userPrompt || DEFAULT_USER_PROMPT,
    layers: layers
  };
}

module.exports = { composePortraitPrompt, PORTRAIT_BASE_PROMPT, MAX_USER_PROMPT_LENGTH };
