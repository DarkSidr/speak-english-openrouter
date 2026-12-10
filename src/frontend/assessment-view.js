import { el } from './dom.js';
import { markWords, matchLine } from './word-marking.js';
import { mark, t } from './i18n.js';
import { LANGUAGES } from './languages.js';

const STATUS_TITLES = { good: '', wrong: mark('Heard as a different word'), missed: mark('Not in the transcript'), extra: mark('Extra word in the transcript'), unsure: mark('The transcriber was unsure of this word') };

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
    if (word.heard !== null && word.status !== 'good' && word.heard !== word.text) span.title = `${span.title}${span.title ? ' · ' : ''}${t('Heard as: {heard}', { heard: word.heard })}`;
    sentence.append(span, LANGUAGES[language]?.spaced === false ? '' : ' ');
  }
  parent.replaceChildren(sentence, el('p', 'se-muted', matchLine(comparison)));
  if (typeof comparison?.recognizedText === 'string' && comparison.recognizedText !== '') {
    parent.append(el('p', 'se-muted', t('Transcript: {text}', { text: comparison.recognizedText })));
  }
  if (comparison?.words?.some(word => word.unsure)) {
    parent.append(el('p', 'se-muted se-note', t('A dotted underline means the transcriber was unsure of the word. It is a hint, not a pronunciation score.')));
  }
  if (comparison?.confidenceAvailable === false) {
    parent.append(el('p', 'se-muted se-note', t('This transcription model does not report word confidence. A model that does, such as Azure LLM Speech, lets the plugin flag uncertain words.')));
  }
  parent.append(el('p', 'se-muted se-note', t('This compares the transcript with the reference text. Pronunciation, phonemes and prosody are not measured.')));
}
