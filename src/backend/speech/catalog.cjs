'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { atomicWrite } = require('../atomic-write.cjs');
const { request, readJson } = require('./openrouter.cjs');

const CACHE_FILE = 'catalog.json';
const CACHE_VERSION = 2;
const CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const SPEECH_MODELS_PATH = '/audio/speech/models';
const TRANSCRIPTION_MODELS_PATH = '/audio/transcriptions/models';
const GENERAL_MODELS_PATH = '/models?output_modalities=speech';
const GENERAL_TRANSCRIPTION_MODELS_PATH = '/models?output_modalities=transcription';
// Models that can hear audio, used for the experimental pronunciation feedback.
const AUDIO_MODELS_PATH = '/models?input_modalities=audio';
// Formats the plugin can store and play in the browser. `pcm` is headerless.
const PLAYABLE_FORMATS = Object.freeze(['mp3', 'wav']);

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const strings = value => (Array.isArray(value) ? value.filter(item => typeof item === 'string' && item !== '') : []);

/** The parameters of a model's speech output, from the dedicated speech catalog. */
function speechParameters(model) {
  const output = Array.isArray(model?.output_modalities) ? model.output_modalities : [];
  const speech = output.find(item => item?.type === 'speech');
  return isRecord(speech?.supported_parameters) ? speech.supported_parameters : {};
}

function transcriptionParameters(model) {
  const output = Array.isArray(model?.output_modalities) ? model.output_modalities : [];
  const transcription = output.find(item => item?.type === 'transcription');
  return isRecord(transcription?.supported_parameters) ? transcription.supported_parameters : {};
}

/** The list of voices a model publishes, or null when it publishes no list. */
function voicesOf(parameters, general) {
  const voice = parameters.voice;
  if (isRecord(voice) && voice.type === 'enum') return strings(voice.values);
  return strings(general?.supported_voices);
}

/** The voices parameter is `unknown` when the provider accepts voices but documents no list. */
function voiceIsUnknown(parameters, general) {
  const voice = parameters.voice;
  const listed = voicesOf(parameters, general);
  if (listed.length > 0) return false;
  if (isRecord(voice) && voice.type === 'enum') return false;
  return isRecord(voice) && voice.type === 'unknown';
}

function formatsOf(parameters) {
  const format = parameters.response_format;
  if (!isRecord(format) || format.type !== 'enum') return [];
  return strings(format.values);
}

function speedOf(parameters) {
  const speed = parameters.speed;
  if (!isRecord(speed) || speed.type !== 'range') return null;
  if (typeof speed.min !== 'number' || typeof speed.max !== 'number') return null;
  return { min: speed.min, max: speed.max };
}

/**
 * One TTS model as the plugin uses it: the id and name, the voices it publishes
 * (null when it publishes none), the formats it can return, whether it takes
 * delivery instructions, and the provider's price record when the general
 * catalog has one. The price record's unit is not documented by the API, so it
 * is kept as data and not turned into a cost estimate.
 */
function normalizeTtsModel(detail, generalById) {
  const general = generalById.get(detail.id) ?? null;
  const parameters = speechParameters(detail);
  const voices = voicesOf(parameters, general);
  const formats = formatsOf(parameters);
  return {
    id: String(detail.id),
    name: String(detail.name ?? detail.id),
    description: String(detail.description ?? ''),
    voices: voices.length > 0 ? voices : null,
    voiceUnknown: voiceIsUnknown(parameters, general),
    formats,
    playableFormats: PLAYABLE_FORMATS.filter(format => formats.includes(format)),
    speed: speedOf(parameters),
    instructions: Boolean(parameters.instructions),
    pricing: isRecord(general?.pricing) ? general.pricing : null,
  };
}

function normalizeSttModel(detail) {
  const parameters = transcriptionParameters(detail);
  const responseFormat = parameters.response_format;
  const formats = isRecord(responseFormat) && responseFormat.type === 'enum' ? strings(responseFormat.values) : [];
  return {
    id: String(detail.id),
    name: String(detail.name ?? detail.id),
    description: String(detail.description ?? ''),
    responseFormats: formats,
    timestamps: Boolean(parameters.timestamp_granularities),
    diarize: Boolean(parameters.diarize),
    pricing: null,
  };
}

/** One audio-input model as the pronunciation feedback uses it. */
function normalizeFeedbackModel(model) {
  return {
    id: String(model.id),
    name: String(model.name ?? model.id),
    description: String(model.description ?? ''),
    contextLength: Number.isFinite(model.context_length) ? model.context_length : null,
    pricing: isRecord(model.pricing) ? model.pricing : null,
  };
}

/** Only models that can hear audio and answer with text make sense for pronunciation feedback. */
function isFeedbackCandidate(model) {
  if (!isRecord(model) || typeof model.id !== 'string') return false;
  const id = model.id;
  if (!isModelId(id) || id.endsWith(':batch') || id.startsWith('openrouter/auto') || id.startsWith('typesafe/')) return false;
  const architecture = isRecord(model.architecture) ? model.architecture : {};
  return strings(architecture.input_modalities).includes('audio') && strings(architecture.output_modalities).includes('text');
}

function generalModelsById(body) {
  const data = Array.isArray(body?.data) ? body.data : [];
  return new Map(data.filter(isRecord).map(model => [model.id, model]));
}

async function fetchSpeechModels({ fetchImpl, signal }) {
  const [detail, general] = await Promise.all([
    request({ path: SPEECH_MODELS_PATH, authenticated: false, fetchImpl, signal, read: readJson }),
    request({ path: GENERAL_MODELS_PATH, authenticated: false, fetchImpl, signal, read: readJson }),
  ]);
  const generalById = generalModelsById(general);
  const data = Array.isArray(detail?.data) ? detail.data : [];
  return data
    .filter(isRecord)
    .map(model => normalizeTtsModel(model, generalById))
    .sort((a, b) => a.id.localeCompare(b.id));
}

async function fetchTranscriptionModels({ fetchImpl, signal }) {
  const [detail, general] = await Promise.all([
    request({ path: TRANSCRIPTION_MODELS_PATH, authenticated: false, fetchImpl, signal, read: readJson }),
    request({ path: GENERAL_TRANSCRIPTION_MODELS_PATH, authenticated: false, fetchImpl, signal, read: readJson }),
  ]);
  const generalById = generalModelsById(general);
  const data = Array.isArray(detail?.data) ? detail.data : [];
  return data
    .filter(isRecord)
    .map(model => {
      const normalized = normalizeSttModel(model);
      const pricing = generalById.get(model.id)?.pricing;
      return { ...normalized, pricing: isRecord(pricing) ? pricing : null };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** Fetches both public audio catalogs. No API key is needed for either. */
/** The models that accept audio input directly, from the public catalog. No key is needed. */
async function fetchFeedbackModels({ fetchImpl, signal }) {
  const body = await request({ path: AUDIO_MODELS_PATH, authenticated: false, fetchImpl, signal, read: readJson });
  const data = Array.isArray(body?.data) ? body.data : [];
  return data.filter(isFeedbackCandidate).map(normalizeFeedbackModel).sort((a, b) => a.id.localeCompare(b.id));
}

async function fetchAudioCatalog({ fetchImpl, signal }) {
  const [tts, stt, feedback] = await Promise.all([
    fetchSpeechModels({ fetchImpl, signal }),
    fetchTranscriptionModels({ fetchImpl, signal }),
    fetchFeedbackModels({ fetchImpl, signal }),
  ]);
  return { version: CACHE_VERSION, fetchedAt: Date.now(), tts, stt, feedback };
}

function readCache(directory) {
  if (!directory) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(directory, CACHE_FILE), 'utf8'));
    if (!isRecord(parsed) || parsed.version !== CACHE_VERSION || !Number.isFinite(parsed.fetchedAt) || !Array.isArray(parsed.tts) || !Array.isArray(parsed.stt) || !Array.isArray(parsed.feedback)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeCache(directory, catalog) {
  if (!directory) return;
  try {
    fs.mkdirSync(directory, { recursive: true });
    atomicWrite(path.join(directory, CACHE_FILE), JSON.stringify(catalog));
  } catch {
    // A cache that cannot be written only costs a network request next time.
  }
}

/**
 * The speech catalog, from the on-disk cache when it is fresh, otherwise from
 * the API. A failed refresh still returns the last cache, marked stale: without
 * any cache there is nothing to show and the error is the caller's.
 */
async function loadAudioCatalog({ dataDirectory, fetchImpl, signal, force = false, maxAgeMs = CACHE_MAX_AGE_MS, now = Date.now() }) {
  const cache = readCache(dataDirectory);
  if (!force && cache && now - cache.fetchedAt < maxAgeMs) return { ...cache, cached: true, stale: false };
  try {
    const fresh = await fetchAudioCatalog({ fetchImpl, signal });
    writeCache(dataDirectory, fresh);
    return { ...fresh, cached: false, stale: false };
  } catch (error) {
    if (!signal?.aborted && cache) return { ...cache, cached: true, stale: true, warning: error.message };
    throw error;
  }
}

/** The TTS model with this id in a loaded catalog, or null. */
const findTtsModel = (catalog, modelId) => (catalog?.tts ?? []).find(model => model.id === modelId) ?? null;
const findSttModel = (catalog, modelId) => (catalog?.stt ?? []).find(model => model.id === modelId) ?? null;

/**
 * The format to ask a model for: MP3 when it publishes it (the format existing
 * audio files use), otherwise WAV, which the browser also plays. A model that
 * publishes only headerless PCM cannot be used with this storage.
 * Returns null when the catalog does not know the model, so that a model typed
 * by hand is still tried with MP3 and the API's own answer is reported.
 */
function formatForModel(model) {
  if (!model) return 'mp3';
  if (model.playableFormats.includes('mp3')) return 'mp3';
  if (model.playableFormats.includes('wav')) return 'wav';
  return null;
}

/** A first setup chosen from the current catalog: no model or price is hard-coded. */
function suggestedSetup(catalog) {
  const tts = (catalog?.tts ?? []).find(model => model.formats.includes('mp3') && model.voices && model.voices.length > 0) ?? null;
  const stt = (catalog?.stt ?? [])[0] ?? null;
  return {
    ttsModel: tts?.id ?? '',
    ttsVoice: tts?.voices?.[0] ?? '',
    questionVoice: '',
    sttModel: stt?.id ?? '',
  };
}

/** Refuses a model id that could not be one OpenRouter slug; it is used to build a URL path. */
function isModelId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value);
}

/** Refuses a voice value that is not a plain provider voice id. */
function isVoiceValue(value) {
  return typeof value === 'string' && /^[\x20-\x7e]{1,120}$/.test(value) && value.trim() !== '';
}

module.exports = {
  fetchAudioCatalog,
  fetchSpeechModels,
  fetchTranscriptionModels,
  fetchFeedbackModels,
  loadAudioCatalog,
  readCache,
  findTtsModel,
  findSttModel,
  formatForModel,
  suggestedSetup,
  isModelId,
  isVoiceValue,
  PLAYABLE_FORMATS,
  CACHE_MAX_AGE_MS,
  CACHE_FILE,
};
