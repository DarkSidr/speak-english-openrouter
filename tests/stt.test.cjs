'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { transcribeAudio } = require('../src/backend/speech/stt.cjs');
const { SpeechError } = require('../src/backend/speech/errors.cjs');
const { fixtureBytes, fixtureJson, fakeFetchRoutes, makeWav } = require('./helpers.cjs');

const KEY = 'sk-or-v1-test-key-0123456789';
const WAV = fixtureBytes('audio', 'tell-him-16k.wav');
const recorded = name => fixtureJson('openrouter', `${name}.json`);
const transcribe = (routes, overrides = {}) => {
  const { fetchImpl, calls } = fakeFetchRoutes(routes);
  return {
    promise: transcribeAudio({ wav: WAV, modelId: 'openai/whisper-1', language: 'en', key: KEY, fetchImpl, ...overrides }),
    calls,
  };
};
const ok = () => () => new Response(JSON.stringify(recorded('transcription')), { status: 200, headers: { 'Content-Type': 'application/json' } });

async function rejection(promise) {
  const error = await promise.then(() => null, caught => caught);
  assert.ok(error instanceof SpeechError, `expected a SpeechError, got ${error}`);
  assert.equal(error.service, 'openrouter');
  assert.ok(!String(error.message).includes(KEY), 'the key must never appear in an error');
  return error;
}

test('sends base64 WAV and the language, then returns the transcript and usage', async () => {
  const { promise, calls } = transcribe([['/audio/transcriptions', ok()]]);
  const result = await promise;
  assert.equal(result.text, 'I would like a cup of coffee.');
  assert.equal(result.language, 'en');
  assert.deepEqual(result.usage, { seconds: 2.1, totalTokens: 12, inputTokens: 4, outputTokens: 8, cost: 0.0002 });
  assert.equal(calls.length, 1);
  const { url, init } = calls[0];
  assert.equal(url, 'https://openrouter.ai/api/v1/audio/transcriptions');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.Authorization, `Bearer ${KEY}`);
  const body = JSON.parse(init.body);
  assert.equal(body.model, 'openai/whisper-1');
  assert.equal(body.input_audio.format, 'wav');
  assert.equal(body.input_audio.data, Buffer.from(WAV).toString('base64'));
  assert.equal(body.language, 'en');
  assert.equal(body.response_format, 'json');
});

test('a detailed request asks for word timestamps and keeps word confidence', async () => {
  const body = {
    text: 'Hello there.',
    words: [
      { word: 'Hello', start: 0, end: 0.4, confidence: 0.98 },
      { word: 'there', start: 0.5, end: 0.9 },
      { word: '', confidence: 0.5 },
      'not an object',
    ],
    usage: { seconds: 1 },
  };
  const { promise, calls } = transcribe([['/audio/transcriptions', { status: 200, body, contentType: 'application/json' }]], { detailed: true });
  const result = await promise;
  assert.deepEqual(result.words, [
    { word: 'Hello', start: 0, end: 0.4, confidence: 0.98 },
    { word: 'there', start: 0.5, end: 0.9, confidence: null },
  ]);
  const request = JSON.parse(calls[0].init.body);
  assert.equal(request.response_format, 'verbose_json');
  assert.deepEqual(request.timestamp_granularities, ['word']);
  assert.equal(request.model, 'openai/whisper-1');
});

test('the reference sentence is never sent as a prompt', async () => {
  const { promise, calls } = transcribe([['/audio/transcriptions', ok()]]);
  await promise;
  assert.equal(Object.hasOwn(JSON.parse(calls[0].init.body), 'prompt'), false);
});

test('a language that is not an ISO 639-1 code is left out', async () => {
  for (const language of ['yue', undefined, '', 'english']) {
    const { promise, calls } = transcribe([['/audio/transcriptions', ok()]], { language });
    await promise;
    assert.equal(Object.hasOwn(JSON.parse(calls[0].init.body), 'language'), false, String(language));
  }
});

test('empty speech is its own state, not a successful empty transcript', async () => {
  const { promise } = transcribe([['/audio/transcriptions', { status: 200, body: { text: '   ', usage: { seconds: 1 } }, contentType: 'application/json' }]]);
  assert.equal((await rejection(promise)).code, 'no-speech');
});

test('a recording that is not the plugin\'s WAV is refused before any request', async () => {
  for (const wav of [new Uint8Array(), new TextEncoder().encode('not wav'), makeWav({ sampleRate: 44100 }), makeWav({ channels: 2 }), makeWav({ seconds: 31 })]) {
    const { promise, calls } = transcribe([['/audio/transcriptions', ok()]], { wav });
    assert.equal((await rejection(promise)).code, 'bad-audio');
    assert.equal(calls.length, 0);
  }
});

test('a long recording is accepted only when the caller raises the length limit', async () => {
  const long = makeWav({ seconds: 45, amplitude: 0.2 });
  const refused = transcribe([['/audio/transcriptions', ok()]], { wav: long });
  assert.equal((await rejection(refused.promise)).code, 'bad-audio');
  assert.equal(refused.calls.length, 0);

  const allowed = transcribe([['/audio/transcriptions', ok()]], { wav: long, maxSeconds: 120 });
  assert.equal((await allowed.promise).text, 'I would like a cup of coffee.');
  assert.equal(allowed.calls.length, 1);
});

test('an unusable model id or missing key is refused before any request', async () => {
  for (const overrides of [{ modelId: 'noslug' }, { key: '' }, { key: 'has space' }]) {
    const { promise, calls } = transcribe([['/audio/transcriptions', ok()]], overrides);
    const error = await rejection(promise);
    assert.ok(['invalid-input', 'missing-key', 'invalid-key'].includes(error.code), error.code);
    assert.equal(calls.length, 0);
  }
});

test('HTTP failures map to the same stable codes as synthesis', async () => {
  const cases = [[401, 'invalid-key'], [403, 'invalid-key'], [402, 'quota-exceeded'], [429, 'rate-limited'], [400, 'rejected'], [404, 'rejected'], [500, 'service-error']];
  for (const [status, code] of cases) {
    const { promise } = transcribe([['/audio/transcriptions', { status, body: { error: { message: `failure ${status}` } }, contentType: 'application/json' }]]);
    assert.equal((await rejection(promise)).code, code, String(status));
  }
});

test('a response that is not JSON is a service error; empty text is no-speech', async () => {
  const cases = [['not json', 'service-error'], ['[]', 'service-error'], ['{}', 'no-speech']];
  for (const [bodyText, expected] of cases) {
    const { promise } = transcribe([['/audio/transcriptions', () => new Response(bodyText, { status: 200, headers: { 'Content-Type': 'application/json' } })]]);
    const error = await rejection(promise);
    assert.equal(error.code, expected, bodyText);
  }
});

test('a timeout is reported as a timeout', async () => {
  const hang = (url, init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }));
  const { promise } = transcribe([['/audio/transcriptions', hang]], { timeoutMs: 20 });
  assert.equal((await rejection(promise)).code, 'timeout');
});
