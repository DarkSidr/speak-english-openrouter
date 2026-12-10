import { el, errorText } from './dom.js';
import { appendWithKey } from './labels.js';
import { blobToWav } from './recorder.js';
import { renderComparison } from './assessment-view.js';
import { renderLocalAssessment } from './local-assessment-view.js';
import { playOrStop } from './sentence-player.js';
import { toBase64 } from './wav.js';
import { mark, t } from './i18n.js';

export const VERDICT_RULE = mark('It counts as said when the key expression is right and the meaning is complete. Different small words are fine; a different way of saying it counts as missed.');

/**
 * Transcribes the card's recording in the background and writes the word-by-word
 * comparison into the card's own slot. It only informs: the learner's own
 * verdict decides, and the card may be long gone when the comparison arrives.
 */
async function compare(env, card, kind, scope) {
  const slot = card.comparison;
  let wavBase64 = null;
  try {
    const { wav } = await blobToWav(card.taken.blob);
    wavBase64 = toBase64(wav);
    const { comparison, state } = await env.app.call('score-attempt', { attemptId: card.attemptId, sentenceId: card.sentence.id, kind, wavBase64 });
    if (env.signal.aborted) return;
    env.app.setState(state);
    renderComparison(slot, comparison, card.language);
  } catch (cause) {
    slot.replaceChildren(el('p', 'se-muted', t('No word-by-word comparison: {reason}', { reason: errorText(cause) })));
  }
  if (wavBase64 !== null && !scope.aborted && !env.signal.aborted) void localBlock(env, card, scope, wavBase64);
}

/** A one-button or automatic OpenPronounce check for the card's take. */
function localBlock(env, card, scope, wavBase64) {
  if (!env.app.state.settings.localAssessment || !card.local) return;
  const run = async () => {
    card.local.replaceChildren(el('p', 'se-muted', t('Assessing with OpenPronounce…')));
    try {
      const { assessment } = await env.app.call('local-pronunciation-assessment', { text: card.sentence.target, language: card.language, wavBase64 });
      if (scope.aborted || env.signal.aborted) return;
      renderLocalAssessment(card.local, assessment);
    } catch (cause) {
      if (scope.aborted || env.signal.aborted) return;
      card.local.replaceChildren(el('p', 'se-muted', t('No local assessment: {reason}', { reason: errorText(cause) })));
    }
  };
  if (env.app.state.settings.autoLocalAssessment) { void run(); return; }
  env.app.ui.button(card.local, t('Assess locally (free)'), run, scope, { variant: 'ghost' });
}

/**
 * The answer side of a card, shared by first recall and review: the sentence to say with
 * its key expression in bold, the reference audio, the learner's own recording
 * with a word-by-word comparison, and the way into the explanation.
 *
 * `env` is { app, signal, player, ownTakes, error }. `card` is
 * { sentence, attemptId, taken } where `taken` is null when nothing was recorded.
 * Buttons live until `scope` aborts. Returns the row for the screen's own buttons.
 */
export function renderCardBack(env, body, scope, card, { kind, onExplain }) {
  const { sentence, taken } = card;
  const spoken = el('p', 'se-target se-target-large');
  appendWithKey(spoken, sentence.target, sentence.keyExpression);
  const listen = el('div', 'se-actions');
  const verdict = el('div', 'se-actions se-verdict');
  body.replaceChildren(el('p', 'se-native', sentence.native), spoken, listen);
  if (sentence.audio) {
    const playOriginal = () => env.player.play(sentence.id).catch(env.error.show);
    env.app.ui.button(listen, t('▶ Reference'), playOriginal, scope);
    env.app.keys.bind('reference', { run: playOrStop(env.player, playOriginal), label: t('Reference') }, scope);
  }
  if (taken) {
    env.app.ui.button(listen, t('▶ My recording'), () => env.ownTakes.play(taken.blob), scope, { key: 'mine' });
    if (!card.comparison) {
      card.comparison = el('div', 'se-result');
      card.comparison.append(el('p', 'se-muted', t('Comparing word by word…')));
      void compare(env, card, kind, scope);
    }
    if (!card.local) card.local = el('div', 'se-local');
    body.append(card.comparison, card.local);
  }
  env.app.ui.button(listen, t('Explain'), onExplain, scope, { variant: 'ghost', key: 'explain' });
  body.append(verdict);
  return verdict;
}
