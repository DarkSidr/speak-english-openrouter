'use strict';

const { extractJson, cleanText, badReply } = require('./model-reply.cjs');
const { LANGUAGES } = require('./languages.cjs');

const MAX_TURNS = 10;
const TURN_MAX_CHARS = 600;
const REPLY_MAX_CHARS = 800;
const MAX_CORRECTIONS = 2;
const CORRECTION_MAX_CHARS = 200;

/**
 * The prompt for one turn of the free conversation. English is addressed to the model;
 * the reply itself comes back in the target language, the correction reasons in the
 * learner's own language. Level is the CEFR level from the settings.
 */
function conversationSystemPrompt({ nativeLanguage, targetLanguage, level }) {
  const target = LANGUAGES[targetLanguage].full;
  const native = LANGUAGES[nativeLanguage].name;
  return `You are a friendly conversation partner helping a learner practise ${target}. The learner's own language is ${native}. Their CEFR level is ${level}.
You receive the conversation so far and the learner's latest spoken message (already transcribed). Stay in character as an everyday conversation partner. Reply in ${target} only: one to three short spoken sentences, natural and warm, ending with a question that keeps the conversation going. Never answer in ${native}.
Also check the learner's last message for mistakes that matter: grammar, word choice, or missing words. Reply with one JSON object and nothing else:
{"reply": "...", "corrections": [{"learner": "...", "better": "...", "why": "..."}], "tip": "..."}
Rules:
- "reply": your spoken reply, as described above.
- "corrections": at most two real corrections of the learner's last message. "learner" is the learner's phrase as written, "better" the corrected phrase, "why" one short reason in ${native}. Use an empty array when the message is already fine.
- "tip": one short helpful sentence in ${native}, or an empty string.
- Do not mention the transcript, the correction list or this format. Do not score the learner.`;
}

/**
 * The single user message for one turn: the bounded history as plain text plus the
 * latest transcript. Sending assistant turns as host messages would need full
 * AssistantMessage objects (api/provider/model/content/usage/stopReason); a plain
 * transcript avoids that and keeps the model's view of the dialogue identical.
 */
function conversationUserPrompt({ turns, transcript }) {
  const history = sanitizeTurns(turns).map(turn => `${turn.role === 'user' ? 'Learner' : 'Partner'}: ${turn.text}`);
  return [
    ...(history.length > 0 ? ['Conversation so far:', ...history, ''] : []),
    `Learner's latest spoken message (transcribed): ${transcript}`,
  ].join('\n');
}

/** Keeps a usable, bounded copy of the conversation history sent by the frontend. */
function sanitizeTurns(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter(item => item !== null && typeof item === 'object' && (item.role === 'user' || item.role === 'assistant') && typeof item.text === 'string')
    .map(item => ({ role: item.role, text: cleanText(item.text).slice(0, TURN_MAX_CHARS) }))
    .filter(item => item.text !== '')
    .slice(-MAX_TURNS);
}

/**
 * Reads the model's reply into { reply, corrections, tip }. A reply that is not JSON is
 * still usable as plain conversation text: it becomes the reply with no corrections, so
 * a model that forgets the format does not break the conversation.
 */
function parseConversationReply(text) {
  const full = cleanText(text);
  let parsed;
  try {
    parsed = extractJson(String(text ?? ''));
  } catch {
    if (full === '') throw badReply();
    return { reply: full.slice(0, REPLY_MAX_CHARS), corrections: [], tip: '' };
  }
  const reply = cleanText(parsed.reply).slice(0, REPLY_MAX_CHARS);
  if (reply === '') throw badReply();
  const corrections = (Array.isArray(parsed.corrections) ? parsed.corrections : [])
    .map(item => {
      if (item === null || typeof item !== 'object') return null;
      const better = cleanText(item.better).slice(0, CORRECTION_MAX_CHARS);
      if (better === '') return null;
      return {
        learner: cleanText(item.learner).slice(0, CORRECTION_MAX_CHARS),
        better,
        why: cleanText(item.why).slice(0, CORRECTION_MAX_CHARS),
      };
    })
    .filter(Boolean)
    .slice(0, MAX_CORRECTIONS);
  return { reply, corrections, tip: cleanText(parsed.tip).slice(0, CORRECTION_MAX_CHARS) };
}

module.exports = { conversationSystemPrompt, conversationUserPrompt, sanitizeTurns, parseConversationReply, MAX_TURNS };
