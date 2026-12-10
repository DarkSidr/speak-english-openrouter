import { el } from './dom.js';
import { t } from './i18n.js';

const shown = value => (typeof value === 'number' && Number.isFinite(value) ? `${Math.round(value * 10) / 10}%` : '—');

/**
 * The result of one OpenPronounce check: scores, an unreliable-recording warning,
 * the local transcription, and the words the phone recogniser heard differently.
 */
export function renderLocalAssessment(parent, assessment) {
  const box = el('div', 'se-feedback-box se-local');
  box.append(el('p', 'se-label', t('Local pronunciation assessment (OpenPronounce)')));
  const scores = assessment.scores && typeof assessment.scores === 'object' ? assessment.scores : {};
  const chips = el('div', 'se-scores');
  chips.append(el('span', 'se-score', t('Overall {value}', { value: shown(assessment.score) })));
  for (const [key, label] of [['accuracy', 'Accuracy {value}'], ['fluency', 'Fluency {value}'], ['prosodic', 'Prosody {value}']]) {
    if (typeof scores[key] === 'number') chips.append(el('span', 'se-score', t(label, { value: shown(scores[key]) })));
  }
  box.append(chips);
  if (assessment.reliable === false) {
    box.append(el('p', 'se-warning', t('The recording did not match the text well enough; treat the scores as a hint.')));
    if (Array.isArray(assessment.reasons) && assessment.reasons.length > 0) box.append(el('p', 'se-muted', assessment.reasons.join(' ')));
  }
  if (typeof assessment.transcription === 'string' && assessment.transcription !== '') {
    box.append(el('p', 'se-muted', t('Local transcription: {text}', { text: assessment.transcription })));
  }
  if (Array.isArray(assessment.errors) && assessment.errors.length > 0) {
    box.append(el('p', 'se-label', t('What the local model heard')));
    const list = el('ul', 'se-word-list');
    for (const item of assessment.errors) {
      const expected = item.expected === '' ? '—' : item.expected;
      const heard = item.heard === '' ? '—' : item.heard;
      const line = item.missing
        ? t('{word}: not said', { word: item.word })
        : t('{word}: expected /{expected}/, heard /{heard}/', { word: item.word, expected, heard });
      list.append(el('li', '', line));
    }
    box.append(list);
  } else {
    box.append(el('p', 'se-muted', t('The local model found no word-level differences.')));
  }
  box.append(el('p', 'se-muted se-note', t('Scores from OpenPronounce on this computer: a model estimate, not a human rater.')));
  parent.replaceChildren(box);
}
