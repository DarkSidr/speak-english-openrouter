'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  fetchAudioCatalog, loadAudioCatalog, readCache, formatForModel, suggestedSetup, isModelId, isVoiceValue, CACHE_FILE,
} = require('../src/backend/speech/catalog.cjs');
const { fixtureJson, fakeFetchRoutes } = require('./helpers.cjs');

const catalogRoutes = () => ([
  ['/audio/speech/models', { body: fixtureJson('openrouter', 'speech-models.json'), contentType: 'application/json' }],
  ['/models?output_modalities=speech', { body: fixtureJson('openrouter', 'models-speech.json'), contentType: 'application/json' }],
  ['/audio/transcriptions/models', { body: fixtureJson('openrouter', 'transcription-models.json'), contentType: 'application/json' }],
  ['/models?output_modalities=transcription', { body: fixtureJson('openrouter', 'models-transcription.json'), contentType: 'application/json' }],
  ['/models?input_modalities=audio', { body: fixtureJson('openrouter', 'models-audio.json'), contentType: 'application/json' }],
]);
const temporary = () => fs.mkdtempSync(path.join(os.tmpdir(), 'spe-catalog-'));

test('the catalog merges model capabilities, voices and pricing from the two public endpoints', async () => {
  const { fetchImpl } = fakeFetchRoutes(catalogRoutes());
  const catalog = await fetchAudioCatalog({ fetchImpl });
  assert.equal(catalog.tts.length, 4);
  assert.equal(catalog.stt.length, 2);
  assert.equal(catalog.feedback.length, 2, 'only audio-in, text-out models without batch or router variants');
  const openai = catalog.tts.find(model => model.id === 'openai/gpt-4o-mini-tts');
  assert.deepEqual(openai.voices, ['alloy', 'verse']);
  assert.deepEqual(openai.formats, ['mp3', 'pcm', 'wav']);
  assert.deepEqual(openai.playableFormats, ['mp3', 'wav']);
  assert.deepEqual(openai.speed, { min: 0.25, max: 4 });
  assert.equal(openai.instructions, true);
  assert.equal(openai.pricing.prompt, '0.0000006');
  const gemini = catalog.tts.find(model => model.id === 'google/gemini-2.5-flash-tts');
  assert.deepEqual(gemini.playableFormats, ['wav'], 'a model that publishes no MP3 is not asked for one');
  const qwen = catalog.tts.find(model => model.id === 'qwen/qwen-audio-3.1-tts-next');
  assert.equal(qwen.voices, null);
  assert.equal(qwen.voiceUnknown, true, 'the provider takes voices but publishes no list');
  const whisper = catalog.stt.find(model => model.id === 'openai/whisper-1');
  assert.deepEqual(whisper.responseFormats, ['json', 'verbose_json']);
  assert.equal(whisper.timestamps, true);
  assert.equal(whisper.pricing.prompt, '0.0001');
  const geminiAudio = catalog.feedback.find(model => model.id === 'google/gemini-3.8-flash');
  assert.equal(geminiAudio.contextLength, 1048576);
  assert.equal(geminiAudio.pricing.audio, '0.000000825');
  assert.equal(catalog.feedback.find(model => model.id === 'openai/gpt-audio-mini').name, 'OpenAI: GPT Audio Mini');
});

test('the catalog requests need no key and ask the public endpoints', async () => {
  const { fetchImpl, calls } = fakeFetchRoutes(catalogRoutes());
  await fetchAudioCatalog({ fetchImpl });
  assert.equal(calls.length, 5);
  for (const call of calls) {
    assert.equal(call.init.headers.Authorization, undefined, 'the public catalog is fetched without the key');
    assert.match(call.url, /^https:\/\/openrouter\.ai\/api\/v1\//);
  }
});

test('the model id and voice validators refuse URL and header injection', () => {
  for (const id of ['openai/gpt-4o-mini-tts', 'bytedance-seed/seed-tts-3-0', 'a/b']) assert.equal(isModelId(id), true, id);
  for (const id of ['', 'noslug', '/x', 'x/', 'a/b/c', 'a/../b', 'a b/c', null, 42]) assert.equal(isModelId(id), false, String(id));
  for (const voice of ['alloy', 'af_heart', 'en-US-Harper:MAI-Voice-2.1', 'longanhuan_v3.1']) assert.equal(isVoiceValue(voice), true, voice);
  for (const voice of ['', '  ', 'a\nb', 'x'.repeat(121), null]) assert.equal(isVoiceValue(voice), false, String(voice));
});

test('the format asked for prefers MP3, falls back to WAV, and refuses PCM-only models', () => {
  assert.equal(formatForModel({ playableFormats: ['mp3', 'wav'] }), 'mp3');
  assert.equal(formatForModel({ playableFormats: ['wav'] }), 'wav');
  assert.equal(formatForModel({ playableFormats: [] }), null);
  assert.equal(formatForModel(null), 'mp3', 'a hand-typed model is tried with MP3');
});

test('a suggested first setup comes from the catalog instead of hard-coded ids', () => {
  const catalog = {
    tts: [
      { id: 'google/gemini-2.5-flash-tts', formats: ['pcm', 'wav'], playableFormats: ['wav'], voices: ['Zephyr', 'Puck'] },
      { id: 'openai/gpt-4o-mini-tts', formats: ['mp3', 'pcm', 'wav'], playableFormats: ['mp3', 'wav'], voices: ['alloy', 'verse'] },
    ],
    stt: [{ id: 'openai/whisper-1' }, { id: 'cohere/transcribe-2-nano' }],
  };
  assert.deepEqual(suggestedSetup(catalog), { ttsModel: 'openai/gpt-4o-mini-tts', ttsVoice: 'alloy', questionVoice: '', sttModel: 'openai/whisper-1' });
  assert.deepEqual(suggestedSetup({ tts: [], stt: [] }), { ttsModel: '', ttsVoice: '', questionVoice: '', sttModel: '' });
});

test('the catalog is cached on disk and served from the cache while it is fresh', async () => {
  const directory = temporary();
  const first = fakeFetchRoutes(catalogRoutes());
  const fetched = await loadAudioCatalog({ dataDirectory: directory, fetchImpl: first.fetchImpl, now: 1_000_000 });
  assert.equal(fetched.cached, false);
  assert.ok(fs.existsSync(path.join(directory, CACHE_FILE)));
  assert.deepEqual(readCache(directory).tts.length, 4);
  assert.deepEqual(readCache(directory).feedback.length, 2);

  const second = fakeFetchRoutes([]);
  const loaded = await loadAudioCatalog({ dataDirectory: directory, fetchImpl: second.fetchImpl, now: 2_000_000 });
  assert.equal(loaded.cached, true);
  assert.equal(loaded.stale, false);
  assert.equal(second.calls.length, 0, 'a fresh cache avoids the network');
});

test('a forced refresh bypasses the cache', async () => {
  const directory = temporary();
  await loadAudioCatalog({ dataDirectory: directory, fetchImpl: fakeFetchRoutes(catalogRoutes()).fetchImpl, now: 1_000_000 });
  const refresh = fakeFetchRoutes(catalogRoutes());
  const loaded = await loadAudioCatalog({ dataDirectory: directory, fetchImpl: refresh.fetchImpl, now: 1_000_000, force: true });
  assert.equal(loaded.cached, false);
  assert.equal(refresh.calls.length, 5);
});

test('a failed refresh falls back to the last cache and says it is stale', async () => {
  const directory = temporary();
  await loadAudioCatalog({ dataDirectory: directory, fetchImpl: fakeFetchRoutes(catalogRoutes()).fetchImpl, now: 1_000_000 });
  await new Promise(resolve => setTimeout(resolve, 5));
  const offline = fakeFetchRoutes([]); // every request 404s, which is a SpeechError
  const loaded = await loadAudioCatalog({ dataDirectory: directory, fetchImpl: offline.fetchImpl, maxAgeMs: 1 });
  assert.equal(loaded.cached, true);
  assert.equal(loaded.stale, true);
  assert.match(loaded.warning, /404/);
});

test('without a cache a failed refresh is an error', async () => {
  const directory = temporary();
  const offline = fakeFetchRoutes([]);
  await assert.rejects(() => loadAudioCatalog({ dataDirectory: directory, fetchImpl: offline.fetchImpl }), /OpenRouter failed \(404\)/);
});

test('a corrupt cache file is ignored and fetched again', async () => {
  const directory = temporary();
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, CACHE_FILE), 'not json');
  const fresh = fakeFetchRoutes(catalogRoutes());
  const loaded = await loadAudioCatalog({ dataDirectory: directory, fetchImpl: fresh.fetchImpl, now: 5 });
  assert.equal(loaded.cached, false);
  assert.equal(fresh.calls.length, 5);
});
