import { t } from './i18n.js';

// The backend's transcript comparison uses 'same', 'replaced', 'missing' and
// 'extra'; the screen uses the class names its stylesheets already have. It is
// a text match, not a pronunciation judgement.
const STATUS_BY_COMPARISON = { same: 'good', replaced: 'wrong', missing: 'missed', extra: 'extra' };
const EDGE_PUNCTUATION = /^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu;

/** A word without the punctuation around it. Marks that belong to its letters stay. */
export const bareWord = text => text.replace(EDGE_PUNCTUATION, '');

/**
 * Turns one transcript comparison into what the learner sees: each word as
 * 'good' (in the transcript), 'wrong' (the transcript heard another word),
 * 'missed' (not in the transcript) or 'extra' (only in the transcript).
 */
export function markWords(comparison) {
  const words = Array.isArray(comparison?.words) ? comparison.words : [];
  return words.map(word => ({
    text: String(word.text ?? ''),
    status: word.status === 'same' && word.unsure ? 'unsure' : STATUS_BY_COMPARISON[word.status] ?? 'wrong',
    heard: typeof word.heard === 'string' ? word.heard : null,
  }));
}

/** The transcript match in one line: a word-match percentage and WER, never a pronunciation score. */
export function matchLine(comparison) {
  if (comparison?.wer === null || comparison?.wer === undefined || !(comparison.wordCount > 0)) return t('There is no text to compare.');
  const percent = Math.round((comparison.matchRate ?? 0) * 100);
  const wer = Math.round(comparison.wer * 100) / 100;
  return t('Transcript word match {percent}% · WER {wer} ({same}/{total} words matched)', { percent, wer, same: comparison.counts?.same ?? 0, total: comparison.wordCount });
}
