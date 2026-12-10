'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openStore } = require('../src/backend/store.cjs');
const { openSecrets } = require('../src/backend/secrets.cjs');
const { openAudioFiles } = require('../src/backend/audio-files.cjs');
const { defaultSettings, applySettingsPatch } = require('../src/backend/settings.cjs');

function temporaryDirectory(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'speak-english-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('a new store starts empty with the agreed defaults', t => {
  const state = openStore(temporaryDirectory(t)).get();
  assert.deepEqual({ ...state, settings: undefined }, { version: 3, revision: 0, settings: undefined, passages: {}, sentences: {}, attempts: [], readChecks: [] });
  assert.deepEqual(state.settings, {
    nativeLanguage: 'ru-RU', targetLanguage: 'en-US', languagesConfirmed: false,
    modelOverride: null, ttsModel: '', ttsVoice: '', questionVoice: '', sttModel: '', feedbackModel: '',
    retention: 0.95, dailyReviewLimit: 50, readingSpeed: 3, startAllowanceSeconds: 3, speakingTimeFactor: 2, explainAfterFailures: 3, cefrLevel: 'B1',
    handsFree: false, vadSilenceMs: 2000, vadMinSpeechMs: 300, vadSensitivity: 'medium', vadMaxMs: 120000, vadPreRollMs: 300, autoFeedback: false, localAssessment: false, localAssessmentUrl: 'http://127.0.0.1:8765', readCheckSource: 'ai', autoLocalAssessment: false,
  });
});

test('changes are written to disk and survive reopening', t => {
  const directory = temporaryDirectory(t);
  const store = openStore(directory);
  assert.equal(store.change(state => { state.passages.p1 = { id: 'p1' }; return 'done'; }), 'done');
  assert.equal(store.get().revision, 1);
  const reopened = openStore(directory).get();
  assert.deepEqual(reopened.passages, { p1: { id: 'p1' } });
  assert.equal(reopened.revision, 1);
  assert.deepEqual(fs.readdirSync(directory), ['store.json']);
  assert.equal(fs.statSync(path.join(directory, 'store.json')).mode & 0o777, 0o600);
});

test('a failing change leaves memory and disk untouched', t => {
  const directory = temporaryDirectory(t);
  const store = openStore(directory);
  store.change(state => { state.passages.kept = {}; });
  assert.throws(() => store.change(state => { state.passages.lost = {}; throw new Error('stop'); }), /stop/);
  assert.deepEqual(Object.keys(store.get().passages), ['kept']);
  assert.deepEqual(Object.keys(openStore(directory).get().passages), ['kept']);
});

test('a setting added later gets its default when an older file is opened', t => {
  const directory = temporaryDirectory(t);
  fs.writeFileSync(path.join(directory, 'store.json'), JSON.stringify({ version: 3, revision: 4, settings: { dailyReviewLimit: 30 }, passages: {}, sentences: {}, attempts: [] }));
  assert.deepEqual(openStore(directory).get().settings, { ...defaultSettings(), dailyReviewLimit: 30 });
});

test('a damaged or unknown store file is refused and left as it is', t => {
  const shaped = overrides => JSON.stringify({ version: 3, revision: 0, settings: {}, passages: {}, sentences: {}, attempts: [], ...overrides });
  const contents = [
    'not json', '{"version":3}', '{"version":1}', '[]',
    shaped({ passages: [] }), shaped({ version: 1, passages: [] }), shaped({ version: 1, sentences: null }), shaped({ version: 1, settings: 'x' }),
    shaped({ version: 99 }), shaped({ version: 4 }), shaped({ version: 0 }), shaped({ version: '3' }),
  ];
  for (const content of contents) {
    const directory = temporaryDirectory(t);
    fs.writeFileSync(path.join(directory, 'store.json'), content);
    assert.throws(() => openStore(directory), /damaged or of an unsupported version/, content);
    assert.equal(fs.readFileSync(path.join(directory, 'store.json'), 'utf8'), content);
    assert.deepEqual(fs.readdirSync(directory), ['store.json'], content);
  }
});

// ---- upgrading a version 1 store ----

const VERSION_1 = {
  version: 1,
  revision: 7,
  settings: { language: 'en', dailyReviewLimit: 30, readingCharsPerSecond: 7 },
  passages: {
    p1: {
      id: 'p1', createdAt: 1000, register: 'formal', version: 'sentences', chinese: '这事挺难，但我做成了。我昨天想把整件事告诉他，但一直没机会。', sentenceIds: ['s1', 's2'],
      questions: [{ id: 'q1', en: 'How did it go?', zh: '怎么样了？', audio: { seconds: 1.28, modelId: 'eleven_v4', voiceId: 'eric-voice', createdAt: 2000 } }],
      firstReading: { seconds: 42.5, mime: 'audio/webm', recordedAt: 3000 }, latestReading: null,
    },
    p2: { id: 'p2', createdAt: 500, register: 'casual', version: 'brief', chinese: '我搞定了。', sentenceIds: [] },
  },
  sentences: {
    s1: { id: 's1', passageId: 'p1', zh: '这事挺难，但我做成了。', en: "I can't believe I pulled it off.", keyExpression: 'pulled it off', audio: null, schedule: null, explanation: null, explainCheckedAt: null },
    s2: {
      id: 's2', passageId: 'p1', zh: '我昨天想把整件事告诉他，但一直没机会。', en: 'I wanted to tell him about the whole thing yesterday, but I never got the chance to do it.', keyExpression: 'got the chance',
      audio: { seconds: 3.2, modelId: 'eleven_v4', voiceId: 'jessica-voice', createdAt: 2000 }, schedule: { state: 2, due: 5000, dueDay: '2026-11-15' },
      explanation: {
        difficulty: ['句子太长。'], simpler: { en: 'I wanted to tell him yesterday, but I had no chance.', why: '更短。' },
        split: [{ zh: '我昨天想把整件事告诉他。', en: 'I wanted to tell him about the whole thing yesterday.' }, { zh: '但我一直没机会。', en: 'But I never got the chance.' }], at: 4000,
      },
      explainCheckedAt: 4000,
    },
  },
  attempts: [{ id: 'a1', sentenceId: 's2', kind: 'recall', at: 3500, said: false, timedOut: false, responseMs: 900, speakMs: null, scores: null, problems: [] }],
};

const UPGRADED = {
  version: 3,
  revision: 7,
  readChecks: [],
  settings: { ...defaultSettings(), nativeLanguage: 'zh-CN', targetLanguage: 'en-US', dailyReviewLimit: 30, readingSpeed: 7 },
  passages: {
    p1: {
      id: 'p1', createdAt: 1000, register: 'formal', version: 'sentences', source: '这事挺难，但我做成了。我昨天想把整件事告诉他，但一直没机会。', sentenceIds: ['s1', 's2'],
      questions: [{ id: 'q1', target: 'How did it go?', native: '怎么样了？', audio: { seconds: 1.28, modelId: 'eleven_v4', voiceId: 'eric-voice', createdAt: 2000 } }],
      firstReading: { seconds: 42.5, mime: 'audio/webm', recordedAt: 3000 }, latestReading: null, nativeLanguage: 'zh-CN', targetLanguage: 'en-US',
    },
    p2: { id: 'p2', createdAt: 500, register: 'casual', version: 'brief', source: '我搞定了。', sentenceIds: [], nativeLanguage: 'zh-CN', targetLanguage: 'en-US' },
  },
  sentences: {
    s1: { id: 's1', passageId: 'p1', native: '这事挺难，但我做成了。', target: "I can't believe I pulled it off.", keyExpression: 'pulled it off', audio: null, schedule: null, explanation: null, explainCheckedAt: null },
    s2: {
      id: 's2', passageId: 'p1', native: '我昨天想把整件事告诉他，但一直没机会。', target: 'I wanted to tell him about the whole thing yesterday, but I never got the chance to do it.', keyExpression: 'got the chance',
      audio: { seconds: 3.2, modelId: 'eleven_v4', voiceId: 'jessica-voice', createdAt: 2000 }, schedule: { state: 2, due: 5000, dueDay: '2026-11-15' },
      explanation: {
        difficulty: ['句子太长。'], simpler: { target: 'I wanted to tell him yesterday, but I had no chance.', why: '更短。' },
        split: [{ native: '我昨天想把整件事告诉他。', target: 'I wanted to tell him about the whole thing yesterday.' }, { native: '但我一直没机会。', target: 'But I never got the chance.' }], at: 4000,
      },
      explainCheckedAt: 4000,
    },
  },
  attempts: VERSION_1.attempts,
};

/** A data directory holding `state` as its store.json; returns the directory, the file's text and the paths. */
function directoryWithStore(t, state, backupName = 'store.v1.json') {
  const directory = temporaryDirectory(t);
  const text = JSON.stringify(state);
  const file = path.join(directory, 'store.json');
  fs.writeFileSync(file, text);
  return { directory, text, file, backup: path.join(directory, backupName) };
}

/** Every key used anywhere inside `value`. */
function keysWithin(value) {
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, inner]) => (Array.isArray(value) ? keysWithin(inner) : [key, ...keysWithin(inner)]));
}

test('a version 1 store is upgraded on load: fields are named after their role and passages get the original pair', t => {
  const { directory } = directoryWithStore(t, VERSION_1);
  const state = openStore(directory).get();
  assert.deepEqual(state, UPGRADED);
  const stale = keysWithin(state).filter(key => ['zh', 'en', 'chinese', 'readingCharsPerSecond'].includes(key));
  assert.deepEqual(stale, []);
});

test('upgrading keeps the reading speed the learner had set, and leaves the languages unconfirmed', t => {
  const { settings } = openStore(directoryWithStore(t, VERSION_1).directory).get();
  assert.deepEqual([settings.readingSpeed, settings.nativeLanguage, settings.targetLanguage, settings.languagesConfirmed], [7, 'zh-CN', 'en-US', false]);
  const untouched = openStore(directoryWithStore(t, { ...VERSION_1, settings: {} }).directory).get().settings;
  assert.deepEqual(untouched, { ...defaultSettings(), nativeLanguage: 'zh-CN', targetLanguage: 'en-US' });
});

test('the version 1 file is copied to store.v1.json, and store.json is only rewritten by the next change', t => {
  const { directory, text, file, backup } = directoryWithStore(t, VERSION_1);
  const store = openStore(directory);
  assert.deepEqual(fs.readdirSync(directory).sort(), ['store.json', 'store.v1.json']);
  assert.equal(fs.readFileSync(backup, 'utf8'), text);
  assert.equal(fs.readFileSync(file, 'utf8'), text, 'opening alone does not rewrite the store');

  store.change(state => { state.settings.dailyReviewLimit = 40; });
  const written = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(written, { ...UPGRADED, revision: 8, settings: { ...UPGRADED.settings, dailyReviewLimit: 40 } });
  assert.equal(fs.readFileSync(backup, 'utf8'), text, 'the copy keeps the version 1 text');
  assert.deepEqual(openStore(directory).get(), written, 'the upgraded store opens as version 3');
});

test('store.v1.json is written once and never overwritten by a later open', t => {
  const { directory, text, file, backup } = directoryWithStore(t, VERSION_1);
  openStore(directory);
  openStore(directory);
  assert.equal(fs.readFileSync(backup, 'utf8'), text);

  const later = JSON.stringify({ ...VERSION_1, revision: 8, passages: {}, sentences: {}, attempts: [] });
  fs.writeFileSync(file, later);
  const reopened = openStore(directory).get();
  assert.deepEqual([reopened.version, reopened.revision], [3, 8]);
  assert.equal(fs.readFileSync(backup, 'utf8'), text, 'the first copy stays');
});

// ---- upgrading a version 2 store ----

const VERSION_2 = {
  version: 2, revision: 3,
  settings: {
    nativeLanguage: 'zh-CN', targetLanguage: 'en-US', languagesConfirmed: true,
    modelOverride: null, ttsModel: 'eleven_v4', ttsVoice: 'cgSgspJ2msm6clMCkdW9', questionVoice: 'cjVigY5qzO86Huf0OWal', azureRegion: 'swedencentral',
    retention: 0.9, dailyReviewLimit: 20, readingSpeed: 3, startAllowanceSeconds: 3, speakingTimeFactor: 2, explainAfterFailures: 3, cefrLevel: 'B1',
  },
  passages: {}, sentences: {},
  attempts: [{ id: 'a1', sentenceId: 's2', kind: 'shadow', at: 3500, said: null, timedOut: false, responseMs: null, speakMs: null, scores: { overall: 91 }, problems: [] }],
};

test('a version 2 store is upgraded: Azure and ElevenLabs settings are dropped, old attempt records stay', t => {
  const { directory, file, backup } = directoryWithStore(t, VERSION_2, 'store.v2.json');
  const store = openStore(directory);
  assert.deepEqual(fs.readdirSync(directory).sort(), ['store.json', 'store.v2.json']);
  const state = store.get();
  assert.equal(state.version, 3);
  assert.deepEqual(state.settings, {
    ...defaultSettings(),
    nativeLanguage: 'zh-CN', targetLanguage: 'en-US', languagesConfirmed: true,
    ttsModel: '', ttsVoice: '', questionVoice: '', sttModel: '',
    retention: 0.9, dailyReviewLimit: 20, readingSpeed: 3,
  });
  assert.deepEqual(state.attempts[0].scores, { overall: 91 }, 'the historical Azure score is kept as data');
  store.change(next => { next.settings.dailyReviewLimit = 25; });
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).version, 3);
  assert.ok(fs.readFileSync(backup, 'utf8').includes('eleven_v4'), 'the version 2 text is kept');
});

test('a store of a version this release does not know is refused, not upgraded', t => {
  for (const version of [99, 0, 4]) {
    const { directory, text, file } = directoryWithStore(t, { ...VERSION_1, version });
    assert.throws(() => openStore(directory), /damaged or of an unsupported version/, `version ${version}`);
    assert.equal(fs.readFileSync(file, 'utf8'), text);
    assert.deepEqual(fs.readdirSync(directory), ['store.json'], `version ${version}`);
  }
});

test('settings patches are validated field by field', () => {
  const current = defaultSettings();
  assert.deepEqual(applySettingsPatch(current, { dailyReviewLimit: 20, ttsModel: 'openai/gpt-4o-mini-tts' }), { ...current, dailyReviewLimit: 20, ttsModel: 'openai/gpt-4o-mini-tts' });
  assert.deepEqual(applySettingsPatch(current, { modelOverride: { provider: 'p', id: 'm', extra: 1 } }).modelOverride, { provider: 'p', id: 'm' });
  assert.deepEqual(current, defaultSettings(), 'the input is not mutated');
  const refused = [
    [{ retention: 1 }, /retention/], [{ retention: '0.9' }, /retention/], [{ dailyReviewLimit: 0 }, /limit/], [{ dailyReviewLimit: 2.5 }, /limit/],
    [{ ttsModel: 'eleven_v9' }, /speech model/], [{ ttsModel: 'a/b/c' }, /speech model/], [{ ttsVoice: 'bad\nvoice' }, /voice/],
    [{ questionVoice: 'bad\nvoice' }, /question voice/], [{ sttModel: 'nope' }, /transcription model/], [{ azureRegion: 'swedencentral' }, /Unsupported setting/],
    [{ speakingTimeFactor: 0.5 }, /speaking limit/],
    [{ readingSpeed: 0 }, /reading speed must be between 1 and 20/], [{ readingSpeed: 20.5 }, /reading speed/], [{ readingSpeed: '5' }, /reading speed/],
    [{ readingCharsPerSecond: 5 }, /Unsupported setting: readingCharsPerSecond/], [{ languagesConfirmed: 'yes' }, /format/],
    [{ startAllowanceSeconds: -1 }, /thinking time/], [{ explainAfterFailures: 0 }, /explanation/], [{ modelOverride: { provider: 'p' } }, /model is not valid/],
    [{ handsFree: 'yes' }, /format/], [{ vadSilenceMs: 400 }, /silence duration/], [{ vadSilenceMs: 5000.5 }, /silence duration/],
    [{ vadMinSpeechMs: 99 }, /minimum speech/], [{ vadSensitivity: 'max' }, /sensitivity/], [{ vadMaxMs: 9000 }, /maximum recording/],
    [{ vadMaxMs: 400000 }, /maximum recording/], [{ vadPreRollMs: -1 }, /pre-roll buffer/], [{ vadPreRollMs: 2001 }, /pre-roll buffer/],
    [{ autoFeedback: 'yes' }, /format/], [{ localAssessment: 'yes' }, /format/],
    [{ localAssessmentUrl: 'http://example.com:8765' }, /loopback/], [{ localAssessmentUrl: 'https://127.0.0.1:8765' }, /loopback/],
    [{ localAssessmentUrl: 'http://127.0.0.1' }, /loopback/], [{ readCheckSource: 'azure' }, /read-aloud check assessment/], [{ autoLocalAssessment: 'yes' }, /format/],
    [{ dayStart: 3 }, /Unsupported setting/], [null, /format/], [[], /format/],
  ];
  for (const [patch, expected] of refused) assert.throws(() => applySettingsPatch(current, patch), expected, JSON.stringify(patch));
});

// ---- the two practice languages ----

const languagesOf = settings => [settings.nativeLanguage, settings.targetLanguage];
const pair = (native, target) => ({ ...defaultSettings(), nativeLanguage: native, targetLanguage: target, readingSpeed: 3 });

test('changing the TTS model drops voices that belong to the old model', () => {
  const before = { ...defaultSettings(), ttsModel: 'openai/gpt-4o-mini-tts', ttsVoice: 'alloy', questionVoice: 'verse' };
  assert.deepEqual(
    [applySettingsPatch(before, { ttsModel: 'google/gemini-2.5-flash-tts' }).ttsVoice, applySettingsPatch(before, { ttsModel: 'google/gemini-2.5-flash-tts' }).questionVoice],
    ['', ''],
    'no voice of the old model is kept',
  );
  const chosen = applySettingsPatch(before, { ttsModel: 'google/gemini-2.5-flash-tts', ttsVoice: 'Zephyr', questionVoice: 'Puck' });
  assert.deepEqual([chosen.ttsVoice, chosen.questionVoice], ['Zephyr', 'Puck'], 'a voice sent with the new model is kept');
  assert.deepEqual([applySettingsPatch(before, { ttsModel: 'openai/gpt-4o-mini-tts' }).ttsVoice], ['alloy'], 'setting the same model changes nothing');
  assert.deepEqual([applySettingsPatch(before, { sttModel: 'openai/whisper-1' }).questionVoice], ['verse'], 'another setting does not drop voices');
});

test('either practice language can be set to any supported language', () => {
  const current = defaultSettings();
  assert.deepEqual(languagesOf(applySettingsPatch(current, { targetLanguage: 'ja-JP' })), ['ru-RU', 'ja-JP']);
  assert.deepEqual(languagesOf(applySettingsPatch(current, { nativeLanguage: 'de-DE' })), ['de-DE', 'en-US']);
  assert.deepEqual(languagesOf(applySettingsPatch(current, { nativeLanguage: 'en-GB', targetLanguage: 'zh-HK' })), ['en-GB', 'zh-HK']);
  assert.deepEqual(languagesOf(applySettingsPatch(current, { nativeLanguage: 'en-US', targetLanguage: 'zh-CN' })), ['en-US', 'zh-CN'], 'both set, crosswise');
});

test('a language this plugin does not support is refused', () => {
  const current = defaultSettings();
  for (const code of ['xx-XX', 'ja', 'en-us', 'Japanese', 'toString', '', null, 5]) {
    for (const key of ['nativeLanguage', 'targetLanguage']) assert.throws(() => applySettingsPatch(current, { [key]: code }), /language is not supported/, `${key}: ${code}`);
  }
});

test('picking the language the other side has swaps the two', () => {
  const cases = [
    [['zh-CN', 'en-US'], { nativeLanguage: 'en-US' }, ['en-US', 'zh-CN']],
    [['zh-CN', 'en-US'], { targetLanguage: 'zh-CN' }, ['en-US', 'zh-CN']],
    [['en-US', 'ja-JP'], { nativeLanguage: 'ja-JP' }, ['ja-JP', 'en-US']],
    [['en-US', 'ja-JP'], { targetLanguage: 'en-US' }, ['ja-JP', 'en-US']],
  ];
  for (const [[nativeLanguage, targetLanguage], patch, expected] of cases) {
    const next = applySettingsPatch(pair(nativeLanguage, targetLanguage), patch);
    assert.deepEqual(languagesOf(next), expected, `${nativeLanguage} → ${targetLanguage} with ${JSON.stringify(patch)}`);
    assert.equal(next.languagesConfirmed, true);
  }
});

test('setting both languages to one new language in the same patch is refused', () => {
  for (const code of ['ja-JP', 'de-DE']) {
    assert.throws(() => applySettingsPatch(defaultSettings(), { nativeLanguage: code, targetLanguage: code }), /must be different/, code);
  }
});

test('setting both languages to a language one side already has is refused too, not turned into a swap', () => {
  for (const code of ['zh-CN', 'en-US']) {
    assert.throws(() => applySettingsPatch(pair('zh-CN', 'en-US'), { nativeLanguage: code, targetLanguage: code }), /must be different/, code);
  }
});

test('a new native language resets the reading speed to that language\'s default', () => {
  const cases = [
    ['zh-CN → de-DE', {}, { nativeLanguage: 'de-DE' }, 3],
    ['zh-CN → en-GB', {}, { nativeLanguage: 'en-GB' }, 3],
    ['zh-CN → ja-JP, from a speed the learner chose', { readingSpeed: 7 }, { nativeLanguage: 'ja-JP' }, 5],
    ['zh-CN → ko-KR', { readingSpeed: 9 }, { nativeLanguage: 'ko-KR' }, 5],
    ['zh-CN → th-TH', { readingSpeed: 9 }, { nativeLanguage: 'th-TH' }, 5],
    ['de-DE → zh-TW', { nativeLanguage: 'de-DE', readingSpeed: 3 }, { nativeLanguage: 'zh-TW' }, 5],
    ['de-DE → zh-HK', { nativeLanguage: 'de-DE', readingSpeed: 3 }, { nativeLanguage: 'zh-HK' }, 5],
    ['a swap started from the native side', { readingSpeed: 7 }, { nativeLanguage: 'en-US' }, 3],
  ];
  for (const [name, before, patch, expected] of cases) {
    assert.equal(applySettingsPatch({ ...pair('zh-CN', 'en-US'), ...before }, patch).readingSpeed, expected, name);
  }
});

test('the reading speed is kept when the patch sets it, or when the native language stays', () => {
  const cases = [
    ['speed set along with a new native language', {}, { nativeLanguage: 'de-DE', readingSpeed: 9 }, 9],
    ['speed set along with a swap', {}, { targetLanguage: 'zh-CN', readingSpeed: 4.5 }, 4.5],
    ['only the target changes', { readingSpeed: 7 }, { targetLanguage: 'ja-JP' }, 7],
    ['the native language is set to what it is', { readingSpeed: 7 }, { nativeLanguage: 'zh-CN' }, 7],
    ['an unrelated setting changes', { readingSpeed: 7 }, { dailyReviewLimit: 20 }, 7],
  ];
  for (const [name, before, patch, expected] of cases) {
    assert.equal(applySettingsPatch({ ...pair('zh-CN', 'en-US'), ...before }, patch).readingSpeed, expected, name);
  }
});

test('changing either language confirms the pair; nothing else does, short of saying so', () => {
  const cases = [
    ['a new target', { targetLanguage: 'ja-JP' }, true],
    ['a new native language', { nativeLanguage: 'de-DE' }, true],
    ['a swap', { nativeLanguage: 'en-US' }, true],
    ['a change that claims to be unconfirmed', { targetLanguage: 'ja-JP', languagesConfirmed: false }, true],
    ['the learner confirming the defaults', { languagesConfirmed: true }, true],
    ['the same languages again', { nativeLanguage: 'zh-CN', targetLanguage: 'en-US' }, false],
    ['an unrelated setting', { dailyReviewLimit: 20 }, false],
  ];
  const current = pair('zh-CN', 'en-US');
  for (const [name, patch, expected] of cases) {
    assert.equal(applySettingsPatch(current, patch).languagesConfirmed, expected, name);
  }
  const confirmed = applySettingsPatch(current, { targetLanguage: 'ja-JP' });
  assert.equal(applySettingsPatch(confirmed, { dailyReviewLimit: 20 }).languagesConfirmed, true, 'once confirmed, it stays');
});

test('the OpenRouter key is stored owner-only and only its presence is reported', t => {
  const directory = temporaryDirectory(t);
  const secrets = openSecrets(directory);
  assert.deepEqual(secrets.status(), { openRouterKey: false });
  assert.equal(secrets.get('openRouterKey'), '');
  secrets.set('openRouterKey', '  sk-or-v1-abc123\n');
  assert.deepEqual(secrets.status(), { openRouterKey: true });
  assert.equal(openSecrets(directory).get('openRouterKey'), 'sk-or-v1-abc123');
  assert.equal(fs.statSync(path.join(directory, 'secrets.json')).mode & 0o777, 0o600);
  secrets.clear('openRouterKey');
  assert.deepEqual(secrets.status(), { openRouterKey: false });
  assert.ok(!JSON.stringify(secrets.status()).includes('sk-or-v1-abc123'));
});

test('secrets refuse unknown names and unusable values', t => {
  const secrets = openSecrets(temporaryDirectory(t));
  assert.throws(() => secrets.set('__proto__', 'x'), /Unknown/);
  assert.throws(() => secrets.get('other'), /Unknown/);
  for (const value of ['', '   ', 'two words', 'line\nbreak', 'x'.repeat(301), 42]) assert.throws(() => secrets.set('openRouterKey', value), /key/, String(value).slice(0, 12));
});

test('audio files are stored by sentence id, in the stored mime, and ids cannot escape the folder', t => {
  const directory = temporaryDirectory(t);
  const audio = openAudioFiles(directory);
  const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
  audio.write(id, new Uint8Array([1, 2, 3]));
  assert.deepEqual(audio.read(id), new Uint8Array([1, 2, 3]));
  assert.deepEqual(fs.readdirSync(path.join(directory, 'audio')), [`${id}.mp3`]);
  audio.write(id, new Uint8Array([4, 5]), 'audio/wav');
  assert.deepEqual(audio.read(id, 'audio/wav'), new Uint8Array([4, 5]));
  assert.deepEqual(fs.readdirSync(path.join(directory, 'audio')).sort(), [`${id}.mp3`, `${id}.wav`]);
  audio.remove(id);
  audio.remove(id);
  assert.deepEqual(fs.readdirSync(path.join(directory, 'audio')), []);
  assert.throws(() => audio.write(id, new Uint8Array(1), 'audio/pcm'), /audio format/);
  for (const bad of ['../secrets', 'a/b', '', undefined, `${id}/..`]) assert.throws(() => audio.write(bad, new Uint8Array(1)), /sentence id is not valid/);
});
