import { el } from './dom.js';
import { markWords, matchLine } from './word-marking.js';
import { mark, t } from './i18n.js';
import { LANGUAGES } from './languages.js';

const STATUS_TITLES = { good: '', wrong: mark('转写成别的词'), missed: mark('转写里没有这个词'), extra: mark('转写里多出的词') };

/**
 * Shows one transcript comparison: the reference sentence with each word
 * marked, the transcript match, and the transcript itself. The plugin does not
 * measure pronunciation, phonemes or prosody, so no such score is shown.
 */
export function renderComparison(parent, comparison, language) {
  const words = markWords(comparison);
  const sentence = el('p', 'se-marked');
  for (const word of words) {
    const span = el('span', `se-word se-word-${word.status}`, word.text);
    if (STATUS_TITLES[word.status]) span.title = t(STATUS_TITLES[word.status]);
    if (word.heard !== null && word.status !== 'good' && word.heard !== word.text) span.title = `${span.title}${span.title ? ' · ' : ''}${t('听到的是：{heard}', { heard: word.heard })}`;
    sentence.append(span, LANGUAGES[language]?.spaced === false ? '' : ' ');
  }
  parent.replaceChildren(sentence, el('p', 'se-muted', matchLine(comparison)));
  if (typeof comparison?.recognizedText === 'string' && comparison.recognizedText !== '') {
    parent.append(el('p', 'se-muted', t('转写：{text}', { text: comparison.recognizedText })));
  }
  parent.append(el('p', 'se-muted se-note', t('这是转写文字和原文的比对，不测量发音、音素或韵律。')));
}
