'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createBackend } = require('../src/backend/backend.cjs');
const { translationSystemPrompt } = require('../src/backend/translate-prompts.cjs');
const { fixtureBytes, fixtureJson, fakeFetchRoutes, makeWav } = require('./helpers.cjs');

const KEY = 'sk-or-v1-test-key-0123456789';
const TTS_MODEL = 'openai/gpt-4o-mini-tts';
const WAV_MODEL = 'google/gemini-2.5-flash-tts';
const PCM_MODEL = 'example/pcm-only-tts';
const STT_MODEL = 'openai/whisper-1';
const MP3 = fixtureBytes('audio', 'sell-him.mp3');
const WAV = makeWav({ seconds: 1.5 });
const attemptId = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const wavBase64 = Buffer.from(fixtureBytes('audio', 'tell-him-16k.wav')).toString('base64');

const CHINESE = '这事挺难，但我做成了。我明天全都告诉他。';
const translationReply = JSON.stringify({ sentences: [
  { zh: '这事挺难，但我做成了。', en: "I can't believe I pulled it off.", key: 'pulled it off' },
  { zh: '我明天全都告诉他。', en: "I'll tell him about it.", key: 'tell him about it' },
] });
const ENGLISH = '今天天气很好，我们去公园散步吧。';
const JAPANESE = '天気がいいので、公園を散歩しましょう。';
const japaneseReply = JSON.stringify({ sentences: [{ native: ENGLISH, target: JAPANESE, key: '散歩しましょう' }] });

const catalogRoutes = () => ([
  ['/audio/speech/models', { body: fixtureJson('openrouter', 'speech-models.json'), contentType: 'application/json' }],
  ['/models?output_modalities=speech', { body: fixtureJson('openrouter', 'models-speech.json'), contentType: 'application/json' }],
  ['/audio/transcriptions/models', { body: fixtureJson('openrouter', 'transcription-models.json'), contentType: 'application/json' }],
  ['/models?output_modalities=transcription', { body: fixtureJson('openrouter', 'models-transcription.json'), contentType: 'application/json' }],
  ['/models?input_modalities=audio', { body: fixtureJson('openrouter', 'models-audio.json'), contentType: 'application/json' }],
  ['/key', { body: fixtureJson('openrouter', 'key.json'), contentType: 'application/json' }],
]);

/**
 * A host context that keeps the registered handlers, with a canned model and a
 * canned OpenRouter network. `synthesis` and `transcription` override the two
 * paid answers; everything else answers from the recorded fixtures.
 */
function harness(t, { synthesis, transcription, feedback, store, reply = translationReply, extraRoutes = [] } = {}) {
  const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'speak-english-backend-'));
  t.after(() => fs.rmSync(dataDirectory, { recursive: true, force: true }));
  if (store) fs.writeFileSync(path.join(dataDirectory, 'store.json'), JSON.stringify(store));
  const handlers = new Map();
  const asked = [];
  const routes = [
    ...catalogRoutes(),
    ['/audio/speech', synthesis ?? (() => new Response(MP3, { status: 200, headers: { 'Content-Type': 'audio/mpeg' } }))],
    ['/audio/transcriptions', transcription ?? (() => Response.json({ text: 'hello', usage: { seconds: 1 } }))],
    ['/chat/completions', feedback ?? (() => Response.json({
      choices: [{ message: { content: JSON.stringify({ accuracy: 82, fluency: 74, completeness: 90, summary: 'Clear and steady.', words: [{ word: 'running', heardAs: 'Ryan', issue: 'word', tip: 'Say the two syllables.' }] }) } }],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    }))],
    ...extraRoutes,
  ];
  const { fetchImpl, calls } = fakeFetchRoutes(routes);
  const model = { provider: 'fixture', id: 'cheap-model' };
  const ctx = {
    dataDirectory,
    signal: new AbortController().signal,
    handle: (name, handler) => handlers.set(name, handler),
    inference: {
      catalog: async () => ({ models: [model], slots: { cheap: { model } } }),
      complete: async request => { asked.push(request); return { stopReason: 'stop', content: [{ type: 'text', text: reply }] }; },
    },
  };
  const start = () => { handlers.clear(); createBackend(ctx, { fetchImpl }); };
  start();
  return {
    dataDirectory,
    requests: calls,
    asked,
    restart: start,
    call: (name, input) => handlers.get(name)(input),
  };
}

/** The stored state as written to disk, including fields the client view leaves out (the attempt log). */
const storedState = backend => JSON.parse(fs.readFileSync(path.join(backend.dataDirectory, 'store.json'), 'utf8'));

/** Saves the OpenRouter settings needed for the paid calls. */
async function speechSetup(backend, { ttsModel = TTS_MODEL, voice = 'alloy', sttModel = STT_MODEL } = {}) {
  await backend.call('set-secret', { name: 'openRouterKey', value: KEY });
  await backend.call('save-settings', { ttsModel, ttsVoice: voice, sttModel });
}

/** Translates `text` under the current settings and confirms the first version as it came back. */
async function confirmedPassage(backend, text = CHINESE) {
  const { nativeLanguage, targetLanguage, versions } = await backend.call('translate', { register: 'formal', text });
  return backend.call('create-passage', { register: 'formal', version: versions[0].id, nativeLanguage, targetLanguage, source: text, sentences: versions[0].sentences });
}

const ttsRequests = backend => backend.requests.filter(request => new URL(request.url).pathname === '/api/v1/audio/speech');
const sttRequests = backend => backend.requests.filter(request => new URL(request.url).pathname === '/api/v1/audio/transcriptions');

test('intake end to end: translate, confirm, synthesize with OpenRouter, play back', async t => {
  const backend = harness(t);
  await backend.call('save-settings', { nativeLanguage: 'zh-CN', targetLanguage: 'en-US' });
  await speechSetup(backend);
  const { passageId, state } = await confirmedPassage(backend);
  const [passage] = state.passages;
  assert.equal(passage.id, passageId);
  assert.deepEqual([passage.nativeLanguage, passage.targetLanguage, passage.source], ['zh-CN', 'en-US', CHINESE]);
  assert.deepEqual(passage.sentences.map(sentence => [sentence.target, sentence.audio, sentence.schedule]), [
    ["I can't believe I pulled it off.", null, null],
    ["I'll tell him about it.", null, null],
  ]);

  let latest;
  for (const sentence of passage.sentences) latest = await backend.call('synthesize-sentence', { sentenceId: sentence.id });
  const synthesized = latest.passages[0].sentences;
  assert.ok(synthesized.every(sentence => Math.abs(sentence.audio.seconds - 1.300317) < 0.001 && sentence.audio.modelId === TTS_MODEL));
  assert.ok(synthesized.every(sentence => sentence.audio.mime === 'audio/mpeg'));
  assert.equal(ttsRequests(backend).length, 2);
  const first = ttsRequests(backend)[0];
  assert.equal(first.init.headers.Authorization, `Bearer ${KEY}`);
  assert.deepEqual(JSON.parse(first.init.body), { model: TTS_MODEL, input: "I can't believe I pulled it off.", voice: 'alloy', response_format: 'mp3' });

  const audio = await backend.call('sentence-audio', { sentenceId: synthesized[0].id });
  assert.equal(audio.mime, 'audio/mpeg');
  assert.deepEqual(new Uint8Array(Buffer.from(audio.base64, 'base64')), MP3);

  await backend.call('synthesize-sentence', { sentenceId: synthesized[0].id });
  assert.equal(ttsRequests(backend).length, 2, 'existing audio is not synthesized again');
  await backend.call('synthesize-sentence', { sentenceId: synthesized[0].id, force: true });
  assert.equal(ttsRequests(backend).length, 3, 'unless asked to');
});

test('a WAV-only model is asked for WAV and its audio is stored and served as WAV', async t => {
  const backend = harness(t, { synthesis: () => new Response(WAV, { status: 200, headers: { 'Content-Type': 'audio/wav' } }) });
  await speechSetup(backend, { ttsModel: WAV_MODEL, voice: 'Zephyr' });
  await backend.call('save-settings', { nativeLanguage: 'zh-CN', targetLanguage: 'en-US' });
  const { state } = await confirmedPassage(backend);
  const sentenceId = state.passages[0].sentences[0].id;
  const view = await backend.call('synthesize-sentence', { sentenceId });
  assert.equal(view.passages[0].sentences[0].audio.mime, 'audio/wav');
  assert.equal(JSON.parse(ttsRequests(backend)[0].init.body).response_format, 'wav');
  const audio = await backend.call('sentence-audio', { sentenceId });
  assert.equal(audio.mime, 'audio/wav');
});

test('a model that can only return headerless PCM is refused before any paid call', async t => {
  const backend = harness(t);
  await speechSetup(backend, { ttsModel: PCM_MODEL });
  await backend.call('save-settings', { nativeLanguage: 'zh-CN', targetLanguage: 'en-US' });
  const { state } = await confirmedPassage(backend);
  await assert.rejects(backend.call('synthesize-sentence', { sentenceId: state.passages[0].sentences[0].id }), /PCM/);
  assert.equal(ttsRequests(backend).length, 0);
});

test('paid calls say what is missing instead of failing at the network', async t => {
  const backend = harness(t);
  await backend.call('save-settings', { nativeLanguage: 'zh-CN', targetLanguage: 'en-US' });
  const { state } = await confirmedPassage(backend);
  const sentenceId = state.passages[0].sentences[0].id;
  await assert.rejects(backend.call('synthesize-sentence', { sentenceId }), /API key/);
  await backend.call('set-secret', { name: 'openRouterKey', value: KEY });
  await assert.rejects(backend.call('synthesize-sentence', { sentenceId }), /speech model/);
  await backend.call('save-settings', { ttsModel: TTS_MODEL, ttsVoice: 'alloy' });
  await assert.rejects(backend.call('score-attempt', { attemptId: attemptId(1), sentenceId, kind: 'shadow', wavBase64 }), /transcription model/);
  assert.equal(ttsRequests(backend).length + sttRequests(backend).length, 0);
});

test('a shadow attempt is transcribed, compared word by word, and kept without pronunciation scores', async t => {
  const backend = harness(t, {
    transcription: () => Response.json({ text: "I can't believe I pulled it", usage: { seconds: 2.4, cost: 0.0001 } }),
  });
  await backend.call('save-settings', { nativeLanguage: 'zh-CN', targetLanguage: 'en-US' });
  await speechSetup(backend);
  const { state } = await confirmedPassage(backend);
  const sentence = state.passages[0].sentences[0];
  const result = await backend.call('score-attempt', { attemptId: attemptId(1), sentenceId: sentence.id, kind: 'shadow', wavBase64 });

  assert.equal(sttRequests(backend).length, 1);
  const body = JSON.parse(sttRequests(backend)[0].init.body);
  assert.equal(body.model, STT_MODEL);
  assert.equal(body.language, 'en');
  assert.equal(body.input_audio.format, 'wav');
  assert.equal(Object.hasOwn(body, 'prompt'), false, 'the reference is never sent as a prompt');

  const comparison = result.comparison;
  assert.equal(comparison.kind, 'transcript-comparison');
  assert.equal(comparison.recognizedText, "I can't believe I pulled it");
  assert.equal(comparison.counts.same, 6);
  assert.equal(comparison.counts.missing, 1);
  assert.equal(comparison.wer, 1 / 7);
  assert.equal(comparison.usage.cost, 0.0001);

  const stored = storedState(backend);
  const attempt = stored.attempts[0];
  assert.equal(attempt.id, attemptId(1));
  assert.equal(attempt.scores, null, 'no Azure-style scores are invented');
  assert.equal(attempt.comparison.recognizedText, "I can't believe I pulled it");
  assert.deepEqual(attempt.problems, [{ word: 'off.', status: 'missing', heard: null }]);
  assert.deepEqual((await backend.call('get-state')).shadowAverage, { count: 1, matchRate: 85.7 });
});

test('old Azure scores stay historical and are not mixed into the transcript match average', async t => {
  const historical = {
    version: 2, revision: 4,
    settings: { language: 'en', retention: 0.9, dailyReviewLimit: 20, readingSpeed: 3, startAllowanceSeconds: 3, speakingTimeFactor: 2, explainAfterFailures: 3, azureRegion: 'swedencentral', ttsModel: 'eleven_v4', ttsVoice: 'cgSgspJ2msm6clMCkdW9', questionVoice: 'cjVigY5qzO86Huf0OWal' },
    passages: {},
    sentences: {},
    attempts: [{ id: attemptId(9), sentenceId: attemptId(8), kind: 'shadow', at: 1, said: null, timedOut: false, responseMs: null, speakMs: null, scores: { overall: 91, accuracy: 90, fluency: 92, completeness: 100, prosody: 88 }, problems: [] }],
  };
  const backend = harness(t, { store: historical });
  const state = await backend.call('get-state');
  assert.equal(state.shadowAverage, null, 'Azure scores are not turned into a transcript match percentage');
  assert.deepEqual(storedState(backend).attempts[0].scores, { overall: 91, accuracy: 90, fluency: 92, completeness: 100, prosody: 88 });
  assert.ok(fs.existsSync(path.join(backend.dataDirectory, 'store.v2.json')), 'the version 2 file is kept as a backup');
});

test('a version 2 store is upgraded: obsolete Azure and ElevenLabs settings are cleared, practice data stays', async t => {
  const historical = {
    version: 2, revision: 2,
    settings: { language: 'en', retention: 0.9, dailyReviewLimit: 20, readingSpeed: 3, startAllowanceSeconds: 3, speakingTimeFactor: 2, explainAfterFailures: 3, azureRegion: 'swedencentral', ttsModel: 'eleven_v4', ttsVoice: 'voice-old', questionVoice: 'voice-old' },
    passages: { [attemptId(8)]: { id: attemptId(8), source: 'x', nativeLanguage: 'zh-CN', targetLanguage: 'en-US', register: 'formal', sentenceIds: [], createdAt: 1 } },
    sentences: {},
    attempts: [],
  };
  const backend = harness(t, { store: historical });
  const state = await backend.call('get-state');
  assert.equal(state.settings.azureRegion, undefined);
  assert.equal(state.settings.ttsModel, '');
  assert.equal(state.settings.ttsVoice, '');
  assert.equal(state.settings.questionVoice, '');
  assert.equal(state.settings.sttModel, '');
  assert.equal(state.settings.language, undefined, 'the old interface-language field is dropped');
  assert.equal(state.settings.retention, 0.9);
  assert.equal(state.passages.length, 1);
  assert.equal(state.version, undefined, 'the store version is not part of the client view');
  await backend.call('save-settings', { retention: 0.91 });
  assert.equal(storedState(backend).version, 3, 'the upgraded store is written on the next change');
});

test('new profiles start with Russian to English (US) and no speech model chosen', async t => {
  const backend = harness(t);
  const state = await backend.call('get-state');
  assert.deepEqual([state.settings.nativeLanguage, state.settings.targetLanguage], ['ru-RU', 'en-US']);
  assert.deepEqual([state.settings.ttsModel, state.settings.ttsVoice, state.settings.sttModel], ['', '', '']);
  assert.deepEqual(state.secrets, { openRouterKey: false });
});

test('translate uses the pair in the settings, names it in the result and rejects the old input name', async t => {
  const backend = harness(t);
  await backend.call('save-settings', { nativeLanguage: 'zh-CN', targetLanguage: 'en-US' });
  const result = await backend.call('translate', { register: 'formal', text: CHINESE });
  assert.deepEqual([result.nativeLanguage, result.targetLanguage, result.versions.map(version => version.id)], ['zh-CN', 'en-US', ['sentences']]);
  assert.deepEqual(result.versions[0].sentences[0], { native: '这事挺难，但我做成了。', target: "I can't believe I pulled it off.", keyExpression: 'pulled it off' });
  assert.equal(backend.asked[0].context.systemPrompt, translationSystemPrompt('formal', 'zh-CN', 'en-US'));
  await assert.rejects(backend.call('translate', { register: 'formal', chinese: CHINESE }), /Write down/, 'the old input name is not read');
});

test('with the settings on another pair, the model is asked for that pair and the passage is saved under it', async t => {
  const backend = harness(t, { reply: japaneseReply });
  await backend.call('save-settings', { nativeLanguage: 'en-US', targetLanguage: 'ja-JP' });
  const result = await backend.call('translate', { register: 'formal', text: ENGLISH });
  assert.deepEqual(result.versions[0].sentences, [{ native: ENGLISH, target: JAPANESE, keyExpression: '散歩しましょう' }]);
  assert.equal(backend.asked[0].context.systemPrompt, translationSystemPrompt('formal', 'en-US', 'ja-JP'));
  assert.equal(backend.asked[0].context.messages[0].content, `English passage:\n\n${ENGLISH}`);
});

test('the catalog, voices, key check and paid test actions work through the backend', async t => {
  const backend = harness(t);
  await speechSetup(backend);
  const catalog = await backend.call('get-speech-catalog', {});
  assert.equal(catalog.tts.length, 4);
  assert.equal(catalog.stt.length, 2);
  assert.equal(catalog.cached, false);
  assert.deepEqual(catalog.suggested, { ttsModel: TTS_MODEL, ttsVoice: 'alloy', questionVoice: '', sttModel: 'cohere/transcribe-2-nano' });
  const cached = await backend.call('get-speech-catalog', {});
  assert.equal(cached.cached, true);
  assert.deepEqual(await backend.call('get-tts-voices', { modelId: TTS_MODEL }), { voices: ['alloy', 'verse'], voiceUnknown: false });
  await assert.rejects(backend.call('get-tts-voices', { modelId: 'not/in-catalog' }), /not in the catalog/);

  const connection = await backend.call('test-connection', {});
  assert.equal(connection.key.label, 'test key');
  assert.equal(connection.key.limit, 10);

  const voice = await backend.call('test-voice', {});
  assert.equal(voice.mime, 'audio/mpeg');
  assert.ok(Math.abs(voice.seconds - 1.300317) < 0.001);
  assert.equal(ttsRequests(backend).at(-1).init.headers.Authorization, `Bearer ${KEY}`);

  const transcription = await backend.call('test-transcription', { wavBase64, referenceText: "I'll tell him about it." });
  assert.equal(transcription.comparison.recognizedText, 'hello');
  assert.equal(transcription.comparison.sttModel, STT_MODEL);
  assert.equal(storedState(backend).attempts.length, 0, 'a test is not saved as practice');
});

test('secrets can be set, asked about and cleared, and bad names are refused', async t => {
  const backend = harness(t);
  assert.equal((await backend.call('get-state')).secrets.openRouterKey, false);
  const set = await backend.call('set-secret', { name: 'openRouterKey', value: KEY });
  assert.deepEqual(set.secrets, { openRouterKey: true });
  const secretsFile = path.join(backend.dataDirectory, 'secrets.json');
  const mode = fs.statSync(secretsFile).mode & 0o777;
  assert.equal(mode, 0o600, 'the key file is owner-only');
  assert.ok(!fs.readFileSync(secretsFile, 'utf8').includes('test-key-0123456789') === false);
  await assert.rejects(backend.call('set-secret', { name: 'azureKey', value: 'x' }), /Unknown key name/);
  await assert.rejects(backend.call('set-secret', { name: 'openRouterKey', value: 'has space' }), /spaces/);
  const cleared = await backend.call('clear-secret', { name: 'openRouterKey' });
  assert.deepEqual(cleared.secrets, { openRouterKey: false });
});

test('a transcription with no speech is reported as no-speech and records no attempt', async t => {
  const backend = harness(t, { transcription: () => Response.json({ text: '  ', usage: { seconds: 1 } }) });
  await backend.call('save-settings', { nativeLanguage: 'zh-CN', targetLanguage: 'en-US' });
  await speechSetup(backend);
  const { state } = await confirmedPassage(backend);
  const sentenceId = state.passages[0].sentences[0].id;
  await assert.rejects(backend.call('score-attempt', { attemptId: attemptId(2), sentenceId, kind: 'shadow', wavBase64 }), /not heard/);
  assert.equal(storedState(backend).attempts.length, 0);
});

test('a pronunciation hint is generated by the text model, cached with the sentence, and can be regenerated', async t => {
  const hintReply = JSON.stringify({ ipa: '/aɪm ˈrʌnɪŋ leɪt fər ðə ˈmiːtɪŋ/', stress: "I'm RUNning LATE for the MEETing", tip: 'Link "today" and "just".' });
  const backend = harness(t, { reply: hintReply });
  const { state } = await backend.call('create-passage', {
    register: 'formal',
    version: 'sentences',
    nativeLanguage: 'zh-CN',
    targetLanguage: 'en-US',
    source: CHINESE,
    sentences: [{ native: '我开会要迟到了。', target: "I'm running late for the meeting.", keyExpression: 'running late' }],
  });
  const sentenceId = state.passages[0].sentences[0].id;
  const first = await backend.call('pronunciation-hint', { sentenceId });
  assert.equal(first.hint.ipa, '/aɪm ˈrʌnɪŋ leɪt fər ðə ˈmiːtɪŋ/');
  assert.equal(first.hint.stress, "I'm RUNning LATE for the MEETing");
  assert.equal(first.hint.tip, 'Link "today" and "just".');
  assert.equal(backend.asked.length, 1);
  assert.match(backend.asked[0].context.messages[0].content, /I'm running late for the meeting\./);

  const cached = await backend.call('pronunciation-hint', { sentenceId });
  assert.deepEqual(cached.hint, first.hint);
  assert.equal(backend.asked.length, 1, 'a stored hint is not generated again');

  await backend.call('pronunciation-hint', { sentenceId, force: true });
  assert.equal(backend.asked.length, 2, 'a forced regeneration asks the model again');
  assert.equal(storedState(backend).sentences[sentenceId].pronunciationHint.ipa, '/aɪm ˈrʌnɪŋ leɪt fər ðə ˈmiːtɪŋ/');
});

test('an unusable hint reply is reported instead of stored', async t => {
  const backend = harness(t, { reply: 'sorry, I cannot do that' });
  const { state } = await backend.call('create-passage', {
    register: 'formal',
    version: 'sentences',
    nativeLanguage: 'zh-CN',
    targetLanguage: 'en-US',
    source: CHINESE,
    sentences: [{ native: '我开会要迟到了。', target: "I'm running late for the meeting.", keyExpression: 'running late' }],
  });
  const sentenceId = state.passages[0].sentences[0].id;
  await assert.rejects(backend.call('pronunciation-hint', { sentenceId }), /expected format/);
  assert.equal(storedState(backend).sentences[sentenceId].pronunciationHint, undefined);
});

test('pronunciation feedback uses the chosen audio-input model and returns estimates with word issues', async t => {
  const backend = harness(t);
  await speechSetup(backend);
  await backend.call('save-settings', { feedbackModel: 'google/gemini-3.8-flash' });
  const { state } = await backend.call('create-passage', {
    register: 'formal',
    version: 'sentences',
    nativeLanguage: 'zh-CN',
    targetLanguage: 'en-US',
    source: CHINESE,
    sentences: [{ native: '我开会要迟到了。', target: "I'm running late for the meeting.", keyExpression: 'running late' }],
  });
  const sentenceId = state.passages[0].sentences[0].id;
  const result = await backend.call('pronunciation-feedback', { sentenceId, wavBase64 });
  assert.deepEqual({ accuracy: result.feedback.accuracy, fluency: result.feedback.fluency, completeness: result.feedback.completeness }, { accuracy: 82, fluency: 74, completeness: 90 });
  assert.equal(result.feedback.summary, 'Clear and steady.');
  assert.deepEqual(result.feedback.words[0], { word: 'running', heardAs: 'Ryan', issue: 'word', tip: 'Say the two syllables.' });
  assert.equal(result.feedback.modelId, 'google/gemini-3.8-flash');
  assert.equal(result.recording.peakPercent > 1, true);
  const chat = backend.requests.filter(request => new URL(request.url).pathname === '/api/v1/chat/completions');
  assert.equal(chat.length, 1);
  const body = JSON.parse(chat[0].init.body);
  assert.equal(body.model, 'google/gemini-3.8-flash');
  assert.match(body.messages[1].content[0].text, /I'm running late for the meeting\./);
});

test('pronunciation feedback is refused without a model or a key, and a silent take is not sent', async t => {
  const backend = harness(t);
  await speechSetup(backend);
  const { state } = await backend.call('create-passage', {
    register: 'formal',
    version: 'sentences',
    nativeLanguage: 'zh-CN',
    targetLanguage: 'en-US',
    source: CHINESE,
    sentences: [{ native: '我开会要迟到了。', target: "I'm running late for the meeting.", keyExpression: 'running late' }],
  });
  const sentenceId = state.passages[0].sentences[0].id;
  await assert.rejects(backend.call('pronunciation-feedback', { sentenceId, wavBase64 }), /pronunciation-analysis model/);

  await backend.call('save-settings', { feedbackModel: 'google/gemini-3.8-flash' });
  const silent = Buffer.from(makeWav({ seconds: 2 })).toString('base64');
  await assert.rejects(backend.call('pronunciation-feedback', { sentenceId, wavBase64: silent }), /almost no sound in the recording \(peak 0%/);
  assert.equal(backend.requests.filter(request => new URL(request.url).pathname === '/api/v1/chat/completions').length, 0, 'a silent take costs nothing');
});

test('a read-aloud check compares the text with the transcript, keeps the AI feedback and shows it in the state', async t => {
  const feedback = () => Response.json({
    choices: [{ message: { content: JSON.stringify({ accuracy: 81, fluency: 70, completeness: 92, summary: 'Steady pace; watch the final sounds.', words: [{ word: 'about', heardAs: 'abou', issue: 'consonant', tip: 'Finish the t.' }] }) } }],
    usage: { prompt_tokens: 10, completion_tokens: 5 },
  });
  const backend = harness(t, { transcription: () => Response.json({ text: "I'll tell him about it", usage: { seconds: 3 } }), feedback });
  await speechSetup(backend);
  await backend.call('save-settings', { feedbackModel: 'google/gemini-3.8-flash' });

  const result = await backend.call('score-read-check', { text: "  I'll  tell him about it.  ", language: 'en-US', wavBase64 });
  assert.equal(result.record.text, "I'll tell him about it.");
  assert.equal(result.record.language, 'en-US');
  assert.equal(result.record.comparison.matchRate, 1);
  assert.equal(result.record.comparison.sttModel, STT_MODEL);
  assert.equal(result.record.feedback.accuracy, 81);
  assert.equal(result.record.feedback.modelId, 'google/gemini-3.8-flash');
  assert.equal(result.record.recording.seconds > 0, true);
  assert.equal(result.state.readChecks.length, 1);
  assert.equal(result.state.readChecks[0].text, "I'll tell him about it.");

  const stored = storedState(backend).readChecks;
  assert.equal(stored.length, 1);
  assert.equal(stored[0].comparison.referenceText, undefined, 'the reference text is stored once');
  assert.equal(stored[0].feedback.words[0].word, 'about');

  assert.equal(sttRequests(backend).length, 1);
  const chat = backend.requests.filter(request => new URL(request.url).pathname === '/api/v1/chat/completions');
  assert.equal(chat.length, 1);
  const body = JSON.parse(chat[0].init.body);
  assert.equal(body.model, 'google/gemini-3.8-flash');
  assert.match(body.messages[1].content[0].text, /I'll tell him about it\./);
});

test('local OpenPronounce assessment posts the recording and text and returns its scores', async t => {
  const assessment = {
    mode: 'read', score: 81.5, scores: { total: 81.5, accuracy: 86.8, fluency: 82.5, prosodic: 82.4 },
    reliable: true, reasons: [], transcription: "I'LL TELL HIM ABOUT IT", errors: [],
  };
  const backend = harness(t, { extraRoutes: [
    ['/health', { body: { ok: true, service: 'openpronounce', version: '1.1.0', languages: ['en', 'fr'] }, contentType: 'application/json' }],
    ['/assess', { body: assessment, contentType: 'application/json' }],
  ] });
  await backend.call('save-settings', { localAssessment: true });
  const { health } = await backend.call('test-local-assessment');
  assert.deepEqual(health, { ok: true, service: 'openpronounce', version: '1.1.0', languages: ['en', 'fr'] });

  const result = await backend.call('local-pronunciation-assessment', { text: "I'll tell him about it.", language: 'en-US', wavBase64 });
  assert.deepEqual(result.assessment, assessment);
  assert.equal(result.recording.seconds > 0, true);
  const request = backend.requests.find(item => item.url.endsWith('/assess'));
  const body = JSON.parse(request.init.body);
  assert.equal(body.text, "I'll tell him about it.");
  assert.equal(body.language, 'en');
  assert.equal(body.audio_base64, wavBase64);
  assert.equal(backend.requests.filter(item => item.url.endsWith('/assess')).length, 1);
});

test('free-speech local assessment sends no reference text', async t => {
  const assessment = { mode: 'free', score: 64.2, scores: { total: 64.2, accuracy: 60, fluency: 70 }, reliable: true, reasons: [], transcription: 'HELLO THERE', unclearWords: ['there'], words: [] };
  const backend = harness(t, { extraRoutes: [['/assess', { body: assessment, contentType: 'application/json' }]] });
  await backend.call('save-settings', { localAssessment: true });
  const result = await backend.call('local-free-assessment', { language: 'en-US', wavBase64 });
  assert.deepEqual(result.assessment, assessment);
  const body = JSON.parse(backend.requests.find(item => item.url.endsWith('/assess')).init.body);
  assert.equal(body.text, '');
  assert.equal(body.language, 'en');
});

test('a local-only read-aloud check stores the OpenPronounce result without OpenRouter calls', async t => {
  const assessment = { mode: 'read', score: 49.4, scores: { total: 49.4, accuracy: 53.1, fluency: 61.8, prosodic: 49.3 }, reliable: true, reasons: [], transcription: 'I HAVE THREE BROTHERS', errors: [{ word: 'three', expected: 'θɹi', heard: 'sri', missing: false, confidence: 0.9, phones: [] }] };
  const backend = harness(t, { extraRoutes: [['/assess', { body: assessment, contentType: 'application/json' }]] });
  await backend.call('save-settings', { localAssessment: true, readCheckSource: 'local' });
  const before = backend.requests.length;
  const result = await backend.call('local-read-check', { text: 'I have three brothers.', language: 'en-US', wavBase64 });
  assert.equal(result.record.source, 'local');
  assert.equal(result.record.text, 'I have three brothers.');
  assert.deepEqual(result.record.local, assessment);
  assert.equal(result.state.readChecks.length, 1);
  assert.equal(result.state.readChecks[0].source, 'local');
  assert.equal(backend.requests.length, before + 1, 'only the local service was called');
  assert.ok(backend.requests[backend.requests.length - 1].url.endsWith('/assess'));
  assert.equal(storedState(backend).readChecks.length, 1);
});

test('local OpenPronounce assessment is refused when off, unsupported, silent, or unreachable', async t => {
  const backend = harness(t);
  await assert.rejects(backend.call('local-pronunciation-assessment', { text: 'Hello.', language: 'en-US', wavBase64 }), /turned off/);
  await assert.rejects(backend.call('test-local-assessment'), /did not answer as expected/);
  await assert.rejects(backend.call('local-service-control', { action: 'delete' }), /Unknown local pronunciation service action/);
  await backend.call('save-settings', { localAssessment: true });
  await assert.rejects(backend.call('local-pronunciation-assessment', { text: 'Hello.', language: 'ja-JP', wavBase64 }), /supports English/);
  const silent = Buffer.from(makeWav({ seconds: 2 })).toString('base64');
  const before = backend.requests.length;
  await assert.rejects(backend.call('local-pronunciation-assessment', { text: 'Hello.', language: 'en-US', wavBase64: silent }), /almost no sound/);
  assert.equal(backend.requests.length, before, 'a silent take is not sent to the local service');
});
test('a read-aloud example is spoken with the configured voice and is not stored', async t => {
  const backend = harness(t);
  await speechSetup(backend);
  const result = await backend.call('read-check-example', { text: '  I live in a small town.  ' });
  assert.equal(result.mime, 'audio/mpeg');
  assert.equal(result.modelId, TTS_MODEL);
  assert.equal(result.voice, 'alloy');
  assert.equal(result.base64, Buffer.from(MP3).toString('base64'));
  assert.equal(ttsRequests(backend).length, 1);
  const body = JSON.parse(ttsRequests(backend)[0].init.body);
  assert.equal(body.input, 'I live in a small town.');
  assert.equal(body.model, TTS_MODEL);
  assert.equal(body.voice, 'alloy');
  assert.equal(storedState(backend).readChecks.length, 0, 'the example audio is not kept');

  await assert.rejects(backend.call('read-check-example', { text: '   ' }), /Paste or type/);
  await backend.call('save-settings', { ttsModel: '' });
  await assert.rejects(backend.call('read-check-example', { text: 'Hello.' }), /speech model/i);
});

test('a read-aloud check accepts a fragment longer than the 30-second take limit', async t => {
  const backend = harness(t, { transcription: () => Response.json({ text: 'Hello.', usage: { seconds: 35 } }) });
  await speechSetup(backend);
  await backend.call('save-settings', { feedbackModel: 'google/gemini-3.8-flash' });
  const long = Buffer.from(makeWav({ seconds: 35, amplitude: 0.2 })).toString('base64');
  const result = await backend.call('score-read-check', { text: 'Hello.', language: 'en-US', wavBase64: long });
  assert.equal(result.record.recording.seconds, 35);
  assert.equal(result.record.comparison.matchRate, 1);
});

test('a read-aloud check is refused without a model, a text or a voice, and a silent take costs nothing', async t => {
  const backend = harness(t);
  await speechSetup(backend);
  await backend.call('save-settings', { feedbackModel: 'google/gemini-3.8-flash' });
  await assert.rejects(backend.call('score-read-check', { text: '   ', language: 'en-US', wavBase64 }), /Paste or type/);
  await assert.rejects(backend.call('score-read-check', { text: 'a'.repeat(3001), language: 'en-US', wavBase64 }), /too long/);

  await backend.call('save-settings', { feedbackModel: '' });
  await assert.rejects(backend.call('score-read-check', { text: 'Hello.', language: 'en-US', wavBase64 }), /pronunciation-analysis model/);

  await backend.call('save-settings', { feedbackModel: 'google/gemini-3.8-flash' });
  const silent = Buffer.from(makeWav({ seconds: 2 })).toString('base64');
  await assert.rejects(backend.call('score-read-check', { text: 'Hello.', language: 'en-US', wavBase64: silent }), /almost no sound in the recording \(peak 0%/);
  assert.equal(backend.requests.filter(request => new URL(request.url).pathname === '/api/v1/audio/transcriptions').length, 0, 'a silent take is not transcribed');
  assert.equal(backend.requests.filter(request => new URL(request.url).pathname === '/api/v1/chat/completions').length, 0, 'a silent take is not analysed');
});

test('the read-aloud history can be cleared', async t => {
  const backend = harness(t, { transcription: () => Response.json({ text: 'hello', usage: { seconds: 1 } }) });
  await speechSetup(backend);
  await backend.call('save-settings', { feedbackModel: 'google/gemini-3.8-flash' });
  const first = await backend.call('score-read-check', { text: 'Hello.', language: 'en-US', wavBase64 });
  assert.equal(first.state.readChecks.length, 1);
  const state = await backend.call('clear-read-checks');
  assert.deepEqual(state.readChecks, []);
  assert.deepEqual(storedState(backend).readChecks, []);
});

test('free conversation transcribes the turn, asks the text model and returns a spoken reply with corrections', async t => {
  const conversation = JSON.stringify({
    reply: 'Sounds good! What time works for you?',
    corrections: [{ learner: 'I very like it', better: 'I really like it', why: 'really, not very' }],
    tip: 'Try a full sentence next time.',
  });
  const backend = harness(t, { reply: conversation });
  await speechSetup(backend);
  const result = await backend.call('conversation-reply', {
    turns: [{ role: 'user', text: 'Hello' }, { role: 'assistant', text: 'Hi! How are you?' }],
    wavBase64,
  });
  assert.equal(result.transcript, 'hello');
  assert.equal(result.reply, 'Sounds good! What time works for you?');
  assert.deepEqual(result.corrections, [{ learner: 'I very like it', better: 'I really like it', why: 'really, not very' }]);
  assert.equal(result.tip, 'Try a full sentence next time.');
  assert.equal(result.audio.mime, 'audio/mpeg');
  assert.equal(result.ttsModel, TTS_MODEL);
  assert.equal(result.sttModel, STT_MODEL);
  assert.equal(backend.asked.length, 1);
  const request = backend.asked[0];
  assert.match(request.context.systemPrompt, /CEFR level is B1/);
  assert.deepEqual(request.context.messages.map(message => message.role), ['user']);
  assert.match(request.context.messages[0].content, /Conversation so far:/);
  assert.match(request.context.messages[0].content, /Learner: Hello/);
  assert.match(request.context.messages[0].content, /Partner: Hi! How are you\?/);
  assert.match(request.context.messages[0].content, /latest spoken message \(transcribed\): hello/);
  assert.equal(backend.requests.filter(item => new URL(item.url).pathname === '/api/v1/audio/transcriptions').length, 1);
  assert.equal(backend.requests.filter(item => new URL(item.url).pathname === '/api/v1/audio/speech').length, 1);
});

test('a conversation turn without speech is reported and nothing else is billed', async t => {
  const backend = harness(t, { reply: JSON.stringify({ reply: 'Hello!', corrections: [], tip: '' }), transcription: () => Response.json({ text: '  ', usage: { seconds: 1 } }) });
  await speechSetup(backend);
  await assert.rejects(backend.call('conversation-reply', { turns: [], wavBase64 }), /not heard/);
  assert.equal(backend.asked.length, 0);
  assert.equal(backend.requests.filter(item => new URL(item.url).pathname === '/api/v1/audio/speech').length, 0);
});

test('a silent conversation recording is not sent at all', async t => {
  const backend = harness(t, { reply: JSON.stringify({ reply: 'Hello!', corrections: [], tip: '' }) });
  await speechSetup(backend);
  const silent = Buffer.from(makeWav({ seconds: 2 })).toString('base64');
  await assert.rejects(backend.call('conversation-reply', { turns: [], wavBase64: silent }), /almost no sound in the recording \(peak 0%/);
  assert.equal(backend.requests.filter(item => new URL(item.url).pathname === '/api/v1/audio/transcriptions').length, 0);
});

test('a silent take is reported before a billed transcription request', async t => {
  const backend = harness(t);
  await backend.call('save-settings', { nativeLanguage: 'zh-CN', targetLanguage: 'en-US' });
  await speechSetup(backend);
  const { state } = await confirmedPassage(backend);
  const sentenceId = state.passages[0].sentences[0].id;
  const silent = Buffer.from(makeWav({ seconds: 2 })).toString('base64');
  await assert.rejects(backend.call('score-attempt', { attemptId: attemptId(3), sentenceId, kind: 'shadow', wavBase64: silent }), /almost no sound/);
  assert.equal(sttRequests(backend).length, 0, 'no paid request for a silent take');
  assert.equal(storedState(backend).attempts.length, 0);
});

test('deleting a passage removes its audio files', async t => {
  const backend = harness(t);
  await backend.call('save-settings', { nativeLanguage: 'zh-CN', targetLanguage: 'en-US' });
  await speechSetup(backend);
  const { passageId, state } = await confirmedPassage(backend);
  const sentenceId = state.passages[0].sentences[0].id;
  await backend.call('synthesize-sentence', { sentenceId });
  const audioFile = path.join(backend.dataDirectory, 'audio', `${sentenceId}.mp3`);
  assert.ok(fs.existsSync(audioFile));
  await backend.call('delete-passage', { passageId });
  assert.equal(fs.existsSync(audioFile), false);
});

test('the legacy MP3 audio of an imported passage plays without a mime record', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'speak-english-legacy-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const passageId = attemptId(20);
  const sentenceId = attemptId(21);
  fs.mkdirSync(path.join(directory, 'audio'), { recursive: true });
  fs.writeFileSync(path.join(directory, 'audio', `${sentenceId}.mp3`), MP3);
  const store = {
    version: 3, revision: 1,
    settings: {},
    passages: { [passageId]: { id: passageId, source: 'x', nativeLanguage: 'zh-CN', targetLanguage: 'en-US', register: 'formal', sentenceIds: [sentenceId], createdAt: 1 } },
    sentences: { [sentenceId]: { id: sentenceId, passageId, native: 'x', target: 'hello', keyExpression: '', audio: { seconds: 1.3, modelId: 'eleven_v4', voiceId: 'old', createdAt: 1 } } },
    attempts: [],
  };
  fs.writeFileSync(path.join(directory, 'store.json'), JSON.stringify(store));
  const handlers = new Map();
  const ctx = { dataDirectory: directory, signal: new AbortController().signal, handle: (name, handler) => handlers.set(name, handler), inference: { catalog: async () => ({ models: [], slots: {} }), complete: async () => ({}) } };
  createBackend(ctx, {});
  const audio = await handlers.get('sentence-audio')({ sentenceId });
  assert.equal(audio.mime, 'audio/mpeg');
  assert.deepEqual(new Uint8Array(Buffer.from(audio.base64, 'base64')), MP3);
});
