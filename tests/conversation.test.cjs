'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { conversationSystemPrompt, conversationUserPrompt, sanitizeTurns, parseConversationReply } = require('../src/backend/conversation.cjs');

test('the conversation prompt names the target variety, the native language and the CEFR level', () => {
  const prompt = conversationSystemPrompt({ nativeLanguage: 'ru-RU', targetLanguage: 'en-US', level: 'B1' });
  assert.match(prompt, /American English/);
  assert.match(prompt, /Russian/);
  assert.match(prompt, /CEFR level is B1/);
  assert.match(prompt, /"reply"/);
  assert.match(prompt, /"corrections"/);
});

test('the history and the latest transcript share one user message', () => {
  const prompt = conversationUserPrompt({ turns: [{ role: 'user', text: 'Hello' }, { role: 'assistant', text: 'Hi! How are you?' }], transcript: 'I am fine.' });
  assert.equal(prompt, "Conversation so far:\nLearner: Hello\nPartner: Hi! How are you?\n\nLearner's latest spoken message (transcribed): I am fine.");
  assert.equal(conversationUserPrompt({ turns: [], transcript: 'Hello' }), "Learner's latest spoken message (transcribed): Hello");
});

test('the conversation history is bounded and cleaned', () => {
  const turns = sanitizeTurns([
    { role: 'user', text: '  Hello  ' },
    { role: 'system', text: 'ignored' },
    { role: 'assistant', text: 'Hi!' },
    null,
    { role: 'user', text: '' },
    ...Array.from({ length: 12 }, (_, index) => ({ role: index % 2 === 0 ? 'user' : 'assistant', text: `turn ${index}` })),
  ]);
  assert.equal(turns.length, 10);
  assert.deepEqual(turns.at(-1), { role: 'assistant', text: 'turn 11' });
  assert.deepEqual(sanitizeTurns('nope'), []);
});

test('a JSON conversation reply keeps at most two corrections with a reason', () => {
  const parsed = parseConversationReply(JSON.stringify({
    reply: 'Sounds good! What time works for you?',
    corrections: [
      { learner: 'I very like it', better: 'I really like it', why: 'really, not very' },
      { learner: 'He go home', better: 'He goes home', why: 'third person -s' },
      { learner: 'third', better: 'third', why: 'dropped beyond the limit' },
      { learner: 'empty', better: '', why: 'no better phrase is dropped' },
    ],
    tip: 'Try a full sentence next time.',
  }));
  assert.equal(parsed.reply, 'Sounds good! What time works for you?');
  assert.equal(parsed.corrections.length, 2);
  assert.deepEqual(parsed.corrections[0], { learner: 'I very like it', better: 'I really like it', why: 'really, not very' });
  assert.equal(parsed.tip, 'Try a full sentence next time.');
});

test('a plain-text reply still keeps the conversation going, without corrections', () => {
  const parsed = parseConversationReply('That sounds fun — what did you do next?');
  assert.equal(parsed.reply, 'That sounds fun — what did you do next?');
  assert.deepEqual(parsed.corrections, []);
  assert.equal(parsed.tip, '');
});

test('a reply with no usable text or JSON is refused', () => {
  assert.throws(() => parseConversationReply(''), /expected format/);
  assert.throws(() => parseConversationReply('{"reply": ""}'), /expected format/);
});
