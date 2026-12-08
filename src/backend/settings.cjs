'use strict';

const { t, mark, LANGUAGES: INTERFACE_LANGUAGES } = require('./messages.cjs');
const { LANGUAGES, DEFAULT_NATIVE, DEFAULT_TARGET, DEFAULT_READING_SPEED, isLanguage } = require('./languages.cjs');
const { isModelId, isVoiceValue } = require('./speech/catalog.cjs');

/**
 * language               interface language, 'zh' or 'en'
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
 */
const defaultSettings = () => ({
  language: 'zh',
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
});

const inRange = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
const wholeInRange = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
const isModel = value => value !== null && typeof value === 'object' && typeof value.provider === 'string' && value.provider !== '' && typeof value.id === 'string' && value.id !== '';

// Each rule returns true when the value is acceptable; the text is shown to the user when it is not.
const isOptional = (value, check) => value === '' || check(value);

const CEFR_LEVELS = Object.freeze(['A1', 'A2', 'B1', 'B2', 'C1', 'C2']);
const VAD_SENSITIVITIES = Object.freeze(['low', 'medium', 'high']);

const RULES = {
  language: [value => INTERFACE_LANGUAGES.includes(value), mark('界面语言只能是中文或英文。')],
  nativeLanguage: [isLanguage, mark('不支持这种语言。')],
  targetLanguage: [isLanguage, mark('不支持这种语言。')],
  languagesConfirmed: [value => typeof value === 'boolean', mark('设置格式不对。')],
  modelOverride: [value => value === null || isModel(value), mark('翻译模型无效。')],
  ttsModel: [value => isOptional(value, isModelId), mark('语音模型应为 OpenRouter 的模型 ID，例如 author/model。')],
  ttsVoice: [value => isOptional(value, isVoiceValue), mark('声音应为该模型提供的声音 ID。')],
  questionVoice: [value => isOptional(value, isVoiceValue), mark('问句的声音应为该模型提供的声音 ID。')],
  sttModel: [value => isOptional(value, isModelId), mark('转写模型应为 OpenRouter 的模型 ID，例如 author/model。')],
  feedbackModel: [value => isOptional(value, isModelId), mark('发音分析模型应为 OpenRouter 的模型 ID，例如 author/model。')],
  retention: [value => inRange(value, 0.7, 0.99), mark('目标保持率应在 70% 到 99% 之间。')],
  dailyReviewLimit: [value => wholeInRange(value, 1, 500), mark('每日复习上限应为 1 到 500 的整数。')],
  readingSpeed: [value => inRange(value, 1, 20), mark('读题速度应在 1 到 20 之间。')],
  startAllowanceSeconds: [value => inRange(value, 0, 30), mark('思考时间应在 0 到 30 秒之间。')],
  speakingTimeFactor: [value => inRange(value, 1, 5), mark('说话时限应为原声时长的 1 到 5 倍。')],
  cefrLevel: [value => CEFR_LEVELS.includes(value), mark('对话难度应为 A1 到 C2 之一。')],
  explainAfterFailures: [value => wholeInRange(value, 1, 20), mark('提示讲解的次数应为 1 到 20 的整数。')],
  handsFree: [value => typeof value === 'boolean', mark('设置格式不对。')],
  vadSilenceMs: [value => wholeInRange(value, 500, 5000), mark('静音时长应为 500 到 5000 毫秒的整数。')],
  vadMinSpeechMs: [value => wholeInRange(value, 100, 2000), mark('最短语音应为 100 到 2000 毫秒的整数。')],
  vadSensitivity: [value => VAD_SENSITIVITIES.includes(value), mark('灵敏度只能是 low、medium 或 high。')],
  vadMaxMs: [value => wholeInRange(value, 10000, 300000), mark('最长录音应为 10 到 300 秒之间。')],
  vadPreRollMs: [value => wholeInRange(value, 0, 2000), mark('预录缓冲应为 0 到 2000 毫秒的整数。')],
  autoFeedback: [value => typeof value === 'boolean', mark('设置格式不对。')],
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
    if (setsNative && setsTarget) throw new Error(t('母语和学习语言不能相同。'));
    if (setsNative) next.targetLanguage = current.nativeLanguage;
    else next.nativeLanguage = current.targetLanguage;
    if (next.nativeLanguage === next.targetLanguage) throw new Error(t('母语和学习语言不能相同。'));
  }
  const changed = next.nativeLanguage !== current.nativeLanguage || next.targetLanguage !== current.targetLanguage;
  if (next.nativeLanguage !== current.nativeLanguage && !Object.hasOwn(patch, 'readingSpeed')) next.readingSpeed = DEFAULT_READING_SPEED[LANGUAGES[next.nativeLanguage].readBy];
  if (changed) next.languagesConfirmed = true;
}

/** Merges `patch` into `current` and returns the result, or throws an Error whose message names the bad field. */
function applySettingsPatch(current, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error(t('设置格式不对。'));
  const next = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    const rule = RULES[key];
    if (!rule) throw new Error(t('不支持的设置项：{key}', { key }));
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
