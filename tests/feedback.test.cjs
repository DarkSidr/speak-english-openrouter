'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseFeedback, requestPronunciationFeedback, requestReadingFeedback, READING_MAX_WORDS, FEEDBACK_PATH } = require('../src/backend/speech/feedback.cjs');
const { fakeFetchRoutes } = require('./helpers.cjs');

const KEY = 'sk-or-v1-test-key-0123456789';

const bodyWith = content => ({ choices: [{ message: { content } }], usage: { prompt_tokens: 12, completion_tokens: 6 } });

test('feedback is read from JSON, even inside prose or a code fence', () => {
  const feedback = parseFeedback(bodyWith('Here you go:\n```json\n{"accuracy": 82.4, "fluency": 64, "completeness": 100, "summary": "Steady.", "words": [{"word": "running", "heardAs": "Ryan", "issue": "word", "tip": "Slow down."}]}\n```'));
  assert.deepEqual(feedback, {
    accuracy: 82,
    fluency: 64,
    completeness: 100,
    summary: 'Steady.',
    words: [{ word: 'running', heardAs: 'Ryan', issue: 'word', tip: 'Slow down.' }],
  });
});

test('scores are clamped to 0-100 and bad words are dropped', () => {
  const feedback = parseFeedback(bodyWith(JSON.stringify({
    accuracy: 140,
    fluency: -5,
    completeness: 99.9,
    summary: 'ok',
    words: [
      { word: 'one', issue: 'vowel', tip: '' },
      { word: '', issue: 'vowel', tip: 'empty word is dropped' },
      { word: 'two', issue: 'not-an-issue', tip: 'x' },
      { word: 'three' }, { word: 'four' }, { word: 'five' }, { word: 'six' },
      'not an object',
    ],
  })));
  assert.equal(feedback.accuracy, 100);
  assert.equal(feedback.fluency, 0);
  assert.equal(feedback.completeness, 100);
  assert.equal(feedback.words.length, 5, 'at most five words are kept');
  assert.equal(feedback.words[0].word, 'one');
  assert.equal(feedback.words[1].issue, 'word', 'an unknown issue name becomes the generic one');
});

test('a reply without the three estimates is refused', () => {
  assert.throws(() => parseFeedback(bodyWith('{"accuracy": 80, "fluency": 70}')), /OpenRouter/);
  assert.throws(() => parseFeedback(bodyWith('not json')), /OpenRouter/);
});

test('estimates written as numeric strings are still read', () => {
  const feedback = parseFeedback(bodyWith('{"accuracy": "82", "fluency": "64.4", "completeness": "100", "summary": "ok", "words": []}'));
  assert.deepEqual(
    { accuracy: feedback.accuracy, fluency: feedback.fluency, completeness: feedback.completeness },
    { accuracy: 82, fluency: 64, completeness: 100 },
  );
});

test('a reply cut off at the output limit is refused with a clear reason', () => {
  const cutOff = { choices: [{ finish_reason: 'length', message: { content: '{"accuracy": 5, "words": [{"word": "run' } }] };
  assert.throws(() => parseFeedback(cutOff), /output limit/);
});

test('a feedback request sends the recording as audio input and asks for JSON', async () => {
  const { fetchImpl, calls } = fakeFetchRoutes([
    [FEEDBACK_PATH, { body: bodyWith(JSON.stringify({ accuracy: 90, fluency: 80, completeness: 100, summary: 'Good.', words: [] })), contentType: 'application/json' }],
  ]);
  const wav = new Uint8Array([82, 73, 70, 70]);
  const feedback = await requestPronunciationFeedback({
    wav,
    referenceText: "I'm running late.",
    languageFull: 'American English',
    modelId: 'google/gemini-3.8-flash',
    key: KEY,
    fetchImpl,
  });
  assert.equal(feedback.accuracy, 90);
  assert.equal(feedback.modelId, 'google/gemini-3.8-flash');
  assert.deepEqual(feedback.usage, { prompt_tokens: 12, completion_tokens: 6 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${KEY}`);
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.model, 'google/gemini-3.8-flash');
  assert.equal(body.response_format.type, 'json_object');
  assert.deepEqual(body.messages[1].content[1], {
    type: 'input_audio',
    input_audio: { data: Buffer.from(wav).toString('base64'), format: 'wav' },
  });
  assert.match(body.messages[1].content[0].text, /I'm running late\./);
  assert.match(body.messages[1].content[0].text, /American English/);
});

test('a reading check keeps more words to work on and sends the whole text', async () => {
  const words = Array.from({ length: 10 }, (_, index) => ({ word: `w${index}`, issue: 'vowel', tip: 'x' }));
  const { fetchImpl, calls } = fakeFetchRoutes([
    [FEEDBACK_PATH, { body: bodyWith(JSON.stringify({ accuracy: 88, fluency: 71, completeness: 96, summary: 'Good pace.', words })), contentType: 'application/json' }],
  ]);
  const feedback = await requestReadingFeedback({
    wav: new Uint8Array([82, 73, 70, 70]),
    referenceText: 'First line.\nSecond line.',
    transcript: 'First line. Second line.',
    unsureWords: ['Second'],
    languageFull: 'American English',
    modelId: 'google/gemini-3.8-flash',
    key: KEY,
    fetchImpl,
  });
  assert.equal(feedback.words.length, READING_MAX_WORDS);
  assert.equal(READING_MAX_WORDS, 8);
  const body = JSON.parse(calls[0].init.body);
  assert.match(body.messages[0].content, /short text aloud/);
  assert.match(body.messages[1].content[0].text, /First line\.\nSecond line\./);
  assert.match(body.messages[1].content[0].text, /Automatic transcript: First line\. Second line\./);
  assert.match(body.messages[1].content[0].text, /unsure about: Second/);
});

test('a heardAs that just repeats the word is dropped, and the feedback is asked in English', async () => {
  const feedback = parseFeedback(bodyWith(JSON.stringify({
    accuracy: 80, fluency: 70, completeness: 90, summary: 'Clear.',
    words: [
      { word: 'with', heardAs: 'with', issue: 'word', tip: 'Keep the final sound soft.' },
      { word: 'live', heardAs: 'leaf', issue: 'vowel', tip: 'Use a short vowel.' },
    ],
  })));
  assert.equal(feedback.words[0].heardAs, '');
  assert.equal(feedback.words[1].heardAs, 'leaf');

  const { fetchImpl, calls } = fakeFetchRoutes([
    [FEEDBACK_PATH, { body: bodyWith(JSON.stringify({ accuracy: 90, fluency: 80, completeness: 100, summary: 'Good.', words: [] })), contentType: 'application/json' }],
  ]);
  await requestPronunciationFeedback({
    wav: new Uint8Array([82, 73, 70, 70]),
    referenceText: 'I live here.',
    languageFull: 'American English',
    modelId: 'google/gemini-3.8-flash',
    key: KEY,
    fetchImpl,
  });
  const prompt = JSON.parse(calls[0].init.body).messages[0].content;
  assert.match(prompt, /Write the summary and every tip in English/);
});
