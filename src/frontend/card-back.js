import { el, errorText } from './dom.js';
import { appendWithKey } from './labels.js';
import { blobToWav } from './recorder.js';
import { renderComparison } from './assessment-view.js';
import { playOrStop } from './sentence-player.js';
import { toBase64 } from './wav.js';
import { mark, t } from './i18n.js';

export const VERDICT_RULE = mark('It counts as said when the key expression is right and the meaning is complete. Different small words are fine; a different way of saying it counts as missed.');

/**
 * Transcribes the card's recording in the background and writes the word-by-word
 * comparison into the card's own slot. It only informs: the learner's own
 * verdict decides, and the card may be long gone when the comparison arrives.
 */
async function compare(env, card, kind) {
  const slot = card.comparison;
  try {
    const { wav } = await blobToWav(card.taken.blob);
    const { comparison, state } = await env.app.call('score-attempt', { attemptId: card.attemptId, sentenceId: card.sentence.id, kind, wavBase64: toBase64(wav) });
    if (env.signal.aborted) return;
    env.app.setState(state);
    renderComparison(slot, comparison, card.language);
  } catch (cause) {
    slot.replaceChildren(el('p', 'se-muted', t('No word-by-word comparison: {reason}', { reason: errorText(cause) })));
  }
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
      void compare(env, card, kind);
    }
    body.append(card.comparison);
  }
  env.app.ui.button(listen, t('Explain'), onExplain, scope, { variant: 'ghost', key: 'explain' });
  body.append(verdict);
  return verdict;
}
