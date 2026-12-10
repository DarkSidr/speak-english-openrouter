import { el } from './dom.js';
import { t } from './i18n.js';

const shown = value => (typeof value === 'number' && Number.isFinite(value) ? `${Math.round(value * 10) / 10}%` : '—');

/** The phone substitutions that repeat across the flagged words, most frequent first. */
export function localSummaryLine(assessment) {
  const score = typeof assessment.score === 'number' ? `${Math.round(assessment.score * 10) / 10}%` : '—';
  if (assessment.mode === 'free') {
    if (assessment.reliable === false) return t('Local {score} · too short to score', { score });
    const unclear = Array.isArray(assessment.unclearWords) ? assessment.unclearWords.length : 0;
    return unclear > 0 ? t('Local {score} · {count} unclear words', { score, count: unclear }) : t('Local {score}', { score });
  }
  const errors = Array.isArray(assessment.errors) ? assessment.errors : [];
  const words = Array.isArray(assessment.words) ? assessment.words : [];
  const flagged = typeof assessment.flagged === 'number' ? assessment.flagged : errors.length;
  return words.length > 0
    ? t('Local {score} · {flagged}/{total} words need work', { score, flagged, total: words.length })
    : t('Local {score} · {flagged} words need work', { score, flagged });
}

/** One result for a whole conversation: average the turn scores, keep every error and phone pattern. */
export function aggregateLocal(assessments) {
  // A very short turn is marked unreliable; it should not drag the average down.
  const usable = assessments.filter(assessment => assessment.reliable !== false);
  const used = usable.length > 0 ? usable : assessments;
  const totals = {};
  const counts = {};
  const errors = [];
  const unclear = [];
  let score = 0;
  let scored = 0;
  let free = false;
  for (const assessment of used) {
    if (assessment.mode === 'free') free = true;
    if (typeof assessment.score === 'number') { score += assessment.score; scored += 1; }
    for (const [key, value] of Object.entries(assessment.scores ?? {})) {
      if (typeof value !== 'number') continue;
      totals[key] = (totals[key] ?? 0) + value;
      counts[key] = (counts[key] ?? 0) + 1;
    }
    if (Array.isArray(assessment.errors)) errors.push(...assessment.errors);
    if (Array.isArray(assessment.unclearWords)) unclear.push(...assessment.unclearWords);
  }
  const scores = {};
  for (const [key, total] of Object.entries(totals)) scores[key] = total / counts[key];
  return {
    mode: free ? 'free' : 'read',
    score: scored > 0 ? score / scored : null,
    scores,
    reliable: usable.length === assessments.length,
    reasons: [],
    transcription: '',
    flagged: errors.length,
    words: [],
    errors,
    unclearWords: [...new Set(unclear)],
    turns: assessments.length,
    reliableTurns: usable.length,
    unreliableTurns: assessments.length - usable.length,
  };
}

export function phonePatterns(assessment) {
  const counts = new Map();
  for (const error of Array.isArray(assessment.errors) ? assessment.errors : []) {
    for (const phone of Array.isArray(error.phones) ? error.phones : []) {
      const expected = typeof phone.expected === 'string' ? phone.expected : '';
      const heard = typeof phone.heard === 'string' && phone.heard !== '' ? phone.heard : '∅';
      if (expected === '' || expected === phone.heard) continue;
      const key = `${expected} → ${heard}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
}

/**
 * The result of one OpenPronounce check: scores, an unreliable-recording warning,
 * the local transcription, and the words the phone recogniser heard differently.
 */
export function renderLocalAssessment(parent, assessment, { showTranscription = true } = {}) {
  const box = el('div', 'se-feedback-box se-local');
  box.append(el('p', 'se-label', t('Local pronunciation assessment (OpenPronounce)')));
  const scores = assessment.scores && typeof assessment.scores === 'object' ? assessment.scores : {};
  const chips = el('div', 'se-scores');
  chips.append(el('span', 'se-score', t('Overall {value}', { value: shown(assessment.score) })));
  for (const [key, label] of [['accuracy', 'Accuracy {value}'], ['fluency', 'Fluency {value}'], ['prosodic', 'Prosody {value}']]) {
    if (typeof scores[key] === 'number') chips.append(el('span', 'se-score', t(label, { value: shown(scores[key]) })));
  }
  box.append(chips);
  if (assessment.mode === 'free') {
    if (typeof assessment.turns === 'number' && assessment.turns > 0) {
      if (assessment.reliableTurns === 0) {
        box.append(el('p', 'se-warning', t('None of the {count} turns had enough clear speech to score. Speak in longer sentences and try again.', { count: assessment.turns })));
      } else if (assessment.unreliableTurns > 0) {
        box.append(el('p', 'se-muted', t('{unreliable} of {total} turns were too short to score; the average uses the other {reliable}.', { unreliable: assessment.unreliableTurns, total: assessment.turns, reliable: assessment.reliableTurns })));
      }
    } else if (assessment.reliable === false) {
      box.append(el('p', 'se-warning', t('There was too little clear speech to score this take; treat the scores as a hint.')));
      if (Array.isArray(assessment.reasons) && assessment.reasons.length > 0) box.append(el('p', 'se-muted', assessment.reasons.join(' ')));
    }
    if (showTranscription && typeof assessment.transcription === 'string' && assessment.transcription !== '') {
      box.append(el('p', 'se-muted', t('Local transcription: {text}', { text: assessment.transcription })));
    }
    const freeWords = Array.isArray(assessment.words) ? assessment.words : [];
    const unclear = Array.isArray(assessment.unclearWords) ? assessment.unclearWords : [];
    if (typeof assessment.duration === 'number') {
      const stats = [t('Audio {seconds} s', { seconds: assessment.duration })];
      if (typeof assessment.speechDuration === 'number') stats.push(t('speech {seconds} s', { seconds: assessment.speechDuration }));
      if (typeof assessment.speechDuration === 'number' && assessment.speechDuration > 0 && freeWords.length > 0) {
        stats.push(t('about {rate} words/min', { rate: Math.round((freeWords.length / assessment.speechDuration) * 60) }));
      }
      box.append(el('p', 'se-muted', stats.join(' · ')));
    }
    if (freeWords.length > 0) {
      box.append(el('p', 'se-label', t('{unclear} of {total} words unclear', { unclear: unclear.length, total: freeWords.length })));
      const grid = el('p', 'se-local-words');
      for (const word of freeWords) {
        const span = el('span', `se-local-word${word.unclear ? ' se-local-flagged' : ''}`, word.word);
        if (typeof word.confidence === 'number') span.title = t('{value}% unclear', { value: Math.round(word.confidence * 100) });
        grid.append(span, ' ');
      }
      box.append(grid);
    }
    if (unclear.length > 0) {
      box.append(el('p', 'se-label', t('Unclear words')));
      const confidence = new Map(freeWords.map(word => [String(word.word).toLowerCase(), word.confidence]));
      const list = el('ul', 'se-word-list');
      for (const word of unclear) {
        const value = confidence.get(String(word).toLowerCase());
        list.append(el('li', '', typeof value === 'number' ? t('{word} ({value}% unclear)', { word, value: Math.round(value * 100) }) : String(word)));
      }
      box.append(list);
    }
    box.append(el('p', 'se-muted se-note', t('Free-speech scores from OpenPronounce on this computer: a model estimate, not a human rater.')));
    parent.replaceChildren(box);
    return;
  }
  if (assessment.reliable === false) {
    box.append(el('p', 'se-warning', t('The recording did not match the text well enough; treat the scores as a hint.')));
    if (Array.isArray(assessment.reasons) && assessment.reasons.length > 0) box.append(el('p', 'se-muted', assessment.reasons.join(' ')));
  }
  if (typeof assessment.transcription === 'string' && assessment.transcription !== '') {
    box.append(el('p', 'se-muted', t('Local transcription: {text}', { text: assessment.transcription })));
  }
  const words = Array.isArray(assessment.words) ? assessment.words : [];
  const errors = Array.isArray(assessment.errors) ? assessment.errors : [];
  const flagged = typeof assessment.flagged === 'number' ? assessment.flagged : errors.length;
  if (words.length > 0) {
    box.append(el('p', 'se-label', t('{flagged} of {total} words need work', { flagged, total: words.length })));
    const grid = el('p', 'se-local-words');
    for (const word of words) {
      const span = el('span', `se-local-word${word.mispronounced ? ' se-local-flagged' : ''}`, word.word);
      if (typeof word.expected === 'string' || typeof word.heard === 'string') {
        span.title = t('Expected /{expected}/, heard /{heard}/', { expected: word.expected || '—', heard: word.heard || '—' });
      }
      grid.append(span, ' ');
    }
    box.append(grid);
  }
  const patterns = phonePatterns(assessment);
  if (patterns.length > 0) {
    box.append(el('p', 'se-label', t('Sounds to work on')));
    const list = el('ul', 'se-word-list');
    for (const [pair, count] of patterns) list.append(el('li', '', t('/{pair}/ · {count}×', { pair, count })));
    box.append(list);
  }
  if (errors.length > 0) {
    box.append(el('p', 'se-label', t('What the local model heard')));
    const list = el('ul', 'se-word-list');
    for (const item of errors) {
      const expected = item.expected === '' ? '—' : item.expected;
      const heard = item.heard === '' ? '—' : item.heard;
      const sure = typeof item.confidence === 'number' ? t(' ({value}% sure)', { value: Math.round(item.confidence * 100) }) : '';
      const line = item.missing
        ? t('{word}: not said{confidence}', { word: item.word, confidence: sure })
        : t('{word}: expected /{expected}/, heard /{heard}/{confidence}', { word: item.word, expected, heard, confidence: sure });
      list.append(el('li', '', line));
    }
    box.append(list);
  } else {
    box.append(el('p', 'se-muted', t('The local model found no word-level differences.')));
  }
  box.append(el('p', 'se-muted se-note', t('Scores from OpenPronounce on this computer: a model estimate, not a human rater.')));
  parent.replaceChildren(box);
}
