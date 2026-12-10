'use strict';

const { LANGUAGES, replyKeys } = require('./languages.cjs');

const splitLimit = target => (target.spaced ? '12 words' : '24 characters');

/**
 * The system prompt for explaining a sentence of one language pair. The same
 * instructions serve every pair, with the two languages filled in; `keys` names
 * the two fields of the JSON reply.
 */
const explainSystemPrompt = (nativeLanguage, targetLanguage) => {
  const native = LANGUAGES[nativeLanguage];
  const target = LANGUAGES[targetLanguage];
  const keys = replyKeys(nativeLanguage, targetLanguage);
  return `You are a speaking coach for ${target.full}. The learner, whose own language is ${native.name}, wants to say in ${target.name} what they mean in ${native.name}. They are memorizing the ${target.name} sentence below, but have failed to say it several times, and cannot say it even without a time limit. Find where they get stuck and give a wording that is easier to say.

Rules:
- Explain in ${native.name}; keep ${target.name} examples in ${target.name}.
- The difficulties must be specific to this sentence: point to a phrase, a sentence structure, or a place where ${native.name} and ${target.name} express things differently. No general grammar lessons. At most three points, one or two sentences each.
- The simpler wording must say the same thing, suit speech, and be shorter or simpler than the original. Keep the key expression where possible; if the key expression is itself the difficulty, replace it and say why.
- Offer a split only when the original is longer than ${splitLimit(target)}: two sentences, each sayable on its own, each with its meaning in ${native.name}. Otherwise set "split" to null.
- Words that did not match the transcript are for reference only: this is a text comparison, not a pronunciation assessment. Mention them only when they clearly get in the way of speaking; do not correct pronunciation item by item and do not claim a sound was mispronounced.
- Reply with JSON only, no other text:
  {"difficulty":["…"],"simpler":{"${keys.target}":"…","why":"…"},"split":[{"${keys.native}":"…","${keys.target}":"…"},{"${keys.native}":"…","${keys.target}":"…"}]}`;
};

const listOr = (items, separator, none) => (items.length === 0 ? none : items.join(separator));

/** The user message for one sentence: the two texts, the key expression and the practice record. */
function explainUserPrompt(sentence, history, nativeLanguage, targetLanguage) {
  const native = LANGUAGES[nativeLanguage];
  const target = LANGUAGES[targetLanguage];
  const wrongWords = history.wrongWords.map(item => `${item.word} (×${item.count})`);
  return [
    `${native.name}: ${sentence.native}`,
    `${target.name}: ${sentence.target}`,
    `Key expression: ${sentence.keyExpression || 'none'}`,
    `Practice record: attempts from memory ${history.attempts}, said ${history.said}, missed ${history.missed} (of which out of time: ${history.timedOut})`,
    `Words that did not match the transcript: ${listOr(wrongWords, ', ', 'none')}`,
  ].join('\n');
}

module.exports = { explainSystemPrompt, explainUserPrompt };
