import { mark, t } from './i18n.js';

/**
 * One language a learner can speak natively or practise, as the interface needs it.
 * name    its short name: English
 * region  what tells it apart from other entries of the same language, or null
 * spaced  false for scripts written without spaces between words
 * readBy  what a reading speed counts in this language: 'char' or 'word'
 */
const language = (name, region = null, { spaced = true, readBy = 'word' } = {}) => ({ name, region, spaced, readBy });
const UNSPACED = { spaced: false, readBy: 'char' };

// The same locales, in the same order, as the backend's list (a test compares the two).
export const LANGUAGES = {
  'ar-EG': language(mark('Arabic'), mark('Egypt')),
  'ar-SA': language(mark('Arabic'), mark('Saudi Arabia')),
  'ca-ES': language(mark('Catalan')),
  'zh-HK': language(mark('Cantonese'), mark('Hong Kong, Traditional'), UNSPACED),
  'zh-CN': language(mark('Chinese'), mark('Mandarin, Simplified'), UNSPACED),
  'zh-TW': language(mark('Chinese'), mark('Taiwan, Traditional'), UNSPACED),
  'da-DK': language(mark('Danish')),
  'nl-NL': language(mark('Dutch')),
  'en-AU': language(mark('English'), mark('Australia')),
  'en-CA': language(mark('English'), mark('Canada')),
  'en-IN': language(mark('English'), mark('India')),
  'en-GB': language(mark('English'), mark('United Kingdom')),
  'en-US': language(mark('English'), mark('United States')),
  'fi-FI': language(mark('Finnish')),
  'fr-CA': language(mark('French'), mark('Canada')),
  'fr-FR': language(mark('French'), mark('France')),
  'de-DE': language(mark('German')),
  'hi-IN': language(mark('Hindi')),
  'it-IT': language(mark('Italian')),
  'ja-JP': language(mark('Japanese'), null, UNSPACED),
  'ko-KR': language(mark('Korean'), null, { readBy: 'char' }),
  'ms-MY': language(mark('Malay')),
  'nb-NO': language(mark('Norwegian')),
  'pl-PL': language(mark('Polish')),
  'pt-BR': language(mark('Portuguese'), mark('Brazil')),
  'pt-PT': language(mark('Portuguese'), mark('Portugal')),
  'ru-RU': language(mark('Russian')),
  'es-MX': language(mark('Spanish'), mark('Mexico')),
  'es-ES': language(mark('Spanish'), mark('Spain')),
  'sv-SE': language(mark('Swedish')),
  'ta-IN': language(mark('Tamil')),
  'th-TH': language(mark('Thai'), null, UNSPACED),
  'vi-VN': language(mark('Vietnamese')),
};

export const LANGUAGE_CODES = Object.keys(LANGUAGES);
// What a learner reads per second in their own language, by what the speed counts.
export const DEFAULT_READING_SPEED = { char: 5, word: 3 };

/** The short name of a language, for labels: English. */
export const languageName = code => t(LANGUAGES[code].name);

/** The full name of a language, for choosing one: English (United States). */
export function languageLabel(code) {
  const { name, region } = LANGUAGES[code];
  return region ? t('{language} ({region})', { language: t(name), region: t(region) }) : t(name);
}

/** The dropdown options for choosing a language. */
export const languageOptions = () => LANGUAGE_CODES.map(value => ({ value, label: languageLabel(value) }));

/** How much there is to read in `text`: letters and digits, or words, by what a reading speed counts in its language. */
export function readingLength(text, code) {
  if (LANGUAGES[code].readBy === 'char') return [...text].filter(char => /[\p{L}\p{N}]/u.test(char)).length;
  return text.trim() === '' ? 0 : text.trim().split(/\s+/).length;
}
