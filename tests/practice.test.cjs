'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createBackend } = require('../src/backend/backend.cjs');
const { recordComparison, judgeRecall, recallStatus, shadowAverage, problemWords } = require('../src/backend/attempts.cjs');
const { compareTranscript } = require('../src/backend/speech/compare.cjs');
const { defaultSettings } = require('../src/backend/settings.cjs');
const { fixtureBytes, fixtureJson, fakeFetchRoutes } = require('./helpers.cjs');

const SENTENCE = '11111111-1111-4111-8111-111111111111';
const attemptId = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = text => new Date(text).getTime();
const comparisonOf = (reference, transcript) => compareTranscript(reference, transcript, { spaced: true });

function stateWithSentence() {
  return { settings: defaultSettings(), passages: {}, attempts: [], sentences: { [SENTENCE]: { id: SENTENCE, target: 'I will tell him about it.', schedule: null } } };
}

test('problemWords keeps the reference words the transcript missed or heard as other words', () => {
  assert.deepEqual(problemWords(comparisonOf('I will tell him about it.', 'I will tell him about it')), []);
  assert.deepEqual(problemWords(comparisonOf('I will tell him about it.', 'I will sell him about it')), [{ word: 'tell', status: 'replaced', heard: 'sell' }]);
  assert.deepEqual(problemWords(comparisonOf('I will tell him about it.', 'I will tell him it')), [{ word: 'about', status: 'missing', heard: null }]);
  assert.deepEqual(problemWords(null), []);
});

test('the comparison and the verdict of one attempt may arrive in either order', () => {
  for (const order of [['comparison', 'verdict'], ['verdict', 'comparison']]) {
    const state = stateWithSentence();
    const now = at('2026-11-14T10:00:00');
    const steps = {
      comparison: () => recordComparison(state, { attemptId: attemptId(1), sentenceId: SENTENCE, kind: 'recall', comparison: comparisonOf('I will tell him about it.', 'I will sell him about it'), now }),
      verdict: () => judgeRecall(state, { attemptId: attemptId(1), sentenceId: SENTENCE, said: true, responseMs: 2400.4, speakMs: 3100, now }),
    };
    for (const step of order) steps[step]();
    assert.equal(state.attempts.length, 1, order.join(' then '));
    const [attempt] = state.attempts;
    assert.deepEqual([attempt.said, attempt.responseMs, attempt.speakMs, attempt.scores, attempt.problems.length], [true, 2400, 3100, null, 1]);
    assert.equal(attempt.comparison.recognizedText, 'I will sell him about it');
  }
});

test('the first successful recall schedules the sentence for the next study day', () => {
  const state = stateWithSentence();
  const now = at('2026-11-14T10:00:00');
  assert.equal(recallStatus(state, state.sentences[SENTENCE], now), 'pending');
  judgeRecall(state, { attemptId: attemptId(1), sentenceId: SENTENCE, said: true, now });
  const { schedule } = state.sentences[SENTENCE];
  assert.deepEqual([schedule.state, schedule.scheduled_days, schedule.dueDay, schedule.reps], [2, 1, '2026-11-15', 1]);
  assert.equal(recallStatus(state, state.sentences[SENTENCE], now), 'scheduled');
  assert.throws(() => judgeRecall(state, { attemptId: attemptId(2), sentenceId: SENTENCE, said: true, now }), /already in review/);
});

test('a missed recall schedules nothing and comes back on the next study day, which starts at 4 a.m.', () => {
  const state = stateWithSentence();
  const sentence = state.sentences[SENTENCE];
  judgeRecall(state, { attemptId: attemptId(1), sentenceId: SENTENCE, said: false, now: at('2026-11-14T23:30:00') });
  assert.equal(sentence.schedule, null);
  assert.equal(recallStatus(state, sentence, at('2026-11-14T23:45:00')), 'tomorrow');
  assert.equal(recallStatus(state, sentence, at('2026-11-15T03:59:00')), 'tomorrow');
  assert.throws(() => judgeRecall(state, { attemptId: attemptId(2), sentenceId: SENTENCE, said: true, now: at('2026-11-15T03:59:00') }), /Try again tomorrow/);
  assert.equal(recallStatus(state, sentence, at('2026-11-15T04:01:00')), 'pending');
  judgeRecall(state, { attemptId: attemptId(2), sentenceId: SENTENCE, said: true, now: at('2026-11-15T04:01:00') });
  assert.equal(sentence.schedule.dueDay, '2026-11-16');
});

test('a transcript comparison never creates a schedule', () => {
  const state = stateWithSentence();
  recordComparison(state, { attemptId: attemptId(1), sentenceId: SENTENCE, kind: 'shadow', comparison: comparisonOf('I will tell him about it.', 'I will tell him about it'), now: 1 });
  recordComparison(state, { attemptId: attemptId(2), sentenceId: SENTENCE, kind: 'recall', comparison: comparisonOf('I will tell him about it.', 'I will sell him about it'), now: 2 });
  assert.equal(state.sentences[SENTENCE].schedule, null);
  assert.deepEqual(state.attempts.map(attempt => attempt.said), [null, null]);
});

test('attempt input is validated', () => {
  const base = { attemptId: attemptId(1), sentenceId: SENTENCE, said: true, now: 1 };
  const refused = [
    [{ attemptId: 'nope' }, /practice record id is not valid/], [{ sentenceId: 'missing' }, /sentence was not found/], [{ sentenceId: '__proto__' }, /sentence was not found/],
    [{ said: 'yes' }, /Choose/], [{ responseMs: -1 }, /duration is not valid/], [{ speakMs: Infinity }, /duration is not valid/],
  ];
  for (const [overrides, expected] of refused) {
    const state = stateWithSentence();
    assert.throws(() => judgeRecall(state, { ...base, ...overrides }), expected, JSON.stringify(overrides));
    assert.equal(state.sentences[SENTENCE].schedule, null);
  }
  const state = stateWithSentence();
  assert.throws(() => recordComparison(state, { attemptId: attemptId(1), sentenceId: SENTENCE, kind: 'listen', comparison: null, now: 1 }), /Unknown kind/);
  recordComparison(state, { attemptId: attemptId(1), sentenceId: SENTENCE, kind: 'shadow', comparison: null, now: 1 });
  assert.throws(() => judgeRecall(state, base), /already used elsewhere/);
});

test('the shadowing average covers the ten most recent compared shadow attempts only', () => {
  const state = stateWithSentence();
  assert.equal(shadowAverage(state), null);
  const scored = (id, kind, matchRate) => state.attempts.push({ id, sentenceId: SENTENCE, kind, at: id, comparison: matchRate === null ? null : { matchRate } });
  scored(1, 'shadow', 0.5);
  scored(2, 'recall', 1);
  for (let n = 3; n <= 12; n += 1) scored(n, 'shadow', n === 12 ? 0.85 : 0.9);
  scored(13, 'shadow', null);
  assert.deepEqual(shadowAverage(state), { count: 10, matchRate: 89.5 });
});

// ---- through the backend operations ----

const KEY = 'sk-or-v1-test-key-0123456789';
const wavBase64 = Buffer.from(fixtureBytes('audio', 'tell-him-16k.wav')).toString('base64');

function harness(t, transcripts = []) {
  const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'speak-english-practice-'));
  t.after(() => fs.rmSync(dataDirectory, { recursive: true, force: true }));
  const handlers = new Map();
  let next = 0;
  const routes = [
    ['/audio/speech/models', { body: fixtureJson('openrouter', 'speech-models.json'), contentType: 'application/json' }],
    ['/models?output_modalities=speech', { body: fixtureJson('openrouter', 'models-speech.json'), contentType: 'application/json' }],
    ['/audio/transcriptions/models', { body: fixtureJson('openrouter', 'transcription-models.json'), contentType: 'application/json' }],
    ['/models?output_modalities=transcription', { body: fixtureJson('openrouter', 'models-transcription.json'), contentType: 'application/json' }],
    ['/audio/speech', () => new Response(fixtureBytes('audio', 'sell-him.mp3'), { status: 200, headers: { 'Content-Type': 'audio/mpeg' } })],
    ['/audio/transcriptions', () => Response.json({ text: transcripts[next++] ?? 'I will tell him about it', usage: { seconds: 2 } })],
  ];
  const { fetchImpl } = fakeFetchRoutes(routes);
  const model = { provider: 'fixture', id: 'cheap-model' };
  const ctx = {
    dataDirectory,
    signal: new AbortController().signal,
    handle: (name, handler) => handlers.set(name, handler),
    inference: { catalog: async () => ({ models: [model], slots: { cheap: { model } } }), complete: async () => ({}) },
  };
  createBackend(ctx, { fetchImpl });
  const call = (name, input) => handlers.get(name)(input);
  return { dataDirectory, call, hear: texts => transcripts.push(...texts) };
}

async function passageReady(backend, passage = { register: 'casual', version: 'brief', nativeLanguage: 'zh-CN', targetLanguage: 'en-US', source: '我会把这事告诉他。我搞定了。' }) {
  await backend.call('set-secret', { name: 'openRouterKey', value: KEY });
  await backend.call('save-settings', { ttsModel: 'openai/gpt-4o-mini-tts', ttsVoice: 'alloy', sttModel: 'openai/whisper-1' });
  const { passageId, state } = await backend.call('create-passage', {
    ...passage,
    sentences: passage.sentences ?? [{ native: '我会把这事告诉他。', target: 'I will tell him about it.', keyExpression: 'tell him about it' }, { native: '我搞定了。', target: 'Nailed it.', keyExpression: '' }],
  });
  return { passageId, sentenceIds: state.passages[0].sentences.map(sentence => sentence.id) };
}

test('shadowing: each compared attempt is logged and moves the recent average', async t => {
  const backend = harness(t, ['I will tell him about', 'I will tell him about it']);
  const { sentenceIds } = await passageReady(backend);
  const first = await backend.call('score-attempt', { attemptId: attemptId(1), sentenceId: sentenceIds[0], kind: 'shadow', wavBase64 });
  assert.equal(first.comparison.counts.same, 5);
  assert.equal(first.comparison.counts.missing, 1);
  assert.deepEqual(first.state.shadowAverage, { count: 1, matchRate: 83.3 });
  const second = await backend.call('score-attempt', { attemptId: attemptId(2), sentenceId: sentenceIds[0], kind: 'shadow', wavBase64 });
  assert.deepEqual(second.state.shadowAverage, { count: 2, matchRate: 91.7 });
  assert.equal(second.state.passages[0].sentences[0].recall, 'pending', 'shadowing does not schedule');
  const stored = JSON.parse(fs.readFileSync(path.join(backend.dataDirectory, 'store.json'), 'utf8')).attempts;
  assert.deepEqual(stored.map(attempt => [attempt.kind, attempt.scores, attempt.problems.length]), [['shadow', null, 1], ['shadow', null, 0]]);
});

test('shadowing: a recording with no speech is reported and not logged', async t => {
  const backend = harness(t);
  const { sentenceIds } = await passageReady(backend);
  backend.hear(['   ']);
  await assert.rejects(backend.call('score-attempt', { attemptId: attemptId(1), sentenceId: sentenceIds[0], kind: 'shadow', wavBase64 }), /sentence was not heard/);
  assert.equal((await backend.call('get-state')).shadowAverage, null);
  assert.equal(JSON.parse(fs.readFileSync(path.join(backend.dataDirectory, 'store.json'), 'utf8')).attempts.length, 0);
});

test('recall: said sentences are scheduled, missed ones wait, and the view says which is which', async t => {
  const backend = harness(t);
  const { sentenceIds } = await passageReady(backend);
  await backend.call('judge-recall', { attemptId: attemptId(1), sentenceId: sentenceIds[0], said: true, responseMs: 1800, speakMs: 2500 });
  const state = await backend.call('judge-recall', { attemptId: attemptId(2), sentenceId: sentenceIds[1], said: false, responseMs: 9000 });
  assert.deepEqual(state.passages[0].sentences.map(sentence => [sentence.recall, sentence.schedule?.scheduled_days ?? null]), [['scheduled', 1], ['tomorrow', null]]);
  await assert.rejects(backend.call('judge-recall', { attemptId: attemptId(3), sentenceId: sentenceIds[1], said: true }), /Try again tomorrow/);
  backend.hear(['I will tell him about it']);
  const scored = await backend.call('score-attempt', { attemptId: attemptId(1), sentenceId: sentenceIds[0], kind: 'recall', wavBase64 });
  assert.equal(scored.state.shadowAverage, null, 'recall comparisons are kept apart from the shadowing average');
});

test('whole-passage readings: the first is kept for good, later ones replace each other', async t => {
  const backend = harness(t);
  const { passageId } = await passageReady(backend);
  const reading = text => ({ passageId, base64: Buffer.from(text).toString('base64'), mime: 'audio/webm;codecs=opus', seconds: 42.5 });
  const heard = async slot => Buffer.from((await backend.call('reading-audio', { passageId, slot })).base64, 'base64').toString();
  await assert.rejects(backend.call('reading-audio', { passageId, slot: 'first' }), /does not exist yet/);

  let state = await backend.call('save-reading', reading('take one'));
  assert.deepEqual([state.passages[0].firstReading.seconds, state.passages[0].latestReading], [42.5, null]);
  await backend.call('save-reading', reading('take two'));
  state = await backend.call('save-reading', reading('take three'));
  assert.equal(state.passages[0].latestReading.mime, 'audio/webm;codecs=opus');
  assert.deepEqual([await heard('first'), await heard('latest')], ['take one', 'take three']);
  assert.deepEqual(fs.readdirSync(path.join(backend.dataDirectory, 'readings')).sort(), [`${passageId}.first`, `${passageId}.latest`]);

  const refused = [
    [{ mime: 'text/html' }, /recording format/], [{ mime: 'audio/webm\r\nx' }, /recording format/], [{ seconds: 0 }, /length of the recording/], [{ seconds: 601 }, /length of the recording/],
    [{ base64: '' }, /empty or too long/], [{ passageId: 'missing' }, /passage was not found/],
  ];
  for (const [overrides, expected] of refused) await assert.rejects(backend.call('save-reading', { ...reading('x'), ...overrides }), expected, JSON.stringify(overrides));
  await assert.rejects(backend.call('reading-audio', { passageId, slot: '../../secrets' }), /does not exist yet/);

  await backend.call('delete-passage', { passageId });
  assert.deepEqual(fs.readdirSync(path.join(backend.dataDirectory, 'readings')), []);
});

test('deleting a passage also removes its practice log', async t => {
  const backend = harness(t);
  const { passageId, sentenceIds } = await passageReady(backend);
  await backend.call('score-attempt', { attemptId: attemptId(1), sentenceId: sentenceIds[0], kind: 'shadow', wavBase64 });
  await backend.call('delete-passage', { passageId });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(backend.dataDirectory, 'store.json'), 'utf8')).attempts, []);
});
