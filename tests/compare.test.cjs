'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { compareTranscript, tokenize } = require('../src/backend/speech/compare.cjs');

const compare = (reference, transcript, options) => compareTranscript(reference, transcript, options);
const statuses = result => result.words.map(word => `${word.text}:${word.status}`);

test('an identical sentence matches completely', () => {
  const result = compare('I would like a cup of coffee.', 'I would like a cup of coffee.');
  assert.deepEqual(result.counts, { same: 7, replaced: 0, missing: 0, extra: 0 });
  assert.equal(result.wordCount, 7);
  assert.equal(result.wer, 0);
  assert.equal(result.matchRate, 1);
  assert.deepEqual(result.words.map(word => word.status), Array(7).fill('same'));
});

test('a word missing from the transcript is marked missing, not mispronounced', () => {
  const result = compare('I would like a cup of coffee.', 'I would like cup of coffee.');
  assert.equal(result.counts.missing, 1);
  assert.equal(result.counts.replaced, 0);
  assert.equal(result.counts.extra, 0);
  assert.equal(result.wer, 1 / 7);
  const missing = result.words.find(word => word.status === 'missing');
  assert.deepEqual(missing, { text: 'a', status: 'missing' });
});

test('words the speaker added are extra and do not replace reference words', () => {
  const result = compare('I would like a cup of coffee.', 'I would like a big cup of coffee.');
  assert.equal(result.counts.extra, 1);
  assert.equal(result.counts.same, 7);
  assert.equal(result.wer, 1 / 7);
  assert.deepEqual(statuses(result).slice(3, 6), ['a:same', 'big:extra', 'cup:same']);
});

test('a word heard as another word is replaced, with what was heard', () => {
  const result = compare('I would like a cup of coffee.', 'I would like a cup of tea.');
  assert.equal(result.counts.replaced, 1);
  const replaced = result.words.find(word => word.status === 'replaced');
  assert.deepEqual(replaced, { text: 'coffee.', status: 'replaced', heard: 'tea.' });
});

test('case, punctuation and apostrophes do not count as differences', () => {
  const result = compare("I'll tell him about it.", 'ill tell him about it');
  assert.deepEqual(result.counts, { same: 5, replaced: 0, missing: 0, extra: 0 });
  assert.equal(result.wer, 0);
  // The displayed word keeps the way the reference was written.
  assert.deepEqual(result.words.map(word => word.text), ["I'll", 'tell', 'him', 'about', 'it.']);
});

test('hyphens inside a word and diacritics are compared literally, as documented', () => {
  const result = compare('A well-known café — naïve.', 'a well known cafe naive');
  // "well-known" is one reference word ("wellknown"); the transcript splits it.
  assert.equal(result.counts.missing, 0);
  assert.equal(result.counts.extra, 1);
  // café/cafe and naïve/naive are replaced: diacritics are not stripped.
  assert.equal(result.counts.replaced, 3);
});

test('a spoken number and its digit are the same word', () => {
  const result = compare('I have 3 cats.', 'I have three cats.');
  assert.equal(result.counts.replaced, 0);
  assert.equal(result.counts.same, 4);
  assert.equal(result.wer, 0);
  const other = compare('I have 3 cats.', 'I have nine cats.');
  assert.equal(other.counts.replaced, 1);
  assert.equal(other.words.find(word => word.status === 'replaced').heard, 'nine');
  const digits = compare('I have 3 cats.', 'i have 3 cats');
  assert.equal(digits.wer, 0);
  const compound = compare('I have twenty-one cats.', 'I have 21 cats.');
  assert.equal(compound.wer, 0);
  assert.equal(compare('I have seven cats.', 'I have 7 cats.').wer, 0);
});

test('a sentence written without spaces is compared one letter at a time', () => {
  const result = compare('今天天气很好', '今天天气好', { spaced: false });
  assert.equal(result.wordCount, 6);
  assert.equal(result.counts.missing, 1);
  assert.equal(result.words.find(word => word.status === 'missing').text, '很');
  assert.equal(result.wer, 1 / 6);
});

test('an empty transcript leaves every reference word missing', () => {
  const result = compare('I would like a cup of coffee.', '  ');
  assert.equal(result.counts.same, 0);
  assert.equal(result.counts.missing, 7);
  assert.equal(result.wer, 1);
  assert.equal(result.matchRate, 0);
});

test('an empty reference has no WER', () => {
  const result = compare('   ', 'something was said');
  assert.equal(result.wordCount, 0);
  assert.equal(result.wer, null);
  assert.equal(result.matchRate, null);
  assert.equal(result.counts.extra, 3);
});

test('WER can exceed 100 per cent', () => {
  const result = compare('one', 'one two three four');
  assert.equal(result.wer, 3);
});

test('the same input always produces the same alignment', () => {
  const first = compare('I would like a cup of coffee.', 'I would like a cup coffee');
  const second = compare('I would like a cup of coffee.', 'I would like a cup coffee');
  assert.deepEqual(first, second);
});

test('the transcript is trimmed in the result and kept for display', () => {
  const result = compare('Hello.', '  hello  ');
  assert.equal(result.recognizedText, 'hello');
  assert.equal(result.referenceText, 'Hello.');
});

test('tokenize keeps the reference spelling and normalises for comparison', () => {
  assert.deepEqual(tokenize("(I'll) tell him.", true), [
    { text: "(I'll)", norm: 'ill' },
    { text: 'tell', norm: 'tell' },
    { text: 'him.', norm: 'him' },
  ]);
});

test('what was heard keeps the transcript spelling for the tooltip', () => {
  const result = compare('I would like coffee.', 'I would like tea.');
  assert.equal(result.words.at(-1).heard, 'tea.');
});

test('low word confidence is a hint and does not change the transcript match', () => {
  const words = [
    { word: 'I', confidence: 0.99 }, { word: 'would', confidence: 0.9 }, { word: 'like', confidence: 0.8 },
    { word: 'a', confidence: 0.7 }, { word: 'cup', confidence: 0.9 }, { word: 'of', confidence: 0.9 },
    { word: 'coffee.', confidence: 0.3 },
  ];
  const result = compare('I would like a cup of coffee.', 'I would like a cup of coffee.', { words });
  assert.deepEqual(result.counts, { same: 7, replaced: 0, missing: 0, extra: 0 });
  assert.equal(result.matchRate, 1);
  assert.equal(result.confidenceAvailable, true);
  assert.deepEqual(result.words.at(-1), { text: 'coffee.', status: 'same', heard: 'coffee.', confidence: 0.3, unsure: true });
  assert.equal(result.words[0].unsure, undefined);
});

test('without word confidence there are no unsure marks', () => {
  const result = compare('I would like a cup of coffee.', 'I would like a cup of coffee.');
  assert.equal(result.confidenceAvailable, false);
  assert.equal(result.words.some(word => word.unsure), false);
});
