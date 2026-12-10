'use strict';

const { SpeechError } = require('./errors.cjs');
const { request, readJson, SERVICE } = require('./openrouter.cjs');
const { extractJson, cleanText } = require('../model-reply.cjs');

const FEEDBACK_PATH = '/chat/completions';
const FEEDBACK_TIMEOUT_MS = 60_000;
// Reasoning is billed inside this budget too: qwen omni spends a few hundred
// tokens thinking before it writes the JSON, and a 600-token cap cut the answer
// off, which read as "no usable feedback". The cap is a ceiling, not a cost.
const FEEDBACK_MAX_TOKENS = 2000;
const MAX_WORDS = 5;
// A reading check covers a whole fragment, so it may name a few more words to work on.
const READING_MAX_WORDS = 8;
const ISSUES = new Set(['vowel', 'consonant', 'stress', 'linking', 'word']);

// English on purpose: this prompt addresses the audio model, not the learner. The numbers
// are the model's estimates from listening; the UI labels them as such, never as a score.
const SYSTEM_PROMPT = `You are a pronunciation coach for a learner of the target language and variety given by the user.
You receive one short recording, the sentence the learner was asked to say, the automatic transcript when there is one, and the words the recognizer was unsure about. Listen to the recording, then reply with one JSON object and nothing else:
{"accuracy": 0, "fluency": 0, "completeness": 0, "summary": "...", "words": [{"word": "...", "heardAs": "...", "issue": "...", "tip": "..."}]}
Rules:
- accuracy (0-100): how closely the sounds matched the sentence.
- fluency (0-100): pace, pausing and rhythm.
- completeness (0-100): how much of the sentence was actually spoken.
- These are your estimates from listening, not calibrated measurements. Be conservative and consistent; do not invent precision.
- Use the transcript and the uncertain words as evidence, not as a score. Prefer words that were replaced, missing or marked uncertain.
- Name a sound only when you can say what you expected and what you heard instead. Never claim a phoneme is wrong just because the transcript differs.
- Write the summary and every tip in English, whatever the target language is. Do not answer in any other language.
- words: at most 5 words worth working on. "issue" is one of "vowel", "consonant", "stress", "linking", "word". "heardAs" is what you heard instead, or an empty string when you are not sure. "tip" is one short actionable instruction.
- summary: one or two encouraging, concrete sentences in English.
- Do not invent problems to fill the list. A clear recording gets an empty "words" array; a transcript that matches the reference is not a problem by itself.
- No other keys.`;

// A whole text rather than one sentence: the same estimates, but the words to work on
// are drawn from the whole fragment and the summary may name a pattern.
const READING_SYSTEM_PROMPT = `You are a pronunciation coach for a learner of the target language and variety given by the user.
You receive one recording of the learner reading a short text aloud, the text itself, the automatic transcript, and the words the recognizer was unsure about. Listen to the recording, then reply with one JSON object and nothing else:
{"accuracy": 0, "fluency": 0, "completeness": 0, "summary": "...", "words": [{"word": "...", "heardAs": "...", "issue": "...", "tip": "..."}]}
Rules:
- accuracy (0-100): how closely the sounds matched the text.
- fluency (0-100): pace, pausing and rhythm across the whole reading.
- completeness (0-100): how much of the text was actually spoken.
- These are your estimates from listening, not calibrated measurements. Be conservative and consistent; do not invent precision.
- Use the transcript and the uncertain words as evidence, not as a score. Prefer words that were replaced, missing or marked uncertain.
- Name a sound only when you can say what you expected and what you heard instead. Never claim a phoneme is wrong just because the transcript differs.
- Write the summary and every tip in English, whatever the target language is. Do not answer in any other language.
- words: at most 8 words or short phrases worth working on, spread over the whole text. "issue" is one of "vowel", "consonant", "stress", "linking", "word". "heardAs" is what you heard instead, or an empty string when you are not sure. "tip" is one short actionable instruction.
- summary: two or three encouraging, concrete sentences in English. Name the one pattern that most improves this reading.
- Do not invent problems to fill the list. A clear recording gets an empty "words" array; a transcript that matches the reference is not a problem by itself.
- No other keys.`;

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const finite = value => typeof value === 'number' && Number.isFinite(value);

function replyContent(body) {
  const content = body?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.filter(part => part?.type === 'text').map(part => String(part.text ?? '')).join('');
  return '';
}

function scoreOf(value) {
  // Some models write "82" instead of 82; that is still a usable estimate.
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (!finite(number)) return null;
  return Math.max(0, Math.min(100, Math.round(number)));
}

function parseWords(value, maxWords = MAX_WORDS) {
  if (!Array.isArray(value)) return [];
  return value.map(item => {
    if (!isRecord(item)) return null;
    const word = cleanText(item.word).slice(0, 60);
    if (word === '') return null;
    const issue = ISSUES.has(item.issue) ? item.issue : 'word';
    const heardAs = cleanText(item.heardAs).slice(0, 60);
    const bare = text => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    return {
      word,
      // "heard as the same word" is noise, not evidence of a problem.
      heardAs: heardAs === '' || bare(heardAs) === bare(word) ? '' : heardAs,
      issue,
      tip: cleanText(item.tip).slice(0, 200),
    };
  }).filter(Boolean).slice(0, maxWords);
}

/**
 * Reads the audio model's answer into { accuracy, fluency, completeness, summary, words }.
 * Throws a SpeechError when the reply is not usable feedback.
 */
function parseFeedback(body, { maxWords = MAX_WORDS } = {}) {
  if (body?.choices?.[0]?.finish_reason === 'length') {
    throw new SpeechError(SERVICE, 'service-error', 'OpenRouter cut the pronunciation feedback off at the output limit');
  }
  let reply;
  try {
    reply = extractJson(replyContent(body));
  } catch {
    throw new SpeechError(SERVICE, 'service-error', 'OpenRouter returned no usable pronunciation feedback');
  }
  const accuracy = scoreOf(reply.accuracy);
  const fluency = scoreOf(reply.fluency);
  const completeness = scoreOf(reply.completeness);
  if (accuracy === null || fluency === null || completeness === null) {
    throw new SpeechError(SERVICE, 'service-error', 'OpenRouter returned no usable pronunciation feedback');
  }
  return {
    accuracy,
    fluency,
    completeness,
    summary: cleanText(reply.summary).slice(0, 600),
    words: parseWords(reply.words, maxWords),
  };
}

/** Sends one recording, its reference text and the instructions to an audio-input model and reads its feedback. */
async function askForFeedback({ wav, systemPrompt, intro, modelId, key, fetchImpl, signal, timeoutMs = FEEDBACK_TIMEOUT_MS, maxWords = MAX_WORDS }) {
  const body = {
    model: modelId,
    messages: [
      { role: 'system', content: systemPrompt },
      {
        role: 'user',
        content: [
          { type: 'text', text: intro },
          { type: 'input_audio', input_audio: { data: Buffer.from(wav).toString('base64'), format: 'wav' } },
        ],
      },
    ],
    max_tokens: FEEDBACK_MAX_TOKENS,
    temperature: 0.2,
    response_format: { type: 'json_object' },
  };
  const answer = await request({
    path: FEEDBACK_PATH,
    method: 'POST',
    body,
    key,
    fetchImpl,
    signal,
    timeoutMs,
    read: readJson,
  });
  return { ...parseFeedback(answer, { maxWords }), modelId, usage: isRecord(answer?.usage) ? answer.usage : null };
}

/** The text part of the request: what was said, and what the recognizer was unsure about. */
function feedbackIntro({ languageFull, reference, transcript, unsureWords }) {
  const lines = [`Target language and variety: ${languageFull}.`, reference];
  if (transcript) lines.push(`Automatic transcript: ${transcript}`);
  if (unsureWords.length > 0) lines.push(`The recognizer was unsure about: ${unsureWords.join(', ')}`);
  return lines.join('\n');
}

/** Sends one recording and its reference sentence to an audio-input model and reads its feedback. */
function requestPronunciationFeedback({ wav, referenceText, transcript = '', unsureWords = [], languageFull, modelId, key, fetchImpl, signal }) {
  return askForFeedback({
    wav,
    systemPrompt: SYSTEM_PROMPT,
    intro: feedbackIntro({ languageFull, reference: `Sentence to say: ${referenceText}`, transcript, unsureWords }),
    modelId,
    key,
    fetchImpl,
    signal,
  });
}

/**
 * Sends a whole-fragment reading and the text the learner read to an audio-input model.
 * A reading takes longer to listen to, so its request may take longer too.
 */
function requestReadingFeedback({ wav, referenceText, transcript = '', unsureWords = [], languageFull, modelId, key, fetchImpl, signal }) {
  return askForFeedback({
    wav,
    systemPrompt: READING_SYSTEM_PROMPT,
    intro: feedbackIntro({ languageFull, reference: `Text the learner read aloud:\n${referenceText}`, transcript, unsureWords }),
    modelId,
    key,
    fetchImpl,
    signal,
    timeoutMs: 90_000,
    maxWords: READING_MAX_WORDS,
  });
}

module.exports = { requestPronunciationFeedback, requestReadingFeedback, parseFeedback, MAX_WORDS, READING_MAX_WORDS, FEEDBACK_PATH };
