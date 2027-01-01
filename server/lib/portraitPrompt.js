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

function referenceBlendInstruction(stylization) {
  const num = Number(stylization);
  if (!Number.isFinite(num)) { return ''; }
  const level = Math.max(0, Math.min(100, num));
  if (level <= 24) {
    return 'Reference fidelity: stay very close to the reference photo — preserve exact facial features, expression, proportions, pose, and natural likeness with only subtle styling.';
  }
  if (level <= 54) {
    return 'Reference fidelity: preserve strong, recognizable facial likeness and expression from the reference photo while translating the portrait naturally into the described style.';
  }
  if (level <= 79) {
    return 'Reference fidelity: use the reference photo as recognizable inspiration for key features while leaning heavily into the described art style and creative details.';
  }
  return 'Reference fidelity: freely reimagine the subject in the described art style, taking only loose inspiration from the reference photo.';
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

  if (options.hasReferenceImage && options.stylization !== undefined && options.stylization !== null) {
    const blend = referenceBlendInstruction(options.stylization);
    if (blend) {
      parts.push(blend);
      layers.push('referenceBlend');
    }
  }

  const userPrompt = cleanText(options.userPrompt).slice(0, MAX_USER_PROMPT_LENGTH);
  if (userPrompt) { layers.push('user'); }

  return {
    instructions: parts.join('\n\n'),
    prompt: userPrompt || DEFAULT_USER_PROMPT,
    layers: layers
  };
}

module.exports = { composePortraitPrompt, referenceBlendInstruction, PORTRAIT_BASE_PROMPT, MAX_USER_PROMPT_LENGTH };
