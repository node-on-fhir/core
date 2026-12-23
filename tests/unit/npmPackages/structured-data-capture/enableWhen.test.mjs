// tests/unit/npmPackages/structured-data-capture/enableWhen.test.mjs
//
// node --test cases for the shared enableWhen evaluator. The subject is
// dependency-free, so this imports it directly (no lodash workaround needed).
// `npm run test:sdc-enablewhen`.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  conditionExpected,
  findResponseItem,
  evaluateCondition,
  isItemEnabled
} from '../../../../npmPackages/structured-data-capture/lib/enableWhen.js';

const SYSTEM = 'https://example.org/CodeSystem/class';

function responseWith(answersByLinkId) {
  return {
    resourceType: 'QuestionnaireResponse',
    item: [{
      linkId: 'group',
      item: Object.keys(answersByLinkId).map(function(linkId) {
        return { linkId: linkId, answer: answersByLinkId[linkId] };
      })
    }]
  };
}

describe('conditionExpected', function() {
  it('reads R4 answer[x] directly off the condition', function() {
    assert.deepEqual(conditionExpected({ answerBoolean: false }), { kind: 'Boolean', raw: false });
    assert.equal(conditionExpected({ answerCoding: { code: '3' } }).kind, 'Coding');
    assert.equal(conditionExpected({ answerInteger: 0 }).raw, 0);
  });

  it('still reads the legacy nested answer.value[x] shape', function() {
    assert.deepEqual(conditionExpected({ answer: { valueString: 'yes' } }), { kind: 'String', raw: 'yes' });
  });

  it('returns undefined when no expected value is present', function() {
    assert.equal(conditionExpected({ question: 'q', operator: '=' }), undefined);
  });
});

describe('findResponseItem', function() {
  it('finds nested items, including items under an answer', function() {
    const response = {
      item: [{ linkId: 'a', answer: [{ valueBoolean: true, item: [{ linkId: 'a.1', answer: [] }] }] }]
    };
    assert.equal(findResponseItem(response, 'a.1').linkId, 'a.1');
    assert.equal(findResponseItem(response, 'missing'), null);
    assert.equal(findResponseItem(undefined, 'a'), null);
  });
});

describe('isItemEnabled', function() {
  it('is enabled when the item has no enableWhen', function() {
    assert.equal(isItemEnabled({ linkId: 'x' }, responseWith({})), true);
  });

  it('answerCoding "=": matches on code, and on system when both sides have one', function() {
    const item = {
      enableWhen: [{ question: 'class', operator: '=', answerCoding: { system: SYSTEM, code: '3' } }]
    };
    assert.equal(isItemEnabled(item, responseWith({ class: [{ valueCoding: { system: SYSTEM, code: '3' } }] })), true);
    assert.equal(isItemEnabled(item, responseWith({ class: [{ valueCoding: { code: '3' } }] })), true);
    assert.equal(isItemEnabled(item, responseWith({ class: [{ valueCoding: { system: 'other', code: '3' } }] })), false);
    assert.equal(isItemEnabled(item, responseWith({ class: [{ valueCoding: { system: SYSTEM, code: '2' } }] })), false);
    assert.equal(isItemEnabled(item, responseWith({ class: [] })), false);
    assert.equal(isItemEnabled(item, responseWith({})), false);
  });

  it('answerCoding "=": true when any answer of a repeating target matches', function() {
    const item = { enableWhen: [{ question: 'cats', operator: '=', answerCoding: { code: 'b' } }] };
    const response = responseWith({ cats: [{ valueCoding: { code: 'a' } }, { valueCoding: { code: 'b' } }] });
    assert.equal(isItemEnabled(item, response), true);
  });

  it('answerBoolean: true and false are both comparable', function() {
    const whenTrue = { enableWhen: [{ question: 'xr', operator: '=', answerBoolean: true }] };
    const whenFalse = { enableWhen: [{ question: 'xr', operator: '=', answerBoolean: false }] };
    const yes = responseWith({ xr: [{ valueBoolean: true }] });
    const no = responseWith({ xr: [{ valueBoolean: false }] });
    assert.equal(isItemEnabled(whenTrue, yes), true);
    assert.equal(isItemEnabled(whenTrue, no), false);
    assert.equal(isItemEnabled(whenFalse, no), true);
    assert.equal(isItemEnabled(whenFalse, yes), false);
    assert.equal(isItemEnabled(whenFalse, responseWith({ xr: [] })), false);
  });

  it('"!=" needs an answer that differs', function() {
    const item = { enableWhen: [{ question: 'q', operator: '!=', answerString: 'no' }] };
    assert.equal(isItemEnabled(item, responseWith({ q: [{ valueString: 'yes' }] })), true);
    assert.equal(isItemEnabled(item, responseWith({ q: [{ valueString: 'no' }] })), false);
    assert.equal(isItemEnabled(item, responseWith({ q: [] })), false);
  });

  it('"exists" with true and false', function() {
    const exists = { enableWhen: [{ question: 'q', operator: 'exists', answerBoolean: true }] };
    const absent = { enableWhen: [{ question: 'q', operator: 'exists', answerBoolean: false }] };
    const answered = responseWith({ q: [{ valueInteger: 0 }] });
    const blank = responseWith({ q: [] });
    assert.equal(isItemEnabled(exists, answered), true);
    assert.equal(isItemEnabled(exists, blank), false);
    assert.equal(isItemEnabled(absent, blank), true);
    assert.equal(isItemEnabled(absent, answered), false);
  });

  it('ordered operators work on numbers (including zero) and dates', function() {
    const response = responseWith({ n: [{ valueInteger: 0 }], d: [{ valueDate: '2026-12-01' }] });
    assert.equal(evaluateCondition({ question: 'n', operator: '>=', answerInteger: 0 }, response), true);
    assert.equal(evaluateCondition({ question: 'n', operator: '>', answerInteger: 0 }, response), false);
    assert.equal(evaluateCondition({ question: 'n', operator: '<', answerDecimal: 0.5 }, response), true);
    assert.equal(evaluateCondition({ question: 'd', operator: '<', answerDate: '2027-01-01' }, response), true);
    assert.equal(evaluateCondition({ question: 'd', operator: '>', answerDate: '2027-01-01' }, response), false);
  });

  it('enableBehavior: all by default, any when requested', function() {
    const conditions = [
      { question: 'a', operator: '=', answerBoolean: true },
      { question: 'b', operator: '=', answerBoolean: true }
    ];
    const response = responseWith({ a: [{ valueBoolean: true }], b: [{ valueBoolean: false }] });
    assert.equal(isItemEnabled({ enableWhen: conditions }, response), false);
    assert.equal(isItemEnabled({ enableWhen: conditions, enableBehavior: 'any' }, response), true);
  });

  it('legacy nested answer shape still works end to end', function() {
    const item = { enableWhen: [{ question: 'q', operator: '=', answer: { valueCoding: { code: 'x' } } }] };
    assert.equal(isItemEnabled(item, responseWith({ q: [{ valueCoding: { code: 'x' } }] })), true);
  });

  it('unknown operator or missing expected value disables rather than throws', function() {
    const response = responseWith({ q: [{ valueString: 'a' }] });
    assert.equal(isItemEnabled({ enableWhen: [{ question: 'q', operator: '~', answerString: 'a' }] }, response), false);
    assert.equal(isItemEnabled({ enableWhen: [{ question: 'q', operator: '=' }] }, response), false);
  });
});
