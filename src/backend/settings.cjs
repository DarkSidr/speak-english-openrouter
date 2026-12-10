'use strict';

const { t, mark } = require('./messages.cjs');
const { LANGUAGES, DEFAULT_NATIVE, DEFAULT_TARGET, DEFAULT_READING_SPEED, isLanguage } = require('./languages.cjs');
const { isModelId, isVoiceValue } = require('./speech/catalog.cjs');

/**
 * nativeLanguage         the learner's own language, in which new passages are written
 * targetLanguage         the language new passages are turned into and practised in
 * languagesConfirmed     whether the learner has confirmed or changed the two languages above
 * modelOverride          model used for translation and explanation; null follows the app's cheap slot
 * ttsModel               OpenRouter text-to-speech model id; empty until the learner chooses one
 * ttsVoice               voice id published by the selected TTS model
 * questionVoice          voice that asks the questions in the "respond" exercise; empty means the reference voice
 * sttModel               OpenRouter transcription model id
 * feedbackModel          OpenRouter audio-input model used for the experimental pronunciation feedback; empty means off
 * readingSpeed           what the learner reads per second in their own language (characters or words, by language), for the start limit
 * startAllowanceSeconds  thinking time added to the reading time, for the start limit
 * speakingTimeFactor     speaking limit as a multiple of the reference audio's length
 * cefrLevel              difficulty the free-conversation partner aims at, A1..C2
 * explainAfterFailures   failures on one sentence before the plugin suggests an explanation
 * handsFree              hands-free recording: the microphone listens and a take is sent by itself
 * vadSilenceMs           silence that ends a hands-free take, in milliseconds
 * vadMinSpeechMs         shorter sounds are ignored as noise, in milliseconds
 * vadSensitivity         'low' | 'medium' | 'high' speech detection sensitivity
 * vadMaxMs               longest hands-free take, in milliseconds
 * vadPreRollMs           audio kept from before the detected speech start, in milliseconds
 * autoFeedback           run the pronunciation analysis automatically after every scored shadowing take
 * localAssessment        use OpenPronounce on this computer for pronunciation scores
 * localAssessmentUrl     where the local OpenPronounce service listens; loopback only
 * readCheckSource        what scores a read-aloud check: 'ai', 'both' or 'local'
 * autoLocalAssessment    score every speaking take locally without pressing a button
 */
const defaultSettings = () => ({
  nativeLanguage: DEFAULT_NATIVE,
  targetLanguage: DEFAULT_TARGET,
  languagesConfirmed: false,
  modelOverride: null,
  ttsModel: '',
  ttsVoice: '',
  questionVoice: '',
  sttModel: '',
  feedbackModel: '',
  retention: 0.95,
  dailyReviewLimit: 50,
  readingSpeed: DEFAULT_READING_SPEED[LANGUAGES[DEFAULT_NATIVE].readBy],
  startAllowanceSeconds: 3,
  speakingTimeFactor: 2,
  cefrLevel: 'B1',
  explainAfterFailures: 3,
  handsFree: false,
  vadSilenceMs: 2000,
  vadMinSpeechMs: 300,
  vadSensitivity: 'medium',
  vadMaxMs: 120000,
  vadPreRollMs: 300,
  autoFeedback: false,
  localAssessment: false,
  localAssessmentUrl: 'http://127.0.0.1:8765',
  readCheckSource: 'ai',
  autoLocalAssessment: false,
});

const inRange = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
const wholeInRange = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
const isModel = value => value !== null && typeof value === 'object' && typeof value.provider === 'string' && value.provider !== '' && typeof value.id === 'string' && value.id !== '';

// Each rule returns true when the value is acceptable; the text is shown to the user when it is not.
const isOptional = (value, check) => value === '' || check(value);

const CEFR_LEVELS = Object.freeze(['A1', 'A2', 'B1', 'B2', 'C1', 'C2']);
const VAD_SENSITIVITIES = Object.freeze(['low', 'medium', 'high']);
// The audio leaves the plugin only to this service, so it must stay on this machine.
const LOCAL_URL = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d{2,5}(?:\/[A-Za-z0-9._~/-]*)?$/;

const RULES = {
  nativeLanguage: [isLanguage, mark('This language is not supported.')],
  targetLanguage: [isLanguage, mark('This language is not supported.')],
  languagesConfirmed: [value => typeof value === 'boolean', mark('The settings are not in the right format.')],
  modelOverride: [value => value === null || isModel(value), mark('The model is not valid.')],
  ttsModel: [value => isOptional(value, isModelId), mark('The speech model must be an OpenRouter model id such as author/model.')],
  ttsVoice: [value => isOptional(value, isVoiceValue), mark('The voice must be a voice id published by this model.')],
  questionVoice: [value => isOptional(value, isVoiceValue), mark('The question voice must be a voice id published by this model.')],
  sttModel: [value => isOptional(value, isModelId), mark('The transcription model must be an OpenRouter model id such as author/model.')],
  feedbackModel: [value => isOptional(value, isModelId), mark('The pronunciation-analysis model must be an OpenRouter model id such as author/model.')],
  retention: [value => inRange(value, 0.7, 0.99), mark('The target retention must be between 70% and 99%.')],
  dailyReviewLimit: [value => wholeInRange(value, 1, 500), mark('The daily review limit must be a whole number from 1 to 500.')],
  readingSpeed: [value => inRange(value, 1, 20), mark('The reading speed must be between 1 and 20.')],
  startAllowanceSeconds: [value => inRange(value, 0, 30), mark('The thinking time must be between 0 and 30 seconds.')],
  speakingTimeFactor: [value => inRange(value, 1, 5), mark('The speaking limit must be 1 to 5 times the reference length.')],
  cefrLevel: [value => CEFR_LEVELS.includes(value), mark('The conversation level must be one of A1 to C2.')],
  explainAfterFailures: [value => wholeInRange(value, 1, 20), mark('The number of misses before an explanation is suggested must be a whole number from 1 to 20.')],
  handsFree: [value => typeof value === 'boolean', mark('The settings are not in the right format.')],
  vadSilenceMs: [value => wholeInRange(value, 500, 5000), mark('The silence duration must be a whole number from 500 to 5000 ms.')],
  vadMinSpeechMs: [value => wholeInRange(value, 100, 2000), mark('The minimum speech duration must be a whole number from 100 to 2000 ms.')],
  vadSensitivity: [value => VAD_SENSITIVITIES.includes(value), mark('The sensitivity must be low, medium or high.')],
  vadMaxMs: [value => wholeInRange(value, 10000, 300000), mark('The maximum recording duration must be between 10 and 300 seconds.')],
  vadPreRollMs: [value => wholeInRange(value, 0, 2000), mark('The pre-roll buffer must be a whole number from 0 to 2000 ms.')],
  autoFeedback: [value => typeof value === 'boolean', mark('The settings are not in the right format.')],
  localAssessment: [value => typeof value === 'boolean', mark('The settings are not in the right format.')],
  localAssessmentUrl: [value => typeof value === 'string' && LOCAL_URL.test(value.trim()), mark('The local assessment URL must be a loopback http:// URL with a port, such as http://127.0.0.1:8765.')],
  readCheckSource: [value => ['ai', 'both', 'local'].includes(value), mark('The read-aloud check assessment must be OpenRouter AI, both, or local.')],
  autoLocalAssessment: [value => typeof value === 'boolean', mark('The settings are not in the right format.')],
};

/**
 * Keeps the two practice languages consistent after a patch that sets one of them:
 * setting one side to the language the other side has swaps the two, while setting
 * both to the same language is refused; a new native language resets the reading
 * speed to that language's default, unless the same patch sets a speed; and any
 * change counts as confirming the pair.
 */
function settlePracticeLanguages(current, next, patch) {
  const setsNative = Object.hasOwn(patch, 'nativeLanguage');
  const setsTarget = Object.hasOwn(patch, 'targetLanguage');
  if (!setsNative && !setsTarget) return;
  if (next.nativeLanguage === next.targetLanguage) {
    if (setsNative && setsTarget) throw new Error(t('Your language and the language you practise must be different.'));
    if (setsNative) next.targetLanguage = current.nativeLanguage;
    else next.nativeLanguage = current.targetLanguage;
    if (next.nativeLanguage === next.targetLanguage) throw new Error(t('Your language and the language you practise must be different.'));
  }
  const changed = next.nativeLanguage !== current.nativeLanguage || next.targetLanguage !== current.targetLanguage;
  if (next.nativeLanguage !== current.nativeLanguage && !Object.hasOwn(patch, 'readingSpeed')) next.readingSpeed = DEFAULT_READING_SPEED[LANGUAGES[next.nativeLanguage].readBy];
  if (changed) next.languagesConfirmed = true;
}

/** Merges `patch` into `current` and returns the result, or throws an Error whose message names the bad field. */
function applySettingsPatch(current, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error(t('The settings are not in the right format.'));
  const next = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    const rule = RULES[key];
    if (!rule) throw new Error(t('Unsupported setting: {key}', { key }));
    if (!rule[0](value)) throw new Error(t(rule[1]));
    next[key] = key === 'modelOverride' && value ? { provider: value.provider, id: value.id } : value;
  }
  // A voice belongs to one model. When the model changes and the caller does not
  // also give a voice, drop the voices so the next synthesis cannot use another
  // model's voice id. The settings page sends the model and its first published
  // voice together.
  if (Object.hasOwn(patch, 'ttsModel') && patch.ttsModel !== current.ttsModel) {
    if (!Object.hasOwn(patch, 'ttsVoice')) next.ttsVoice = '';
    if (!Object.hasOwn(patch, 'questionVoice')) next.questionVoice = '';
  }
  settlePracticeLanguages(current, next, patch);
  return next;
}

module.exports = { defaultSettings, applySettingsPatch, CEFR_LEVELS, VAD_SENSITIVITIES };
