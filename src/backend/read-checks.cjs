'use strict';

const { t } = require('./messages.cjs');

// A fragment of a textbook page fits easily; anything longer belongs in two checks.
const READ_CHECK_MAX_CHARS = 3000;
// Enough history to see a pattern, small enough to travel with every state.
const MAX_READ_CHECKS = 20;

const cleanText = value => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '');

/**
 * The text the learner is going to read. Whitespace is collapsed so that the
 * stored reference matches the transcript comparison, and an empty or very long
 * text is refused with a message for the user.
 */
function checkReadText(value) {
  const text = cleanText(value);
  if (text === '') throw new Error(t('Paste or type the text to read aloud first.'));
  if (text.length > READ_CHECK_MAX_CHARS) throw new Error(t('The text to read aloud is too long. Split it into several checks.'));
  return text;
}

/** The stored checks, newest first. Older stores have no list yet. */
const readChecksOf = state => (Array.isArray(state.readChecks) ? state.readChecks : []);

/** Adds one finished check and keeps only the most recent ones. */
function addReadCheck(state, record) {
  if (!Array.isArray(state.readChecks)) state.readChecks = [];
  state.readChecks.unshift(record);
  if (state.readChecks.length > MAX_READ_CHECKS) state.readChecks.length = MAX_READ_CHECKS;
  return record.id;
}

function clearReadChecks(state) {
  state.readChecks = [];
}

module.exports = { checkReadText, addReadCheck, readChecksOf, clearReadChecks, cleanText, READ_CHECK_MAX_CHARS, MAX_READ_CHECKS };
