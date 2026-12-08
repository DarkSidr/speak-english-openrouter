'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { synthesizeSpeech } = require('../src/backend/speech/tts.cjs');
const { SpeechError } = require('../src/backend/speech/errors.cjs');
const { fixtureBytes, fakeFetchRoutes, makeWav } = require('./helpers.cjs');

const KEY = 'sk-or-v1-test-key-0123456789';
const MP3 = fixtureBytes('audio', 'sell-him.mp3');
const audioRoute = (bytes, contentType = 'audio/mpeg') => () => new Response(bytes, { status: 200, headers: { 'Content-Type': contentType } });
const speak = (routes, overrides = {}) => {
  const { fetchImpl, calls } = fakeFetchRoutes(routes);
  return { promise: synthesizeSpeech({ text: "I'll tell him about it.", modelId: 'openai/gpt-4o-mini-tts', voice: 'alloy', key: KEY, fetchImpl, ...overrides }), calls };
};

async function rejection(promise) {
  const error = await promise.then(() => null, caught => caught);
  assert.ok(error instanceof SpeechError, `expected a SpeechError, got ${error}`);
  assert.equal(error.service, 'openrouter');
  assert.ok(!String(error.message).includes(KEY), 'the key must never appear in an error');
  return error;
}

test('sends the documented request and returns MP3 audio with its duration', async () => {
  const { promise, calls } = speak([['/audio/speech', audioRoute(MP3)]]);
  const audio = await promise;
  assert.equal(audio.mime, 'audio/mpeg');
  assert.equal(audio.format, 'mp3');
  assert.ok(Math.abs(audio.seconds - 1.300317) < 0.001, `duration ${audio.seconds}`);
  assert.equal(calls.length, 1);
  const { url, init } = calls[0];
  assert.equal(url, 'https://openrouter.ai/api/v1/audio/speech');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.Authorization, `Bearer ${KEY}`);
  assert.equal(init.headers['Content-Type'], 'application/json');
  assert.ok(!url.includes(KEY), 'the key must not be in the URL');
  assert.deepEqual(JSON.parse(init.body), {
    model: 'openai/gpt-4o-mini-tts',
    input: "I'll tell him about it.",
    voice: 'alloy',
    response_format: 'mp3',
  });
});

test('a WAV answer is recognised by its Content-Type', async () => {
  const wav = makeWav({ seconds: 2 });
  const { promise } = speak([['/audio/speech', audioRoute(wav, 'audio/wav')]], { responseFormat: 'wav' });
  const audio = await promise;
  assert.equal(audio.mime, 'audio/wav');
  assert.equal(audio.format, 'wav');
  assert.equal(audio.seconds, 2);
});

test('a provider that ignores the requested format is still detected from the bytes', async () => {
  const wav = makeWav({ seconds: 1 });
  const { promise } = speak([['/audio/speech', audioRoute(wav, 'application/octet-stream')]]);
  const audio = await promise;
  assert.equal(audio.format, 'wav');
});

test('an empty voice is left out of the request', async () => {
  const { promise, calls } = speak([['/audio/speech', audioRoute(MP3)]], { voice: '' });
  await promise;
  assert.equal(Object.hasOwn(JSON.parse(calls[0].init.body), 'voice'), false);
});

test('the text is trimmed before it is sent', async () => {
  const { promise, calls } = speak([['/audio/speech', audioRoute(MP3)]], { text: '  hello  ' });
  await promise;
  assert.equal(JSON.parse(calls[0].init.body).input, 'hello');
});

test('unusable input is refused before any request', async () => {
  for (const overrides of [
    { text: '   ' },
    { text: 'x'.repeat(3001) },
    { modelId: 'not-a-slug' },
    { modelId: 'a/b/c' },
    { responseFormat: 'pcm' },
    { voice: 'has\nnewline' },
  ]) {
    const { promise, calls } = speak([['/audio/speech', audioRoute(MP3)]], overrides);
    const error = await rejection(promise);
    assert.equal(error.code, 'invalid-input', JSON.stringify(overrides));
    assert.equal(calls.length, 0, 'no request for invalid input');
  }
});

test('a 401 or 403 means the key is refused', async () => {
  for (const status of [401, 403]) {
    const { promise } = speak([['/audio/speech', { status, body: { error: { message: 'No auth', code: status } }, contentType: 'application/json' }]]);
    const error = await rejection(promise);
    assert.equal(error.code, 'invalid-key', String(status));
    assert.equal(error.httpStatus, status);
    assert.match(error.message, /No auth/);
  }
});

test('402 means no credit, 429 means rate limited, 400 means the request was refused', async () => {
  const cases = [[402, 'quota-exceeded'], [429, 'rate-limited'], [400, 'rejected'], [422, 'rejected'], [404, 'rejected']];
  for (const [status, code] of cases) {
    const { promise } = speak([['/audio/speech', { status, body: { error: { message: `failure ${status}` } }, contentType: 'application/json' }]]);
    const error = await rejection(promise);
    assert.equal(error.code, code, String(status));
  }
});

test('a 5xx is a service error', async () => {
  const { promise } = speak([['/audio/speech', { status: 503, body: { error: { message: 'down' } }, contentType: 'application/json' }]]);
  assert.equal((await rejection(promise)).code, 'service-error');
});

test('a missing key is reported without a request', async () => {
  const { promise, calls } = speak([['/audio/speech', audioRoute(MP3)]], { key: '' });
  assert.equal((await rejection(promise)).code, 'missing-key');
  assert.equal(calls.length, 0);
});

test('a key with spaces or control characters is refused', async () => {
  const { promise } = speak([['/audio/speech', audioRoute(MP3)]], { key: 'a b' });
  assert.equal((await rejection(promise)).code, 'invalid-key');
});

test('a response that is not playable audio is a service error', async () => {
  for (const response of [
    () => new Response('', { status: 200, headers: { 'Content-Type': 'audio/mpeg' } }),
    () => new Response('{"text":"no"}', { status: 200, headers: { 'Content-Type': 'audio/mpeg' } }),
    () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }),
  ]) {
    const { promise } = speak([['/audio/speech', response]]);
    assert.equal((await rejection(promise)).code, 'service-error');
  }
});

test('a service that never answers is reported as a timeout', async () => {
  const hang = (url, init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }));
  const { promise } = speak([['/audio/speech', hang]], { timeoutMs: 20 });
  assert.equal((await rejection(promise)).code, 'timeout');
});

test('the caller\'s own cancellation is passed through untouched', async () => {
  const hangUntilAborted = (url, init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }));
  const controller = new AbortController();
  const { fetchImpl } = fakeFetchRoutes([['/audio/speech', hangUntilAborted]]);
  const pending = synthesizeSpeech({ text: 'hello', modelId: 'openai/gpt-4o-mini-tts', voice: 'alloy', key: KEY, fetchImpl, signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, error => error.name === 'AbortError' && !(error instanceof SpeechError));
});
