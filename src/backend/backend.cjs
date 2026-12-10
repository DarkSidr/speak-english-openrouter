'use strict';

const { randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { openStore } = require('./store.cjs');
const { openSecrets } = require('./secrets.cjs');
const { openAudioFiles } = require('./audio-files.cjs');
const { applySettingsPatch } = require('./settings.cjs');
const { translatePassage, resolveModel } = require('./translate.cjs');
const { requestHint } = require('./pronunciation-hint.cjs');
const { checkConfirmedPassage, addPassage, removePassage, attachAudio, addReading, clientView } = require('./passages.cjs');
const { requireSentence, requirePassage } = require('./records.cjs');
const { recordComparison, judgeRecall } = require('./attempts.cjs');
const { judgeReview } = require('./review.cjs');
const { requestExplanation, storeExplanation, recordSpeedGap, adoptExplanation } = require('./explain.cjs');
const { synthesizeSpeech } = require('./speech/tts.cjs');
const { transcribeAudio } = require('./speech/stt.cjs');
const { checkKey } = require('./speech/connection.cjs');
const { compareTranscript } = require('./speech/compare.cjs');
const { loadAudioCatalog, findTtsModel, findSttModel, formatForModel, suggestedSetup } = require('./speech/catalog.cjs');
const { userFacingError } = require('./speech-messages.cjs');
const { SpeechError } = require('./speech/errors.cjs');
const { recordingLevel, recordedWavProblem } = require('./speech/wav.cjs');
const { requestPronunciationFeedback, requestReadingFeedback } = require('./speech/feedback.cjs');
const { checkReadText, addReadCheck, clearReadChecks } = require('./read-checks.cjs');
const { conversationSystemPrompt, conversationUserPrompt, parseConversationReply } = require('./conversation.cjs');
const { replyText } = require('./model-reply.cjs');
const { suggestQuestions, requireQuestion, addQuestions, removeQuestion, attachQuestionAudio } = require('./questions.cjs');
const { recordListen, recordResponse } = require('./exercises.cjs');
const { LANGUAGES, DEFAULT_TARGET, isLanguage } = require('./languages.cjs');
const { startDiagnosis, recordDiagnosis, recordLesson, recordConsolidation } = require('./study.cjs');
const { registerLesson } = require('./lesson.cjs');
const { t } = require('./messages.cjs');

// 30 seconds of 16 kHz mono 16-bit WAV is about 1.28 million base64 characters.
const WAV_BASE64_MAX_CHARS = 1_400_000;
// A whole fragment takes a few minutes to read; two minutes of the same WAV is about 5.1 million base64 characters.
const READ_WAV_BASE64_MAX_CHARS = 5_200_000;
const READ_CHECK_MAX_SECONDS = 120;
// OpenPronounce 1.1 ships Wav2Vec2 checkpoints for these languages.
const LOCAL_ASSESSMENT_LANGUAGES = new Set(['en', 'fr', 'es', 'de', 'it', 'pt', 'nl']);
const LOCAL_SERVICE_UNIT = 'openpronounce.service';
const execFileAsync = promisify(execFile);
// A whole-passage reading is kept as the browser recorded it (compressed), a few megabytes at most.
const READING_BASE64_MAX_CHARS = 8_000_000;
const READING_MAX_SECONDS = 600;
const READING_MIME = /^audio\/(webm|ogg|mp4|wav)(;[\x20-\x7e]{0,60})?$/;
const VOICE_TEST_SENTENCE = 'This is a test of the speech voice.';
const MIC_TEST_SENTENCE = "I'll tell him about it.";
const DESCRIPTION_MAX_CHARS = 220;

function decodeWav(wavBase64) {
  if (typeof wavBase64 !== 'string' || wavBase64 === '' || wavBase64.length > WAV_BASE64_MAX_CHARS) throw new Error(t('The recording is empty or too long.'));
  return new Uint8Array(Buffer.from(wavBase64, 'base64'));
}

function decodeReadWav(wavBase64) {
  if (typeof wavBase64 !== 'string' || wavBase64 === '' || wavBase64.length > READ_WAV_BASE64_MAX_CHARS) throw new Error(t('The recording is empty or too long.'));
  return new Uint8Array(Buffer.from(wavBase64, 'base64'));
}

const shortDescription = text => String(text ?? '').split('\n')[0].slice(0, DESCRIPTION_MAX_CHARS);

/** The speech catalog as the frontend needs it, without the voice lists (those are fetched per model). */
function catalogView(catalog) {
  const tts = catalog.tts.map(model => ({
    id: model.id,
    name: model.name,
    description: shortDescription(model.description),
    voicesCount: model.voices?.length ?? 0,
    voiceUnknown: model.voiceUnknown,
    formats: model.formats,
    playableFormats: model.playableFormats,
    speed: model.speed,
    instructions: model.instructions,
  }));
  const stt = catalog.stt.map(model => ({
    id: model.id,
    name: model.name,
    description: shortDescription(model.description),
    responseFormats: model.responseFormats,
    timestamps: model.timestamps,
    diarize: model.diarize,
  }));
  const feedback = (catalog.feedback ?? []).map(model => ({
    id: model.id,
    name: model.name,
    description: shortDescription(model.description),
    contextLength: model.contextLength ?? null,
  }));
  return {
    tts,
    stt,
    feedback,
    fetchedAt: catalog.fetchedAt,
    cached: Boolean(catalog.cached),
    stale: Boolean(catalog.stale),
    warning: catalog.warning ?? null,
    suggested: suggestedSetup(catalog),
  };
}

/**
 * Wires the plugin's operations onto the host context. `services.fetchImpl`
 * replaces the network in tests.
 */
function createBackend(ctx, services = {}) {
  const store = openStore(ctx.dataDirectory);
  const secrets = openSecrets(ctx.dataDirectory);
  const audioFiles = openAudioFiles(ctx.dataDirectory);
  const { fetchImpl } = services;
  const lessonAvailable = registerLesson(ctx, store);
  const view = () => ({ lessonAvailable, ...clientView(store.get(), secrets.status(), Date.now()) });
  // The public speech catalog (model capabilities and voices), kept for this backend run.
  let catalog = null;
  let catalogHits = 0;

  const settings = () => store.get().settings;
  const apiKey = () => secrets.get('openRouterKey');
  function requireApiKey() {
    const key = apiKey();
    if (key === '') throw new Error(t('The OpenRouter API key is missing. Enter it in the plugin\'s settings.'));
    return key;
  }

  function requireTtsSetup() {
    const current = settings();
    if (current.ttsModel === '') throw new Error(t('No speech model is selected. Choose one in the plugin\'s settings.'));
    return { modelId: current.ttsModel, voice: current.ttsVoice };
  }

  function requireSttModel() {
    const current = settings();
    if (current.sttModel === '') throw new Error(t('No transcription model is selected. Choose one in the plugin\'s settings.'));
    return current.sttModel;
  }

  /** The catalog, loaded once per backend run (from the on-disk cache when it is fresh). */
  async function ensureCatalog({ force = false } = {}) {
    if (catalog && !force) return catalog;
    catalog = await loadAudioCatalog({ dataDirectory: ctx.dataDirectory, fetchImpl, signal: ctx.signal, force });
    return catalog;
  }

  /** The audio format to ask the model for. A model typed by hand without a catalog entry is tried with MP3. */
  async function responseFormatFor(modelId) {
    let known = null;
    try { known = findTtsModel(await ensureCatalog(), modelId); } catch { known = null; }
    const format = formatForModel(known);
    if (format === null) throw new Error(t('This speech model returns only PCM audio, which cannot be stored or played. Choose a model that supports MP3 or WAV in settings.'));
    return format;
  }

  async function speakText({ text, modelId, voice }) {
    const key = requireApiKey();
    const responseFormat = await responseFormatFor(modelId);
    return synthesizeSpeech({ text, modelId, voice, responseFormat, key, fetchImpl, signal: ctx.signal });
  }

  /**
   * Whether the chosen transcription model publishes word timestamps and the
   * verbose response; only then is it asked for per-word confidence. A catalog
   * that cannot be read means the plain response: scoring must not fail for it.
   */
  async function sttReportsWordConfidence(modelId) {
    try {
      const model = findSttModel(await ensureCatalog(), modelId);
      return Boolean(model?.timestamps && model?.responseFormats?.includes('verbose_json'));
    } catch {
      return false;
    }
  }

  /** Transcribes a recording and compares it with the reference sentence. */
  async function listenAndCompare(targetLanguage, { wavBase64, referenceText }) {
    const modelId = requireSttModel();
    const key = requireApiKey();
    const wav = decodeWav(wavBase64);
    const level = recordingLevel(wav);
    const recording = level
      ? { seconds: Math.round(level.seconds * 10) / 10, peakPercent: Math.round(level.peak * 1000) / 10 }
      : null;
    // A billed transcription of a muted or silent take only returns "no speech"; say that first.
    if (recording && recording.peakPercent < 0.5) {
      throw new SpeechError('openrouter', 'silent-recording', `peak ${recording.peakPercent}% over ${recording.seconds} s`, null, { peak: recording.peakPercent });
    }
    const transcription = await transcribeAudio({
      wav,
      modelId,
      language: LANGUAGES[targetLanguage].tts,
      key,
      fetchImpl,
      signal: ctx.signal,
      detailed: await sttReportsWordConfidence(modelId),
    });
    const comparison = compareTranscript(referenceText, transcription.text, { spaced: LANGUAGES[targetLanguage].spaced, words: transcription.words });
    return { comparison: { ...comparison, sttModel: modelId, usage: transcription.usage ?? null }, recording };
  }

  async function synthesizeSentence({ sentenceId, force }) {
    const current = settings();
    requireApiKey();
    const { modelId, voice } = requireTtsSetup();
    const sentence = requireSentence(store.get(), sentenceId);
    if (sentence.audio && !force) return view();
    const audio = await speakText({ text: sentence.target, modelId, voice });
    audioFiles.write(sentenceId, audio.bytes, audio.mime);
    store.change(state => attachAudio(state, sentenceId, { seconds: audio.seconds, mime: audio.mime, modelId, voiceId: voice, now: Date.now() }));
    return view();
  }

  function sentenceAudio({ sentenceId }) {
    const sentence = requireSentence(store.get(), sentenceId);
    if (!sentence.audio) throw new Error(t('This sentence has no audio yet.'));
    const mime = sentence.audio.mime ?? 'audio/mpeg';
    return { base64: Buffer.from(audioFiles.read(sentenceId, mime)).toString('base64'), mime, seconds: sentence.audio.seconds };
  }

  function deletePassage({ passageId }) {
    const idsWithAudio = store.change(state => removePassage(state, passageId));
    for (const id of idsWithAudio) audioFiles.remove(id);
    audioFiles.removeReadings(passageId);
    return view();
  }

  /** Synthesizes a question in the asker's voice. Its audio is stored like a sentence's, under the question's id. */
  async function synthesizeQuestion({ passageId, questionId, force }) {
    const current = settings();
    requireApiKey();
    const { modelId } = requireTtsSetup();
    const question = requireQuestion(store.get(), passageId, questionId);
    if (question.audio && !force) return view();
    const voice = current.questionVoice || current.ttsVoice;
    const audio = await speakText({ text: question.target, modelId, voice });
    audioFiles.write(questionId, audio.bytes, audio.mime);
    store.change(state => attachQuestionAudio(state, passageId, questionId, { seconds: audio.seconds, mime: audio.mime, modelId, voiceId: voice, now: Date.now() }));
    return view();
  }

  function questionAudio({ passageId, questionId }) {
    const question = requireQuestion(store.get(), passageId, questionId);
    if (!question.audio) throw new Error(t('This question has no audio yet.'));
    const mime = question.audio.mime ?? 'audio/mpeg';
    return { base64: Buffer.from(audioFiles.read(questionId, mime)).toString('base64'), mime, seconds: question.audio.seconds };
  }

  function deleteQuestion({ passageId, questionId }) {
    store.change(state => removeQuestion(state, passageId, questionId));
    audioFiles.remove(questionId);
    return view();
  }

  /** Transcribes a recording of one sentence and keeps the comparison in the practice log. */
  async function scoreAttempt({ attemptId, sentenceId, kind, wavBase64 }) {
    const state = store.get();
    const sentence = requireSentence(state, sentenceId);
    const { targetLanguage } = requirePassage(state, sentence.passageId);
    const { comparison, recording } = await listenAndCompare(targetLanguage, { wavBase64, referenceText: sentence.target });
    store.change(next => recordComparison(next, { attemptId, sentenceId, kind, comparison, now: Date.now() }));
    return { comparison, recording, state: view() };
  }

  /** Transcribes a repetition from the listening diagnostic. Nothing is logged: the diagnostic keeps its own result. */
  async function scoreRetell({ sentenceId, wavBase64 }) {
    const state = store.get();
    const sentence = requireSentence(state, sentenceId);
    const { targetLanguage } = requirePassage(state, sentence.passageId);
    const { comparison, recording } = await listenAndCompare(targetLanguage, { wavBase64, referenceText: sentence.target });
    return { comparison, recording };
  }

  /** The URL of the local OpenPronounce service; refuses when the feature is off. */
  function localServiceUrl({ enabled = true } = {}) {
    const current = settings();
    if (enabled && !current.localAssessment) throw new Error(t('Local pronunciation assessment is turned off. Turn it on in the plugin settings.'));
    const url = typeof current.localAssessmentUrl === 'string' ? current.localAssessmentUrl.trim().replace(/\/+$/, '') : '';
    if (url === '') throw new Error(t('The local assessment URL is empty. Set it in the plugin settings.'));
    return url;
  }

  /** One request to the local service, with a timeout and a message that says what to check. */
  async function localRequest(url, init, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const signal = ctx.signal ? AbortSignal.any([ctx.signal, controller.signal]) : controller.signal;
    try {
      const impl = fetchImpl ?? fetch;
      return await impl(url, { ...init, signal });
    } catch (error) {
      if (controller.signal.aborted) throw new Error(t('The local pronunciation service did not answer in time.'));
      throw new Error(t('Could not reach the local pronunciation service at {url}. Is it running?', { url }));
    } finally {
      clearTimeout(timer);
    }
  }

  /** Whether the user service that runs OpenPronounce is active. */
  async function localServiceStatus() {
    try {
      const { stdout } = await execFileAsync('systemctl', ['--user', 'is-active', LOCAL_SERVICE_UNIT], { timeout: 5_000 });
      return { active: stdout.trim() === 'active' };
    } catch {
      return { active: false };
    }
  }

  /** Starts, stops or restarts the user service. `action` is fixed to these three values. */
  async function localServiceControl({ action }) {
    if (!['start', 'stop', 'restart'].includes(action)) throw new Error(t('Unknown local pronunciation service action.'));
    try {
      await execFileAsync('systemctl', ['--user', action, LOCAL_SERVICE_UNIT], { timeout: 20_000 });
    } catch (error) {
      throw new Error(t('Could not {action} the local pronunciation service: {message}', { action, message: error.message }));
    }
    return localServiceStatus();
  }

  /** The settings page's connection test: asks the local service for its version and languages. */
  async function testLocalAssessment() {
    const url = localServiceUrl({ enabled: false });
    const response = await localRequest(`${url}/health`, { method: 'GET', headers: { Accept: 'application/json' } }, 5_000);
    const body = await response.json().catch(() => null);
    if (!response.ok || !body || body.ok !== true) {
      const message = body?.error?.message ?? `HTTP ${response.status}`;
      throw new Error(t('The local pronunciation service did not answer as expected: {message}', { message }));
    }
    return { health: body };
  }

  /**
   * Scores one recording with OpenPronounce on this computer. The audio never
   * leaves the machine; the result is shown, not stored.
   */
  async function localAssessmentResult({ text, language, wavBase64 }) {
    const url = localServiceUrl();
    const current = settings();
    // An empty text means free speech: OpenPronounce scores it without a reference.
    const reference = typeof text === 'string' && text.trim() !== '' ? checkReadText(text) : '';
    const locale = isLanguage(language) ? language : current.targetLanguage;
    const code = LANGUAGES[locale].tts;
    if (!LOCAL_ASSESSMENT_LANGUAGES.has(code)) {
      throw new Error(t('OpenPronounce supports English, French, Spanish, German, Italian, Portuguese and Dutch.'));
    }
    const wav = decodeReadWav(wavBase64);
    const problem = recordedWavProblem(wav, { maxSeconds: READ_CHECK_MAX_SECONDS });
    if (problem) throw new Error(t('This recording cannot be analysed: {reason}', { reason: problem }));
    const level = recordingLevel(wav);
    const recording = level
      ? { seconds: Math.round(level.seconds * 10) / 10, peakPercent: Math.round(level.peak * 1000) / 10 }
      : null;
    if (recording && recording.peakPercent < 0.5) {
      throw new SpeechError('openrouter', 'silent-recording', `peak ${recording.peakPercent}% over ${recording.seconds} s`, null, { peak: recording.peakPercent });
    }
    const response = await localRequest(`${url}/assess`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ audio_base64: Buffer.from(wav).toString('base64'), text: reference, language: code }),
    }, 180_000);
    const body = await response.json().catch(() => null);
    if (!response.ok || !body || typeof body !== 'object') {
      const message = body?.error?.message ?? `HTTP ${response.status}`;
      throw new Error(t('The local pronunciation service refused the request: {message}', { message }));
    }
    return { assessment: body, recording, reference, locale };
  }

  /** The on-demand local check in Shadowing and the extra button in Read-aloud check; nothing is stored. */
  async function localPronunciationAssessment(input) {
    const { assessment, recording } = await localAssessmentResult(input);
    return { assessment, recording };
  }

  /** Free-speech scoring for an answer without a reference text; nothing is stored. */
  async function localFreeAssessment(input) {
    const { assessment, recording } = await localAssessmentResult(input);
    return { assessment, recording };
  }

  /** A read-aloud check scored only by OpenPronounce; the result is kept in the history. */
  async function localReadCheck(input) {
    const { assessment, recording, reference, locale } = await localAssessmentResult(input);
    const record = {
      id: randomUUID(),
      createdAt: Date.now(),
      language: locale,
      text: reference,
      source: 'local',
      local: assessment,
      recording,
    };
    store.change(state => { addReadCheck(state, record); });
    return { record, state: view() };
  }

  /** The settings page's microphone test: transcribes a short English recording and compares it. Nothing is stored. */
  async function testTranscription({ wavBase64, referenceText }) {
    const { comparison, recording } = await listenAndCompare(DEFAULT_TARGET, { wavBase64, referenceText: referenceText ?? MIC_TEST_SENTENCE });
    return { comparison, recording };
  }

  /** The settings page's explicit paid voice test: a short phrase with the current voice. Not stored. */
  async function testVoice() {
    const { modelId, voice } = requireTtsSetup();
    const audio = await speakText({ text: VOICE_TEST_SENTENCE, modelId, voice });
    return { base64: Buffer.from(audio.bytes).toString('base64'), mime: audio.mime, seconds: audio.seconds, modelId, voice };
  }

  /** One turn of the free conversation: transcribe, ask the text model for a spoken reply, synthesize it. */
  async function conversationReply({ turns, wavBase64 }) {
    const current = settings();
    const key = requireApiKey();
    const sttModel = requireSttModel();
    const tts = requireTtsSetup();
    const { nativeLanguage, targetLanguage } = current;
    const wav = decodeWav(wavBase64);
    const level = recordingLevel(wav);
    if (level && level.peak * 100 < 0.5) {
      throw new SpeechError('openrouter', 'silent-recording', `peak ${(level.peak * 100).toFixed(1)}% over ${level.seconds.toFixed(1)} s`, null, { peak: Math.round(level.peak * 1000) / 10 });
    }
    const transcription = await transcribeAudio({
      wav,
      modelId: sttModel,
      language: LANGUAGES[targetLanguage].tts,
      key,
      fetchImpl,
      signal: ctx.signal,
    });
    const transcript = transcription.text.trim();
    if (transcript === '') throw new SpeechError('openrouter', 'no-speech', 'OpenRouter heard no speech in the recording');
    const model = await resolveModel(ctx.inference, current);
    const message = await ctx.inference.complete({
      model,
      purpose: 'user',
      context: {
        systemPrompt: conversationSystemPrompt({ nativeLanguage, targetLanguage, level: current.cefrLevel }),
        messages: [{ role: 'user', content: conversationUserPrompt({ turns, transcript }), timestamp: Date.now() }],
      },
      options: { maxTokens: 900 },
      signal: ctx.signal,
    });
    const parsed = parseConversationReply(replyText(message, t('Free conversation')));
    const audio = await speakText({ text: parsed.reply, modelId: tts.modelId, voice: tts.voice });
    return {
      transcript,
      reply: parsed.reply,
      corrections: parsed.corrections,
      tip: parsed.tip,
      audio: { base64: Buffer.from(audio.bytes).toString('base64'), mime: audio.mime, seconds: audio.seconds },
      sttModel,
      ttsModel: tts.modelId,
    };
  }

  /** Sends one recording to the chosen audio-input model for experimental pronunciation feedback. */
  async function pronunciationFeedback({ sentenceId, wavBase64 }) {
    const state = store.get();
    const sentence = requireSentence(state, sentenceId);
    const { targetLanguage } = requirePassage(state, sentence.passageId);
    const modelId = settings().feedbackModel;
    if (modelId === '') throw new Error(t('No pronunciation-analysis model is selected. Choose one in the plugin settings.'));
    const key = requireApiKey();
    const wav = decodeWav(wavBase64);
    const level = recordingLevel(wav);
    const recording = level
      ? { seconds: Math.round(level.seconds * 10) / 10, peakPercent: Math.round(level.peak * 1000) / 10 }
      : null;
    if (recording && recording.peakPercent < 0.5) {
      throw new SpeechError('openrouter', 'silent-recording', `peak ${recording.peakPercent}% over ${recording.seconds} s`, null, { peak: recording.peakPercent });
    }
    // The take was just scored, so the latest comparison for this sentence holds the
    // transcript and the words the recognizer was unsure about.
    const attempt = [...state.attempts].reverse().find(item => item.sentenceId === sentenceId && item.comparison);
    const comparison = attempt?.comparison ?? null;
    const feedback = await requestPronunciationFeedback({
      wav,
      referenceText: sentence.target,
      languageFull: LANGUAGES[targetLanguage].full,
      transcript: comparison?.recognizedText ?? '',
      unsureWords: (comparison?.words ?? []).filter(word => word.unsure).map(word => word.text),
      modelId,
      key,
      fetchImpl,
      signal: ctx.signal,
    });
    return { feedback, recording };
  }

  /**
   * A spoken example of the text a learner is about to read: the current TTS
   * model and voice read the whole fragment once. Nothing is stored; the
   * learner asks for it again when they want it.
   */
  async function readCheckExample({ text }) {
    requireApiKey();
    const { modelId, voice } = requireTtsSetup();
    const reference = checkReadText(text);
    const audio = await speakText({ text: reference, modelId, voice });
    return {
      base64: Buffer.from(audio.bytes).toString('base64'),
      mime: audio.mime,
      seconds: audio.seconds,
      modelId,
      voice,
    };
  }

  /**
   * One read-aloud check of a whole fragment: transcribe it, compare it with the
   * text word by word, ask the audio model what to improve, and keep the result
   * in the history.
   */
  async function scoreReadCheck({ text, language, wavBase64 }) {
    const current = settings();
    const key = requireApiKey();
    const sttModel = requireSttModel();
    const feedbackModel = current.feedbackModel;
    if (feedbackModel === '') throw new Error(t('No pronunciation-analysis model is selected. Choose one in the plugin settings.'));
    const reference = checkReadText(text);
    const code = isLanguage(language) ? language : current.targetLanguage;
    const { full, tts, spaced } = LANGUAGES[code];
    const wav = decodeReadWav(wavBase64);
    const level = recordingLevel(wav);
    const recording = level
      ? { seconds: Math.round(level.seconds * 10) / 10, peakPercent: Math.round(level.peak * 1000) / 10 }
      : null;
    if (recording && recording.peakPercent < 0.5) {
      throw new SpeechError('openrouter', 'silent-recording', `peak ${recording.peakPercent}% over ${recording.seconds} s`, null, { peak: recording.peakPercent });
    }
    if (recording && recording.seconds > READ_CHECK_MAX_SECONDS) throw new Error(t('The recording is too long. Read the text in two parts.'));
    const transcription = await transcribeAudio({
      wav,
      modelId: sttModel,
      language: tts,
      key,
      fetchImpl,
      signal: ctx.signal,
      detailed: await sttReportsWordConfidence(sttModel),
      maxSeconds: READ_CHECK_MAX_SECONDS,
    });
    const transcript = transcription.text.trim();
    if (transcript === '') throw new SpeechError('openrouter', 'no-speech', 'OpenRouter heard no speech in the recording');
    const comparison = compareTranscript(reference, transcript, { spaced, words: transcription.words });
    const unsureWords = (comparison.words ?? []).filter(word => word.unsure).map(word => word.text);
    const feedback = await requestReadingFeedback({
      wav,
      referenceText: reference,
      transcript,
      unsureWords,
      languageFull: full,
      modelId: feedbackModel,
      key,
      fetchImpl,
      signal: ctx.signal,
    });
    // `text` already holds the reference, so the comparison does not repeat it.
    const comparisonView = { ...comparison };
    delete comparisonView.referenceText;
    const record = {
      id: randomUUID(),
      createdAt: Date.now(),
      language: code,
      text: reference,
      sttModel,
      feedbackModel,
      recording,
      comparison: { ...comparisonView, sttModel, usage: transcription.usage ?? null },
      feedback,
    };
    store.change(state => { addReadCheck(state, record); });
    return { record, state: view() };
  }

  /** Forgets every stored read-aloud check. */
  function clearReadCheckHistory() {
    store.change(state => clearReadChecks(state));
    return view();
  }

  /** Generates the IPA and stress hint for one sentence with the text model and keeps it with the sentence. */
  async function pronunciationHint({ sentenceId, force }) {
    const state = store.get();
    const sentence = requireSentence(state, sentenceId);
    if (sentence.pronunciationHint && !force) return { hint: sentence.pronunciationHint };
    const { targetLanguage } = requirePassage(state, sentence.passageId);
    const hint = await requestHint({ inference: ctx.inference, settings: settings(), sentence, targetLanguage, signal: ctx.signal });
    store.change(next => { next.sentences[sentenceId].pronunciationHint = hint; });
    return { hint };
  }

  /** Remembers the lesson the frontend has just started for a passage, so that the lesson's agents get the passage. */
  function startLesson({ passageId, chatId }) {
    if (!lessonAvailable) throw new Error(t('This version of LearnHarness cannot hand a passage to the teacher. Please update the app.'));
    store.change(state => recordLesson(state, { passageId, chatId, now: Date.now() }));
    return view();
  }

  /** Asks the model to explain a sentence the learner cannot say, and keeps the answer with the sentence. */
  async function explainSentence({ sentenceId }) {
    const explanation = await requestExplanation({ inference: ctx.inference, state: store.get(), sentenceId, signal: ctx.signal });
    store.change(state => storeExplanation(state, sentenceId, explanation, Date.now()));
    return { explanation, state: view() };
  }

  /** Swaps a sentence for the wording its explanation proposed. The new sentences still need audio. */
  function adoptSentence({ sentenceId, choice }) {
    const { removedSentenceId, sentenceIds } = store.change(state => adoptExplanation(state, sentenceId, choice, { newId: randomUUID }));
    audioFiles.remove(removedSentenceId);
    return { sentenceIds, state: view() };
  }

  function saveReading({ passageId, base64, mime, seconds }) {
    requirePassage(store.get(), passageId);
    if (typeof base64 !== 'string' || base64 === '' || base64.length > READING_BASE64_MAX_CHARS) throw new Error(t('The recording is empty or too long.'));
    if (typeof mime !== 'string' || !READING_MIME.test(mime)) throw new Error(t('This recording format is not supported.'));
    if (!Number.isFinite(seconds) || seconds <= 0 || seconds > READING_MAX_SECONDS) throw new Error(t('The length of the recording is not valid.'));
    const bytes = new Uint8Array(Buffer.from(base64, 'base64'));
    // Write the file under the slot the store will pick, then record it: a crash in between leaves no dangling record.
    const slot = store.get().passages[passageId].firstReading ? 'latest' : 'first';
    audioFiles.writeReading(passageId, slot, bytes);
    store.change(state => addReading(state, passageId, { seconds, mime, now: Date.now() }));
    return view();
  }

  function readingAudio({ passageId, slot }) {
    const reading = requirePassage(store.get(), passageId)[slot === 'first' ? 'firstReading' : slot === 'latest' ? 'latestReading' : ''];
    if (!reading) throw new Error(t('This recording does not exist yet.'));
    return { base64: Buffer.from(audioFiles.readReading(passageId, slot)).toString('base64'), mime: reading.mime, seconds: reading.seconds };
  }

  const operations = {
    'get-state': view,
    // The text-model catalog for translation, explanations and questions.
    'get-catalog': () => ctx.inference.catalog(),
    'get-speech-catalog': async ({ force } = {}) => {
      const loaded = await ensureCatalog({ force: Boolean(force) });
      catalogHits += 1;
      // After the first call the answer comes from this backend's memory, even when it needed the network before.
      return catalogView({ ...loaded, cached: loaded.cached || (!force && catalogHits > 1) });
    },
    'get-tts-voices': async ({ modelId }) => {
      const model = findTtsModel(await ensureCatalog(), modelId);
      if (!model) throw new Error(t('This speech model is not in the catalog. Refresh the catalog or choose another one.'));
      return { voices: model.voices ?? [], voiceUnknown: model.voiceUnknown };
    },
    'test-connection': async () => ({ key: await checkKey({ key: requireApiKey(), fetchImpl, signal: ctx.signal }) }),
    'test-voice': testVoice,
    'test-transcription': testTranscription,
    'test-local-assessment': testLocalAssessment,
    'local-service-status': localServiceStatus,
    'local-service-control': localServiceControl,
    'local-pronunciation-assessment': localPronunciationAssessment,
    'local-read-check': localReadCheck,
    'local-free-assessment': localFreeAssessment,
    'pronunciation-hint': pronunciationHint,
    'pronunciation-feedback': pronunciationFeedback,
    'read-check-example': readCheckExample,
    'score-read-check': scoreReadCheck,
    'clear-read-checks': clearReadCheckHistory,
    'conversation-reply': conversationReply,
    'save-settings': patch => { store.change(state => { state.settings = applySettingsPatch(state.settings, patch); }); return view(); },
    'set-secret': ({ name, value }) => { secrets.set(name, value); return view(); },
    'clear-secret': ({ name }) => { secrets.clear(name); return view(); },
    translate: ({ register, text }) => translatePassage({ inference: ctx.inference, settings: store.get().settings, register, text, signal: ctx.signal }),
    'create-passage': input => {
      const confirmed = checkConfirmedPassage(input);
      const passageId = store.change(state => addPassage(state, confirmed, { now: Date.now(), newId: randomUUID }));
      return { passageId, state: view() };
    },
    'synthesize-sentence': synthesizeSentence,
    'sentence-audio': sentenceAudio,
    'delete-passage': deletePassage,
    'score-attempt': scoreAttempt,
    'judge-recall': input => { store.change(state => judgeRecall(state, { ...input, now: Date.now() })); return view(); },
    'judge-review': input => { store.change(state => judgeReview(state, { ...input, now: Date.now() })); return view(); },
    'explain-sentence': explainSentence,
    'record-speed-gap': ({ sentenceId }) => { store.change(state => recordSpeedGap(state, sentenceId, Date.now())); return view(); },
    'adopt-explanation': adoptSentence,
    'suggest-questions': async ({ passageId }) => ({ questions: await suggestQuestions({ inference: ctx.inference, state: store.get(), passageId, signal: ctx.signal }) }),
    'add-questions': ({ passageId, questions }) => {
      const questionIds = store.change(state => addQuestions(state, passageId, questions, { newId: randomUUID }));
      return { questionIds, state: view() };
    },
    'delete-question': deleteQuestion,
    'synthesize-question': synthesizeQuestion,
    'question-audio': questionAudio,
    'record-listen': input => { store.change(state => recordListen(state, { ...input, now: Date.now() })); return view(); },
    'record-response': input => { store.change(state => recordResponse(state, { ...input, now: Date.now() })); return view(); },
    'start-diagnosis': ({ passageId }) => { store.change(state => startDiagnosis(state, { passageId, now: Date.now() })); return view(); },
    'score-retell': scoreRetell,
    'record-diagnosis': input => { store.change(state => recordDiagnosis(state, { ...input, now: Date.now() })); return view(); },
    'start-lesson': startLesson,
    'record-consolidation': ({ passageId, kind }) => { store.change(state => recordConsolidation(state, { passageId, kind, now: Date.now() })); return view(); },
    'save-reading': saveReading,
    'reading-audio': readingAudio,
  };

  for (const [name, run] of Object.entries(operations)) {
    ctx.handle(name, async (input = {}) => {
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error(t('The input of the operation is not in the right format.'));
      try { return await run(input); } catch (error) { throw userFacingError(error); }
    });
  }
}

exports.activate = ctx => createBackend(ctx);
exports.createBackend = createBackend;
