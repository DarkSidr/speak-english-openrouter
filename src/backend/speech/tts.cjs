'use strict';

const { SpeechError } = require('./errors.cjs');
const { request, readAudio } = require('./openrouter.cjs');
const { mp3DurationSeconds } = require('./mp3-duration.cjs');
const { describeWav } = require('./wav.cjs');
const { isModelId, isVoiceValue } = require('./catalog.cjs');

const SERVICE = 'openrouter';
// Sentence texts are at most 400 characters; the cap is a guard, not a target.
const TTS_MAX_CHARS = 3000;
const SPEECH_FORMATS = Object.freeze({ mp3: 'audio/mpeg', wav: 'audio/wav' });

function invalidInput(message) {
  return new SpeechError(SERVICE, 'invalid-input', message);
}

function requireText(text) {
  const trimmed = typeof text === 'string' ? text.trim() : '';
  if (trimmed === '') throw invalidInput('the text to speak is empty');
  if (trimmed.length > TTS_MAX_CHARS) throw invalidInput(`the text to speak is longer than ${TTS_MAX_CHARS} characters`);
  return trimmed;
}

function requireModelId(modelId) {
  if (!isModelId(modelId)) throw invalidInput('the TTS model must be an OpenRouter model id such as "author/model"');
  return modelId;
}

/** Voice ids are model-specific opaque strings; an empty voice is left out of the request. */
function requireVoice(voice) {
  if (voice === undefined || voice === null || voice === '') return null;
  if (!isVoiceValue(voice)) throw invalidInput('the voice id must be a short printable string');
  return voice.trim();
}

function requireFormat(format) {
  if (!Object.hasOwn(SPEECH_FORMATS, format)) throw invalidInput(`the audio format must be one of ${Object.keys(SPEECH_FORMATS).join(', ')}`);
  return format;
}

/** Sniffs the returned audio when a provider's Content-Type is missing or generic. */
function detectFormat(bytes, contentType) {
  const type = String(contentType ?? '').toLowerCase();
  if (type.includes('mpeg') || type.includes('mp3')) return 'mp3';
  if (type.includes('wav') || type.includes('wave')) return 'wav';
  if (bytes.length >= 4 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) return 'wav';
  if (bytes.length >= 3 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) return 'mp3';
  return null;
}

function playableSeconds(bytes, format) {
  if (format === 'mp3') return mp3DurationSeconds(bytes);
  return describeWav(bytes)?.seconds ?? null;
}

function readSpeech(response, requested) {
  return readAudio(response).then(({ bytes, contentType }) => {
    if (bytes.length === 0) throw new SpeechError(SERVICE, 'service-error', 'OpenRouter returned no audio', response.status);
    const format = detectFormat(bytes, contentType) ?? requested;
    if (!Object.hasOwn(SPEECH_FORMATS, format)) {
      throw new SpeechError(SERVICE, 'unsupported-format', `OpenRouter returned ${contentType || 'an unknown media type'}, which cannot be stored`, response.status);
    }
    const seconds = playableSeconds(bytes, format);
    if (seconds === null || !(seconds > 0)) {
      throw new SpeechError(SERVICE, 'service-error', `OpenRouter returned bytes that are not playable ${format.toUpperCase()} audio`, response.status);
    }
    return { bytes, mime: SPEECH_FORMATS[format], seconds, format };
  });
}

/**
 * Speaks `text` with one model and voice. The response is raw audio; the plugin
 * only stores MP3 or WAV. Resolves to { bytes, mime, seconds, format } and
 * rejects with a SpeechError. The caller decides the format from the model's
 * published capabilities.
 */
async function synthesizeSpeech({ text, modelId, voice, responseFormat = 'mp3', key, fetchImpl, signal, timeoutMs }) {
  const body = {
    model: requireModelId(modelId),
    input: requireText(text),
    response_format: requireFormat(responseFormat),
  };
  const chosenVoice = requireVoice(voice);
  if (chosenVoice !== null) body.voice = chosenVoice;
  return request({
    path: '/audio/speech',
    method: 'POST',
    body,
    key,
    fetchImpl,
    signal,
    timeoutMs,
    read: response => readSpeech(response, responseFormat),
  });
}

module.exports = { synthesizeSpeech, TTS_MAX_CHARS, SPEECH_FORMATS };
