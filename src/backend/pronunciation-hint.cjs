'use strict';

const { replyText, extractJson, cleanText, badReply } = require('./model-reply.cjs');
const { resolveModel } = require('./translate.cjs');
const { LANGUAGES } = require('./languages.cjs');
const { t } = require('./messages.cjs');

const IPA_MAX_CHARS = 320;
const STRESS_MAX_CHARS = 320;
const TIP_MAX_CHARS = 240;
const REPLY_MAX_TOKENS = 900;

// The prompt is English because it addresses the model, not the learner. The text
// model returns the IPA transcription and a stress-marked copy of the sentence; the
// plugin stores both with the sentence, so they are generated once and then free.
const SYSTEM_PROMPT = `You are a pronunciation coach for a learner of the target language and variety given by the user.
You receive one sentence. Reply with one JSON object and nothing else:
{"ipa": "...", "stress": "...", "tip": "..."}
Rules:
- "ipa": one broad phonemic transcription of the whole sentence between slashes, in the International Phonetic Alphabet, for that language and variety. Put a stress mark (ˈ) before each stressed syllable.
- "stress": the same sentence repeated with every stressed syllable in CAPITAL letters and every other letter in lower case. Keep the words, their order and the punctuation of the sentence. Example: "I'm RUNning LATE for the MEETing today—just a LITtle."
- "tip": at most one short hint in English about linking, a swallowed sound or a vowel that learners of this language find hard. Use an empty string when there is nothing useful to say.
- No scores, no grammar explanation, no extra keys.`;

const userPrompt = ({ sentence, languageFull }) => `Target language and variety: ${languageFull}.\nSentence: ${sentence}`;

/**
 * Reads the model's pronunciation hint into { ipa, stress, tip }. Throws an Error
 * with a message for the user when the reply is unusable.
 */
function parseHint(text) {
  const reply = extractJson(String(text ?? ''));
  const ipa = cleanText(reply.ipa);
  const stress = cleanText(reply.stress);
  const tip = cleanText(reply.tip).slice(0, TIP_MAX_CHARS);
  if (ipa === '' || ipa.length > IPA_MAX_CHARS) throw badReply();
  if (stress === '' || stress.length > STRESS_MAX_CHARS) throw badReply();
  return { ipa, stress, tip };
}

/** Asks the text model for the IPA transcription and stress hint of one sentence. */
async function requestHint({ inference, settings, sentence, targetLanguage, signal }) {
  const model = await resolveModel(inference, settings);
  const message = await inference.complete({
    model,
    purpose: 'user',
    context: {
      systemPrompt: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: userPrompt({ sentence: sentence.target, languageFull: LANGUAGES[targetLanguage].full }), timestamp: Date.now() }],
    },
    options: { maxTokens: REPLY_MAX_TOKENS },
    signal,
  });
  return parseHint(replyText(message, t('Pronunciation hint')));
}

module.exports = { requestHint, parseHint, IPA_MAX_CHARS, STRESS_MAX_CHARS };
