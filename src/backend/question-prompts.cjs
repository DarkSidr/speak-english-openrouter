'use strict';

const { LANGUAGES, replyKeys, withArticle } = require('./languages.cjs');

const questionLimit = target => (target.spaced ? '12 words' : '24 characters');

/**
 * The system prompt for suggesting questions about a passage of one language pair.
 * The same instructions serve every pair, with the two languages filled in.
 */
function questionSystemPrompt(nativeLanguage, targetLanguage) {
  const native = LANGUAGES[nativeLanguage];
  const target = LANGUAGES[targetLanguage];
  const keys = replyKeys(nativeLanguage, targetLanguage);
  return `The learner has memorized a short ${target.name} passage that says something they want to say in real life. Write 3 different questions that another person might naturally ask, to which this passage would be a natural spoken answer. For the formal register the asker is a colleague in a meeting; for the casual register, a friend in small talk.

Rules:
- Each question is one short spoken sentence, at most ${questionLimit(target)}, in everyday ${target.full}.
- The three differ in wording and angle, so the learner does not get used to one cue.
- Do not give away the answer: avoid reusing the passage's key expressions.
- Add ${withArticle(native.name)} translation of each question.
- Reply with JSON only: {"questions":[{"${keys.target}":"…","${keys.native}":"…"}]}`;
}

/** The user message: the register, the passage as the learner says it, and what they meant in their own language. */
function questionUserPrompt({ register, passage, source, nativeLanguage, targetLanguage }) {
  return `Register: ${register}\n\nPassage (${LANGUAGES[targetLanguage].name}):\n${passage}\n\nPassage (${LANGUAGES[nativeLanguage].name}):\n${source}`;
}

module.exports = { questionSystemPrompt, questionUserPrompt };
