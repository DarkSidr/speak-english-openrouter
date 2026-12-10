'use strict';

const { SpeechError } = require('./errors.cjs');
const { request, readJson } = require('./openrouter.cjs');
const { recordedWavProblem } = require('./wav.cjs');
const { isModelId } = require('./catalog.cjs');

const SERVICE = 'openrouter';
const TRANSCRIPTION_MAX_CHARS = 25 * 1024 * 1024;

function invalidInput(message) {
  return new SpeechError(SERVICE, 'invalid-input', message);
}

function requireModelId(modelId) {
  if (!isModelId(modelId)) throw invalidInput('the STT model must be an OpenRouter model id such as "author/model"');
  return modelId;
}

/** The target language as an ISO 639-1 code, when the plugin's language code is one. */
function requireLanguage(language) {
  if (language === undefined || language === null || language === '') return null;
  if (typeof language !== 'string' || !/^[a-z]{2}$/.test(language)) return null;
  return language;
}

function numberOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** The usage record as far as the provider returned it; any field may be absent. */
function parseUsage(usage) {
  if (usage === null || typeof usage !== 'object' || Array.isArray(usage)) return null;
  return {
    seconds: numberOrNull(usage.seconds),
    totalTokens: numberOrNull(usage.total_tokens),
    inputTokens: numberOrNull(usage.input_tokens),
    outputTokens: numberOrNull(usage.output_tokens),
    cost: numberOrNull(usage.cost),
  };
}

function readWords(body) {
  if (!Array.isArray(body.words)) return [];
  return body.words.map(item => {
    if (item === null || typeof item !== 'object') return null;
    const word = typeof item.word === 'string' ? item.word.trim() : '';
    if (word === '') return null;
    return {
      word,
      start: numberOrNull(item.start),
      end: numberOrNull(item.end),
      confidence: numberOrNull(item.confidence),
    };
  }).filter(Boolean);
}

function readTranscription(response) {
  return readJson(response).then(body => {
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      throw new SpeechError(SERVICE, 'service-error', 'OpenRouter returned no transcript', response.status);
    }
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (text === '') throw new SpeechError(SERVICE, 'no-speech', 'OpenRouter heard no speech in the recording', response.status);
    return {
      text,
      language: typeof body.language === 'string' ? body.language : null,
      duration: numberOrNull(body.duration),
      words: readWords(body),
      usage: parseUsage(body.usage),
    };
  });
}

/**
 * Transcribes one recording of a sentence. `wav` is 16 kHz mono 16-bit PCM WAV,
 * the format the plugin's recorder produces. The reference sentence is never
 * sent as a prompt: that would bias recognition towards the reference and
 * inflate the match. With `detailed`, asks for word timestamps and the
 * provider's per-word confidence when it reports them. Resolves to
 * { text, language, duration, words, usage }.
 */
async function transcribeAudio({ wav, modelId, language, key, fetchImpl, signal, timeoutMs, detailed = false, maxSeconds }) {
  const problem = recordedWavProblem(wav, maxSeconds === undefined ? {} : { maxSeconds });
  if (problem) throw new SpeechError(SERVICE, 'bad-audio', `the recording cannot be transcribed: ${problem}`);
  if (wav.length > TRANSCRIPTION_MAX_CHARS) throw invalidInput('the recording is too large to send');
  const body = {
    model: requireModelId(modelId),
    input_audio: { data: Buffer.from(wav).toString('base64'), format: 'wav' },
    response_format: detailed ? 'verbose_json' : 'json',
  };
  if (detailed) body.timestamp_granularities = ['word'];
  const target = requireLanguage(language);
  if (target !== null) body.language = target;
  return request({
    path: '/audio/transcriptions',
    method: 'POST',
    body,
    key,
    fetchImpl,
    signal,
    timeoutMs,
    read: readTranscription,
  });
}

module.exports = { transcribeAudio, TRANSCRIPTION_MAX_CHARS };
