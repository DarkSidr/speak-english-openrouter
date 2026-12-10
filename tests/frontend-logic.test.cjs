'use strict';

// The frontend's pure modules are ES modules; they are loaded here with import().
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { describeWav, recordedWavProblem } = require('../src/backend/speech/wav.cjs');
const { compareTranscript } = require('../src/backend/speech/compare.cjs');

const load = name => import(pathToFileURL(path.join(__dirname, '..', 'src', 'frontend', name)).href);
const compare = (reference, transcript, spaced = true) => compareTranscript(reference, transcript, { spaced });

test('words keep the reference spelling and are marked good, wrong or missed', async () => {
  const { markWords } = await load('word-marking.js');
  assert.deepEqual(markWords(compare('I will tell him about it.', 'I will sell him about it')), [
    { text: 'I', status: 'good', heard: 'I' }, { text: 'will', status: 'good', heard: 'will' }, { text: 'tell', status: 'wrong', heard: 'sell' },
    { text: 'him', status: 'good', heard: 'him' }, { text: 'about', status: 'good', heard: 'about' }, { text: 'it.', status: 'good', heard: 'it' },
  ]);
  assert.deepEqual(markWords(compare('I will tell him all about it tomorrow.', 'I will tell him about it')).filter(word => word.status === 'missed').map(word => word.text), ['all', 'tomorrow.']);
  assert.ok(markWords(compare('Hello world.', 'hello world')).every(word => word.status === 'good'));
});

test('words the speaker added are marked extra and do not shift the reference spelling', async () => {
  const { markWords } = await load('word-marking.js');
  assert.deepEqual(markWords(compare("I can't believe.", "it i can't believe")), [
    { text: 'it', status: 'extra', heard: 'it' }, { text: 'I', status: 'good', heard: 'i' },
    { text: "can't", status: 'good', heard: "can't" }, { text: 'believe.', status: 'good', heard: 'believe' },
  ]);
});

test('a word the recognizer was unsure of gets its own mark', async () => {
  const { markWords } = await load('word-marking.js');
  const words = markWords({ words: [{ text: 'coffee.', status: 'same', heard: 'coffee.', unsure: true }, { text: 'tea', status: 'same', heard: 'tea' }] });
  assert.deepEqual(words.map(word => word.status), ['unsure', 'good']);
});

test('a sentence written without spaces is marked letter by letter, with the punctuation kept', async () => {
  const { markWords } = await load('word-marking.js');
  const mandarin = markWords(compare('今天天气很好。', '今天天气好', false));
  assert.equal(mandarin.map(word => word.text).join(''), '今天天气很好。');
  assert.deepEqual(mandarin.filter(word => word.status === 'missed').map(word => word.text), ['很']);
  const japanese = markWords(compare('今日は天気がいい。', '今日は天気がいい', false));
  assert.ok(japanese.every(word => word.status === 'good'));
});

test('the match line is a transcript word match with WER, never a pronunciation score', async () => {
  const { matchLine } = await load('word-marking.js');
  assert.equal(matchLine(compare('I will tell him about it.', 'I will sell him about it')), 'Transcript word match 83% · WER 0.17 (5/6 words matched)');
  assert.equal(matchLine(compare('Hello there.', 'hello there')), 'Transcript word match 100% · WER 0 (2/2 words matched)');
  assert.equal(matchLine({ wer: null, wordCount: 0, counts: { same: 0 }, matchRate: null }), 'There is no text to compare.');
});

test('the frontend and the backend agree on the languages and how each is counted', async () => {
  const frontend = await load('languages.js');
  const backend = require('../src/backend/languages.cjs');
  const counted = languages => Object.entries(languages).map(([code, language]) => [code, language.spaced, language.readBy]);
  assert.deepEqual(counted(frontend.LANGUAGES), counted(backend.LANGUAGES));
  assert.deepEqual(frontend.DEFAULT_READING_SPEED, { char: 5, word: 3 });
  assert.deepEqual(frontend.DEFAULT_READING_SPEED, backend.DEFAULT_READING_SPEED);
});

test('languages are named in English, with the region where one language has several', async () => {
  const { languageName, languageLabel, languageOptions, LANGUAGE_CODES } = await load('languages.js');
  assert.deepEqual([languageName('en-US'), languageLabel('en-US'), languageLabel('ja-JP'), languageLabel('zh-CN'), languageLabel('zh-HK')], ['English', 'English (United States)', 'Japanese', 'Chinese (Mandarin, Simplified)', 'Cantonese (Hong Kong, Traditional)']);
  assert.equal(new Set(languageOptions().map(option => option.label)).size, LANGUAGE_CODES.length, 'no two languages share a label');
});

test('conversation takes are merged into one WAV with a gap between them', async () => {
  const { encodeWav, mergeWavs } = await load('wav.js');
  const { describeWav } = require('../src/backend/speech/wav.cjs');
  const first = encodeWav(new Float32Array(16000).fill(0.1));
  const second = encodeWav(new Float32Array(32000).fill(0.1));
  const merged = mergeWavs([first, second], 0.5);
  assert.equal(describeWav(merged).seconds, 3.5);
  assert.equal(mergeWavs([], 0.5).length, 0);
});

test('the browser-side WAV encoder produces exactly what the scoring check accepts', async () => {
  const { encodeWav, toBase64, fromBase64 } = await load('wav.js');
  const samples = Float32Array.from({ length: 16000 * 2 }, (_, index) => Math.sin(index / 20) * 1.5);
  const wav = encodeWav(samples);
  assert.deepEqual(describeWav(wav), { audioFormat: 1, channels: 1, sampleRate: 16000, bitsPerSample: 16, dataBytes: 64000, seconds: 2 });
  assert.equal(recordedWavProblem(wav), null);
  const view = new DataView(wav.buffer);
  const peaks = Array.from({ length: samples.length }, (_, index) => view.getInt16(44 + index * 2, true));
  assert.deepEqual([Math.max(...peaks), Math.min(...peaks)], [32767, -32768], 'samples beyond ±1 are clamped, not wrapped');
  assert.deepEqual(fromBase64(toBase64(wav)), wav);
});

test('local phone errors are grouped into repeated patterns', async () => {
  const { phonePatterns } = await load('local-assessment-view.js');
  const patterns = phonePatterns({ errors: [
    { phones: [{ expected: 'ð', heard: 's' }, { expected: 'z', heard: 's' }] },
    { phones: [{ expected: 'ð', heard: 's' }, { expected: 'θ', heard: 's' }] },
    { phones: [{ expected: 'z', heard: 's' }] },
  ] });
  assert.deepEqual(patterns, [['ð → s', 2], ['z → s', 2], ['θ → s', 1]]);
  assert.deepEqual(phonePatterns({ errors: [{ phones: [{ expected: 'aɪ', heard: 'aɪ' }] }] }), []);
});

test('conversation turns are summarised and averaged locally', async () => {
  const { aggregateLocal, localSummaryLine } = await load('local-assessment-view.js');
  assert.equal(localSummaryLine({ score: 81.2, flagged: 2, words: [{}, {}, {}, {}] }), 'Local 81.2% · 2/4 words need work');
  const aggregate = aggregateLocal([
    { score: 80, scores: { accuracy: 90, fluency: 70 }, errors: [{ word: 'three' }] },
    { score: 60, scores: { accuracy: 50, fluency: 80 }, errors: [{ word: 'was' }] },
  ]);
  assert.equal(aggregate.score, 70);
  assert.deepEqual(aggregate.scores, { accuracy: 70, fluency: 75 });
  assert.equal(aggregate.flagged, 2);
  assert.deepEqual(aggregate.errors.map(item => item.word), ['three', 'was']);

  const free = aggregateLocal([
    { mode: 'free', score: 80, scores: { accuracy: 90 }, unclearWords: ['thank'] },
    { mode: 'free', score: 60, scores: { accuracy: 50 }, unclearWords: ['you', 'thank'] },
  ]);
  assert.equal(free.mode, 'free');
  assert.deepEqual(free.unclearWords, ['thank', 'you']);
  assert.equal(free.score, 70);
  assert.equal(localSummaryLine({ mode: 'free', score: 70, unclearWords: ['a', 'b'] }), 'Local 70% · 2 unclear words');
  assert.equal(localSummaryLine({ mode: 'free', reliable: false, score: 40 }), 'Local 40% · too short to score');

  const mixed = aggregateLocal([
    { mode: 'free', reliable: true, score: 80, scores: { accuracy: 90 }, unclearWords: ['a'] },
    { mode: 'free', reliable: false, score: 10, scores: { accuracy: 10 }, unclearWords: ['b'] },
  ]);
  assert.equal(mixed.score, 80, 'the short turn is left out of the average');
  assert.equal(mixed.unreliableTurns, 1);
  assert.equal(mixed.reliableTurns, 1);
  assert.deepEqual(mixed.unclearWords, ['a']);
});

test('the start limit is reading time, rounded up, plus thinking time; punctuation is not read', async () => {
  const { startLimitMs, secondsLeft } = await load('time-limits.js');
  const { readingLength } = await load('languages.js');
  const chinese = { nativeLanguage: 'zh-CN' };
  const settings = { nativeLanguage: 'zh-CN', readingSpeed: 5, startAllowanceSeconds: 3 };
  assert.equal(readingLength('这事挺难，但我做成了。', 'zh-CN'), 9);
  assert.equal(startLimitMs({ native: '这事挺难，但我做成了。' }, chinese, settings), 5000);
  assert.equal(startLimitMs({ native: '字'.repeat(10) }, chinese, settings), 5000);
  assert.equal(startLimitMs({ native: '字'.repeat(25) }, chinese, settings), 8000);
  assert.equal(startLimitMs({ native: '字'.repeat(25) }, chinese, { nativeLanguage: 'zh-CN', readingSpeed: 10, startAllowanceSeconds: 0 }), 3000);
  assert.deepEqual([secondsLeft(5000, 0), secondsLeft(5000, 4001), secondsLeft(5000, 4999), secondsLeft(5000, 6000)], [5, 1, 1, 0]);
});

test('a cue is read in words or in characters, by the language its passage was written in', async () => {
  const { startLimitMs } = await load('time-limits.js');
  const { readingLength } = await load('languages.js');
  const english = { nativeLanguage: 'en-US' };
  const cue = { native: "I can't believe I pulled it off, to be honest." };
  assert.deepEqual([readingLength(cue.native, 'en-US'), readingLength('  ', 'en-US'), readingLength('오늘 날씨가 좋아요.', 'ko-KR')], [10, 0, 8]);
  assert.equal(startLimitMs(cue, english, { nativeLanguage: 'en-US', readingSpeed: 3, startAllowanceSeconds: 3 }), 7000);
  assert.equal(startLimitMs(cue, english, { nativeLanguage: 'de-DE', readingSpeed: 5, startAllowanceSeconds: 0 }), 2000, 'another language counted in words uses the same setting');
  assert.equal(startLimitMs(cue, english, { nativeLanguage: 'zh-CN', readingSpeed: 9, startAllowanceSeconds: 0 }), 4000, 'a setting in characters does not apply to a cue counted in words: 3 words a second');
  assert.equal(startLimitMs({ native: '字'.repeat(25) }, { nativeLanguage: 'zh-CN' }, { nativeLanguage: 'en-US', readingSpeed: 3, startAllowanceSeconds: 0 }), 5000, 'and the other way round: 5 characters a second');
});

test('the speaking limit follows the reference audio, within 4 to 30 seconds', async () => {
  const { speakLimitMs } = await load('time-limits.js');
  const settings = { speakingTimeFactor: 2 };
  assert.equal(speakLimitMs({ audio: { seconds: 3 } }, settings), 6000);
  assert.equal(speakLimitMs({ audio: { seconds: 1.2 } }, settings), 4000);
  assert.equal(speakLimitMs({ audio: { seconds: 20 } }, settings), 30000);
  assert.equal(speakLimitMs({ audio: null }, settings), 15000);
});

test('an explanation is suggested once the misses reach the setting', async () => {
  const { findSentence, shouldSuggestExplanation } = await load('lookup.js');
  const state = { settings: { explainAfterFailures: 3 }, passages: [{ id: 'p', sentences: [{ id: 'a', misses: 2 }, { id: 'b', misses: 3 }] }] };
  assert.equal(findSentence(state, 'b').passage.id, 'p');
  assert.equal(findSentence(state, 'gone'), null);
  assert.deepEqual(['a', 'b', 'gone'].map(id => shouldSuggestExplanation(state, id)), [false, true, false]);
});

test('exercises pick only what can be practised: sentences with audio, memorized passages with a spoken question', async () => {
  const { listenableSentences, respondablePassages, isMemorized, sample } = await load('exercise-picks.js');
  const sentence = (id, audio, schedule) => ({ id, audio: audio ? { seconds: 2 } : null, schedule: schedule ? { state: 2 } : null });
  const state = { passages: [
    { id: 'memorized', sentences: [sentence('a', true, true), sentence('b', true, true)], questions: [{ id: 'q1', audio: null }, { id: 'q2', audio: { seconds: 1 } }] },
    { id: 'half', sentences: [sentence('c', true, true), sentence('d', false, false)], questions: [{ id: 'q3', audio: { seconds: 1 } }] },
    { id: 'silent-question', sentences: [sentence('e', true, true)], questions: [{ id: 'q4', audio: null }] },
    { id: 'no-questions', sentences: [sentence('f', true, true)], questions: [] },
  ] };
  assert.deepEqual(listenableSentences(state).map(item => `${item.passage.id}/${item.sentence.id}`), ['memorized/a', 'memorized/b', 'half/c', 'silent-question/e', 'no-questions/f']);
  assert.deepEqual(respondablePassages(state).map(passage => passage.id), ['memorized']);
  assert.equal(isMemorized({ sentences: [] }), false);

  const items = [1, 2, 3, 4, 5];
  const picked = sample(items, 3, () => 0);
  assert.deepEqual([picked.length, new Set(picked).size, items], [3, 3, [1, 2, 3, 4, 5]], 'three distinct items, the input untouched');
  assert.deepEqual(sample(items, 10, () => 0.999).sort(), items);
  assert.deepEqual(sample([], 3), []);
});

test('answering a question: at least a second to start, and time to say the whole passage', async () => {
  const { answerStartLimitMs, answerSpeakLimitMs } = await load('time-limits.js');
  assert.deepEqual([answerStartLimitMs({ startAllowanceSeconds: 3 }), answerStartLimitMs({ startAllowanceSeconds: 0 })], [3000, 1000]);
  const settings = { speakingTimeFactor: 2 };
  assert.equal(answerSpeakLimitMs({ sentences: [{ audio: { seconds: 3 } }, { audio: { seconds: 2.5 } }, { audio: null }] }, settings), 11000);
  assert.equal(answerSpeakLimitMs({ sentences: [{ audio: { seconds: 1 } }] }, settings), 4000);
  assert.equal(answerSpeakLimitMs({ sentences: [{ audio: { seconds: 200 } }] }, settings), 180000);
});
