'use strict';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Moves `record[from]` to `record[to]`, when it is there. */
function rename(record, from, to) {
  if (!isRecord(record) || !Object.hasOwn(record, from)) return;
  record[to] = record[from];
  delete record[from];
}

function upgradeSentence(sentence) {
  rename(sentence, 'zh', 'native');
  rename(sentence, 'en', 'target');
  rename(sentence.explanation?.simpler, 'en', 'target');
  const split = sentence.explanation?.split;
  for (const part of Array.isArray(split) ? split : []) { rename(part, 'zh', 'native'); rename(part, 'en', 'target'); }
}

function upgradePassage(passage) {
  rename(passage, 'chinese', 'source');
  passage.nativeLanguage = 'zh-CN';
  passage.targetLanguage = 'en-US';
  for (const question of Array.isArray(passage.questions) ? passage.questions : []) { rename(question, 'zh', 'native'); rename(question, 'en', 'target'); }
}

/**
 * Version 1 knew one language pair, Chinese to English, and named its fields
 * after it. Version 2 names them after their role and records each passage's
 * languages. Changes `state` in place.
 */
function upgradeFromVersion1(state) {
  for (const sentence of Object.values(state.sentences).filter(isRecord)) upgradeSentence(sentence);
  for (const passage of Object.values(state.passages).filter(isRecord)) upgradePassage(passage);
  rename(state.settings, 'readingCharsPerSecond', 'readingSpeed');
  // Version 1 knew only the original pair: the upgraded settings must describe the
  // data that is already there, not this edition's new-profile default.
  if (isRecord(state.settings)) {
    if (!Object.hasOwn(state.settings, 'nativeLanguage')) state.settings.nativeLanguage = 'zh-CN';
    if (!Object.hasOwn(state.settings, 'targetLanguage')) state.settings.targetLanguage = 'en-US';
  }
  state.version = 2;
}

/**
 * Version 2 pointed the speech settings at Azure Speech and ElevenLabs: an
 * Azure region and ElevenLabs model/voice ids. This edition speaks through
 * OpenRouter only, so those fields and any keys are dropped; passages, attempts,
 * schedules and audio references are kept as they are. Old attempts keep their
 * Azure assessment records as historical data and are not turned into the new
 * transcript comparison. Changes `state` in place.
 */
function upgradeFromVersion2(state) {
  const settings = isRecord(state.settings) ? state.settings : {};
  delete settings.azureRegion;
  settings.ttsModel = '';
  settings.ttsVoice = '';
  settings.questionVoice = '';
  settings.sttModel = '';
  if (typeof settings.language !== 'string') settings.language = 'zh';
  state.version = 3;
}

module.exports = { upgradeFromVersion1, upgradeFromVersion2 };
