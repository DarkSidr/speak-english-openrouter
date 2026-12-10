'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseHint, IPA_MAX_CHARS, STRESS_MAX_CHARS } = require('../src/backend/pronunciation-hint.cjs');

test('a pronunciation hint is read from JSON, even inside prose or a code fence', () => {
  const hint = parseHint('Here it is:\n```json\n{"ipa":"/aɪm ˈrʌnɪŋ/","stress":"I\'m RUNning","tip":"Link the words."}\n```');
  assert.deepEqual(hint, { ipa: '/aɪm ˈrʌnɪŋ/', stress: "I'm RUNning", tip: 'Link the words.' });
});

test('a hint without a transcription or a stress line is refused', () => {
  assert.throws(() => parseHint('{"ipa":"","stress":"I\'m RUNning","tip":""}'), /expected format/);
  assert.throws(() => parseHint('{"ipa":"/aɪm ˈrʌnɪŋ/","stress":"","tip":""}'), /expected format/);
  assert.throws(() => parseHint('not json'), /expected format/);
});

test('very long fields are refused instead of stored', () => {
  assert.throws(() => parseHint(JSON.stringify({ ipa: '/'.repeat(IPA_MAX_CHARS + 1), stress: 'I\'m RUNning' })), /expected format/);
  assert.throws(() => parseHint(JSON.stringify({ ipa: '/aɪm/', stress: 'x'.repeat(STRESS_MAX_CHARS + 1) })), /expected format/);
});
