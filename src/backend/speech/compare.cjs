'use strict';

// Deterministic comparison of what the learner said with the reference sentence.
//
// Speech-to-text does not measure pronunciation: it only reports the words it
// heard. This module therefore says "heard differently", "not in the
// transcript" or "extra", never "mispronounced". The result is a text match,
// not a phonetic score.

// Punctuation is compared away; apostrophes are removed so that "I'll" and
// "ill" are the same word. A hyphen inside a word is removed with the rest of
// the punctuation, so "well-known" is compared as one word ("wellknown") and
// will not match a transcript that writes it as two words: this known limit is
// documented in the README.
const APOSTROPHES = /['\u2018\u2019\u02bc\u0060\u00b4]/gu;
const NOT_WORD = /[^\p{L}\p{M}\p{N}]+/gu;
const WORD_CHAR = /[\p{L}\p{M}\p{N}]/u;
const LETTER_OR_NUMBER = /[\p{L}\p{N}]/u;
// Below this, the transcriber's own confidence is low enough to mark the word as a hint.
const LOW_CONFIDENCE = 0.6;

// Transcription services often write a spoken number as a digit ("at seven" -> "at 7").
// Treat the two forms as the same word; the displayed text stays as written.
const NUMBER_WORDS = new Map([
  ['zero', 0], ['one', 1], ['two', 2], ['three', 3], ['four', 4], ['five', 5],
  ['six', 6], ['seven', 7], ['eight', 8], ['nine', 9], ['ten', 10],
  ['eleven', 11], ['twelve', 12], ['thirteen', 13], ['fourteen', 14], ['fifteen', 15],
  ['sixteen', 16], ['seventeen', 17], ['eighteen', 18], ['nineteen', 19],
  ['twenty', 20], ['thirty', 30], ['forty', 40], ['fifty', 50],
  ['sixty', 60], ['seventy', 70], ['eighty', 80], ['ninety', 90],
  ['hundred', 100], ['thousand', 1000],
]);
const TENS = '(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)';
const UNITS = '(one|two|three|four|five|six|seven|eight|nine)';
const TENS_AND_UNITS = new RegExp(`^${TENS}${UNITS}$`);

/** The numeric value of a normalised token, or null when it is not a number. */
function numberValue(norm) {
  if (/^\d{1,15}$/.test(norm)) return Number(norm);
  if (NUMBER_WORDS.has(norm)) return NUMBER_WORDS.get(norm);
  const compound = TENS_AND_UNITS.exec(norm);
  if (compound) return NUMBER_WORDS.get(compound[1]) + NUMBER_WORDS.get(compound[2]);
  return null;
}

/** The form of one word or character used for alignment: NFKC, lower-case, no punctuation. */
function normalizePiece(piece) {
  const norm = piece
    .normalize('NFKC')
    .toLowerCase()
    .replace(APOSTROPHES, '')
    .replace(NOT_WORD, '');
  const number = numberValue(norm);
  return number === null ? norm : `#${number}`;
}

/**
 * A text as tokens ready for alignment. Each token keeps the spelling to show
 * (`text`) and the normalised form to compare (`norm`).
 *
 * Languages written with spaces are split on whitespace; a piece that is only
 * punctuation is attached to the word before it, so the sentence still reads
 * the way it was written. Languages written without spaces are aligned one
 * letter or number at a time, because applying English word tokenisation to
 * them would compare whole sentences as single words.
 */
function tokenize(text, spaced) {
  const source = typeof text === 'string' ? text.normalize('NFKC') : '';
  const tokens = [];
  const attach = piece => {
    if (tokens.length > 0) tokens[tokens.length - 1].text += piece;
  };
  if (spaced) {
    for (const piece of source.split(/\s+/)) {
      if (piece === '') continue;
      const norm = normalizePiece(piece);
      if (norm === '') { attach(piece); continue; }
      tokens.push({ text: piece, norm });
    }
    return tokens;
  }
  for (const piece of source) {
    if (LETTER_OR_NUMBER.test(piece)) {
      tokens.push({ text: piece, norm: normalizePiece(piece) });
    } else if (WORD_CHAR.test(piece) || piece === '\u200d') {
      // A combining mark belongs to the letter before it.
      attach(piece);
    } else {
      attach(piece);
    }
  }
  return tokens.filter(token => token.norm !== '');
}

/**
 * The transcript split into tokens with the provider's per-word confidence
 * attached. The timestamps are not used here, only the confidence that says how
 * sure the recognizer was; a missing confidence stays null.
 */
function tokenizeWords(words, spaced) {
  const tokens = [];
  for (const item of words) {
    const confidence = typeof item.confidence === 'number' && Number.isFinite(item.confidence) ? item.confidence : null;
    for (const token of tokenize(item.word, spaced)) tokens.push({ ...token, confidence });
  }
  return tokens;
}

/**
 * Levenshtein alignment with an explicit path. Returns operations in reading
 * order: { op: 'same' | 'replace' | 'delete' | 'insert', a, b } where `a` is an
 * index into the reference tokens and `b` into the transcript tokens.
 *
 * Ties prefer a replacement over an omission plus an addition, which keeps
 * "said it differently" as one change instead of two.
 */
function align(reference, transcript) {
  const rows = reference.length;
  const columns = transcript.length;
  const cost = Array.from({ length: rows + 1 }, () => new Array(columns + 1).fill(0));
  for (let row = 0; row <= rows; row += 1) cost[row][0] = row;
  for (let column = 0; column <= columns; column += 1) cost[0][column] = column;
  for (let row = 1; row <= rows; row += 1) {
    for (let column = 1; column <= columns; column += 1) {
      const substitute = cost[row - 1][column - 1] + (reference[row - 1] === transcript[column - 1] ? 0 : 1);
      const remove = cost[row - 1][column] + 1;
      const add = cost[row][column - 1] + 1;
      cost[row][column] = Math.min(substitute, remove, add);
    }
  }
  const operations = [];
  let row = rows;
  let column = columns;
  while (row > 0 || column > 0) {
    if (row > 0 && column > 0 && reference[row - 1] === transcript[column - 1] && cost[row][column] === cost[row - 1][column - 1]) {
      operations.push({ op: 'same', a: row - 1, b: column - 1 });
      row -= 1;
      column -= 1;
    } else if (row > 0 && column > 0 && cost[row][column] === cost[row - 1][column - 1] + 1) {
      operations.push({ op: 'replace', a: row - 1, b: column - 1 });
      row -= 1;
      column -= 1;
    } else if (row > 0 && cost[row][column] === cost[row - 1][column] + 1) {
      operations.push({ op: 'delete', a: row - 1 });
      row -= 1;
    } else {
      operations.push({ op: 'insert', b: column - 1 });
      column -= 1;
    }
  }
  return operations.reverse();
}

const STATUS = { same: 'same', replace: 'replaced', delete: 'missing', insert: 'extra' };

/**
 * Compares `recognizedText` with `referenceText`. `spaced` says whether the
 * language separates words with spaces.
 *
 * Returns:
 *   words       what to show, in reading order, each { text, status, heard? }
 *               with status 'same', 'replaced', 'missing' or 'extra'
 *   counts      how many of each
 *   wordCount   tokens in the reference (characters for unspaced languages)
 *   wer         (replaced + missing + extra) / wordCount, or null without a reference
 *   matchRate   same / wordCount, or null without a reference
 *
 * WER may exceed 1 (insertions count) and is a transcript match metric, not a
 * pronunciation score.
 */
function compareTranscript(referenceText, recognizedText, { spaced = true, words: recognizedWords = null } = {}) {
  const reference = tokenize(referenceText, spaced);
  const usableWords = Array.isArray(recognizedWords)
    ? recognizedWords.filter(item => item !== null && typeof item === 'object' && typeof item.word === 'string' && item.word.trim() !== '')
    : [];
  // Use the provider's word list only when it actually carries confidence: otherwise
  // its tokenisation may differ from the transcript the learner sees, for no gain.
  const transcript = usableWords.some(item => typeof item.confidence === 'number')
    ? tokenizeWords(usableWords, spaced)
    : tokenize(recognizedText, spaced);
  const words = [];
  const counts = { same: 0, replaced: 0, missing: 0, extra: 0 };
  const heardWord = (text, status, heard, confidence) => {
    const word = { text, status, heard };
    if (typeof confidence !== 'number') return word;
    word.confidence = confidence;
    if (status === 'same' && confidence < LOW_CONFIDENCE) word.unsure = true;
    return word;
  };
  for (const operation of align(reference.map(token => token.norm), transcript.map(token => token.norm))) {
    const status = STATUS[operation.op];
    counts[status] += 1;
    if (status === 'extra') {
      words.push(heardWord(transcript[operation.b].text, status, transcript[operation.b].text, transcript[operation.b].confidence));
    } else if (status === 'same') {
      words.push(heardWord(reference[operation.a].text, status, transcript[operation.b].text, transcript[operation.b].confidence));
    } else if (status === 'replaced') {
      words.push(heardWord(reference[operation.a].text, status, transcript[operation.b].text, transcript[operation.b].confidence));
    } else {
      words.push({ text: reference[operation.a].text, status });
    }
  }
  const wordCount = reference.length;
  const edits = counts.replaced + counts.missing + counts.extra;
  return {
    kind: 'transcript-comparison',
    referenceText: typeof referenceText === 'string' ? referenceText.trim() : '',
    recognizedText: typeof recognizedText === 'string' ? recognizedText.trim() : '',
    words,
    counts,
    wordCount,
    wer: wordCount === 0 ? null : edits / wordCount,
    matchRate: wordCount === 0 ? null : counts.same / wordCount,
    confidenceAvailable: transcript.some(token => typeof token.confidence === 'number'),
  };
}

module.exports = { compareTranscript, tokenize, tokenizeWords, align, normalizePiece, LOW_CONFIDENCE };
