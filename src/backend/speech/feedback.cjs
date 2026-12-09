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
const ISSUES = new Set(['vowel', 'consonant', 'stress', 'linking', 'word']);

// English on purpose: this prompt addresses the audio model, not the learner. The numbers
// are the model's estimates from listening; the UI labels them as such, never as a score.
const SYSTEM_PROMPT = `You are a pronunciation coach for a learner of the target language and variety given by the user.
You receive one short recording and the sentence the learner was asked to say. Listen to the recording, then reply with one JSON object and nothing else:
{"accuracy": 0, "fluency": 0, "completeness": 0, "summary": "...", "words": [{"word": "...", "heardAs": "...", "issue": "...", "tip": "..."}]}
Rules:
- accuracy (0-100): how closely the sounds matched the sentence.
- fluency (0-100): pace, pausing and rhythm.
- completeness (0-100): how much of the sentence was actually spoken.
- These are your estimates from listening, not calibrated measurements. Be conservative and consistent; do not invent precision.
- words: at most 5 words worth working on. "issue" is one of "vowel", "consonant", "stress", "linking", "word". "heardAs" is what you heard instead (empty string when unsure). "tip" is one short actionable instruction.
- summary: one or two encouraging, concrete sentences in the target language.
- If the recording is clear, send an empty "words" array.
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

function parseWords(value) {
  if (!Array.isArray(value)) return [];
  return value.map(item => {
    if (!isRecord(item)) return null;
    const word = cleanText(item.word).slice(0, 60);
    if (word === '') return null;
    const issue = ISSUES.has(item.issue) ? item.issue : 'word';
    return {
      word,
      heardAs: cleanText(item.heardAs).slice(0, 60),
      issue,
      tip: cleanText(item.tip).slice(0, 200),
    };
  }).filter(Boolean).slice(0, MAX_WORDS);
}

/**
 * Reads the audio model's answer into { accuracy, fluency, completeness, summary, words }.
 * Throws a SpeechError when the reply is not usable feedback.
 */
function parseFeedback(body) {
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
    words: parseWords(reply.words),
  };
}

/** Sends one recording and its reference sentence to an audio-input model and reads its feedback. */
async function requestPronunciationFeedback({ wav, referenceText, languageFull, modelId, key, fetchImpl, signal }) {
  const body = {
    model: modelId,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      {
        role: 'user',
        content: [
          { type: 'text', text: `Target language and variety: ${languageFull}.\nSentence to say: ${referenceText}` },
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
    timeoutMs: FEEDBACK_TIMEOUT_MS,
    read: readJson,
  });
  return { ...parseFeedback(answer), modelId, usage: isRecord(answer?.usage) ? answer.usage : null };
}

module.exports = { requestPronunciationFeedback, parseFeedback, MAX_WORDS, FEEDBACK_PATH };
