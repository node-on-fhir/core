// npmPackages/structured-data-capture/lib/enableWhen.js
//
// FHIR R4 Questionnaire.item.enableWhen evaluation.
//
// Dependency-free on purpose (no lodash, no Meteor) so it runs under plain
// `node --test` and can be shared by QuestionnaireUtils (rendering) and
// ValidationUtils (required-field checks) without the two drifting apart.
//
// R4 spells the expected value as answer[x] directly on the condition
// (`answerBoolean`, `answerCoding`, `answerDate`, ...). Older questionnaires in
// this repo nested it under `answer: { valueBoolean: ... }`; both are accepted.

const VALUE_SUFFIXES = [
  'Boolean', 'Decimal', 'Integer', 'Date', 'DateTime', 'Time',
  'String', 'Uri', 'Coding', 'Quantity', 'Reference'
];

// The comparable primitive inside a { value[x] } or { answer[x] } holder, or
// undefined when the holder carries none. Codings compare on system|code when
// both sides have a system, so a bare code still matches a qualified one.
function readTyped(holder, prefix) {
  if (!holder || typeof holder !== 'object') {
    return undefined;
  }
  for (let i = 0; i < VALUE_SUFFIXES.length; i++) {
    const suffix = VALUE_SUFFIXES[i];
    const raw = holder[prefix + suffix];
    if (raw !== undefined && raw !== null) {
      return { kind: suffix, raw: raw };
    }
  }
  return undefined;
}

// Expected value of an enableWhen condition (R4 answer[x], or legacy nested answer.value[x]).
export function conditionExpected(condition) {
  const direct = readTyped(condition, 'answer');
  if (direct) {
    return direct;
  }
  return readTyped(condition ? condition.answer : undefined, 'value');
}

function typedEqual(actual, expected) {
  if (!actual || !expected) {
    return false;
  }
  if (actual.kind === 'Coding' || expected.kind === 'Coding') {
    if (actual.kind !== expected.kind) {
      return false;
    }
    if (actual.raw.code !== expected.raw.code) {
      return false;
    }
    if (actual.raw.system && expected.raw.system) {
      return actual.raw.system === expected.raw.system;
    }
    return true;
  }
  if (actual.kind === 'Quantity' || expected.kind === 'Quantity') {
    return actual.kind === expected.kind
      && actual.raw.value === expected.raw.value
      && (actual.raw.code || actual.raw.unit) === (expected.raw.code || expected.raw.unit);
  }
  if (actual.kind === 'Reference' || expected.kind === 'Reference') {
    return actual.kind === expected.kind && actual.raw.reference === expected.raw.reference;
  }
  return actual.raw === expected.raw;
}

function comparable(typed) {
  if (!typed) {
    return undefined;
  }
  if (typed.kind === 'Quantity') {
    return typed.raw.value;
  }
  if (typed.kind === 'Coding' || typed.kind === 'Reference' || typed.kind === 'Boolean') {
    return undefined; // not ordered
  }
  return typed.raw;
}

function typedCompare(actual, expected, operator) {
  const a = comparable(actual);
  const b = comparable(expected);
  if (a === undefined || b === undefined) {
    return false;
  }
  switch (operator) {
    case '>': return a > b;
    case '<': return a < b;
    case '>=': return a >= b;
    case '<=': return a <= b;
    default: return false;
  }
}

// Depth-first search of a QuestionnaireResponse for the item with this linkId.
export function findResponseItem(response, linkId) {
  function search(items) {
    if (!Array.isArray(items)) {
      return null;
    }
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item && item.linkId === linkId) {
        return item;
      }
      const nested = search(item ? item.item : null);
      if (nested) {
        return nested;
      }
      // R4 also allows items nested under an answer.
      const answers = item && Array.isArray(item.answer) ? item.answer : [];
      for (let j = 0; j < answers.length; j++) {
        const underAnswer = search(answers[j] ? answers[j].item : null);
        if (underAnswer) {
          return underAnswer;
        }
      }
    }
    return null;
  }
  return search(response ? response.item : null);
}

// Evaluate one enableWhen condition against the response.
export function evaluateCondition(condition, response) {
  const target = findResponseItem(response, condition ? condition.question : undefined);
  const answers = (target && Array.isArray(target.answer) ? target.answer : [])
    .map(function(answer) { return readTyped(answer, 'value'); })
    .filter(Boolean);
  const operator = condition ? condition.operator : undefined;
  const expected = conditionExpected(condition);

  if (operator === 'exists') {
    const wantsAnswer = expected ? expected.raw === true : true;
    return wantsAnswer ? answers.length > 0 : answers.length === 0;
  }
  if (!expected) {
    return false;
  }
  switch (operator) {
    case '=':
      // True when ANY answer matches (covers repeating / multi-select targets).
      return answers.some(function(actual) { return typedEqual(actual, expected); });
    case '!=':
      // R4: true when an answer exists and none of them equals the expected value.
      return answers.length > 0
        && !answers.some(function(actual) { return typedEqual(actual, expected); });
    case '>':
    case '<':
    case '>=':
    case '<=':
      return answers.some(function(actual) { return typedCompare(actual, expected, operator); });
    default:
      return false;
  }
}

// Whether a Questionnaire item is enabled for the current response.
// No enableWhen => enabled. enableBehavior defaults to 'all' when omitted.
export function isItemEnabled(item, response) {
  const conditions = item && Array.isArray(item.enableWhen) ? item.enableWhen : [];
  if (conditions.length === 0) {
    return true;
  }
  const results = conditions.map(function(condition) {
    return evaluateCondition(condition, response);
  });
  if (item.enableBehavior === 'any') {
    return results.some(Boolean);
  }
  return results.every(Boolean);
}
