import { el, errorLine, lifetime } from './dom.js';
import { appendWithKey } from './labels.js';
import { listenableSentences, sample } from './exercise-picks.js';
import { createSentencePlayer, playOrStop, SLOW_RATE } from './sentence-player.js';
import { mark, t } from './i18n.js';

const ROUND_SIZE = 10;
const FAST_RATE = 1.2;
const GAP_ADVICE = {
  sound: mark('The sound is what is missing: you know all these words, but spoken they do not sound the way you remember them. Listen a few more times with the text and find where the sounds change.'),
  pairing: mark('The pairing is what is missing: you have not learned this wording yet. Shadow the sentence again from the passage page, or click "Explain" during review.'),
};

/**
 * Optional exercise "listen once": each sentence is played a single time with no
 * text, and the learner says whether they understood. A sentence that was not
 * understood is sorted by what it lacks. Nothing here is scheduled.
 */
export function listenOnceScreen(app, root, signal) {
  const player = createSentencePlayer(app.call, signal);
  const tally = { understood: 0, sound: 0, pairing: 0, unsorted: 0 };
  let queue = [];
  let position = 0;
  let rate = 1;
  let stepScope = lifetime(signal);

  const header = el('div', 'se-header');
  app.ui.button(header, t('← Back'), () => app.go({ name: 'home' }), signal, { variant: 'ghost' });
  const progress = el('span', 'se-muted', t('Listen once'));
  header.append(progress);
  const body = el('div', 'se-card');
  root.append(header, body);
  const error = errorLine(root);

  /** Ends the previous step's buttons and returns the signal for the next step's. */
  function newStep() {
    stepScope.abort();
    stepScope = lifetime(signal);
    return stepScope.signal;
  }

  /** Logs the result so far. A failed log is shown but does not hold up the exercise. */
  async function record(item, understood, gap) {
    try {
      const state = await app.call('record-listen', { attemptId: item.attemptId, sentenceId: item.sentence.id, understood, gap, rate });
      if (!signal.aborted) app.setState(state);
    } catch (cause) {
      if (!signal.aborted) error.show(cause);
    }
  }

  function advance() {
    position += 1;
    playNext();
  }

  /** The text of the sentence, once the single hearing is over. Returns the row for this step's buttons. */
  function reveal(item, ...notes) {
    const spoken = el('p', 'se-target se-target-large');
    appendWithKey(spoken, item.sentence.target, item.sentence.keyExpression);
    const actions = el('div', 'se-actions');
    body.replaceChildren(spoken, el('p', 'se-native', item.sentence.native), ...notes, actions);
    return actions;
  }

  function showAdvice(item, gap) {
    const scope = newStep();
    tally.unsorted -= 1;
    tally[gap] += 1;
    void record(item, false, gap);
    const actions = reveal(item, el('p', '', t(GAP_ADVICE[gap])));
    const replay = () => player.play(item.sentence.id).catch(error.show);
    app.ui.button(actions, t('▶ Play again'), replay, scope);
    app.keys.bind('reference', { run: playOrStop(player, replay), label: t('Play again') }, scope);
    app.ui.button(actions, t('▶ Slow ({rate}×)', { rate: SLOW_RATE }), () => player.play(item.sentence.id, { rate: SLOW_RATE }).catch(error.show), scope, { key: 'slow' });
    app.ui.button(actions, t('Next →'), advance, scope, { variant: 'default', key: 'next' });
  }

  function askGap(item, wasCountedUnderstood) {
    const scope = newStep();
    if (wasCountedUnderstood) tally.understood -= 1;
    tally.unsorted += 1;
    void record(item, false, null);
    const actions = reveal(item, el('p', '', t('Now that you see the text:')));
    app.ui.button(actions, t('Clear at a glance, I know every word'), () => showAdvice(item, 'sound'), scope, { key: 'no' });
    app.ui.button(actions, t('Still don\'t understand'), () => showAdvice(item, 'pairing'), scope, { key: 'yes' });
  }

  function confirmUnderstood(item) {
    const scope = newStep();
    tally.understood += 1;
    void record(item, true, null);
    const actions = reveal(item);
    app.ui.button(actions, t('Next →'), advance, scope, { variant: 'default', key: 'next' });
    app.ui.button(actions, t('Actually I didn\'t understand'), () => askGap(item, true), scope, { variant: 'ghost', key: 'no' });
  }

  function askUnderstood(item) {
    const scope = newStep();
    const actions = el('div', 'se-actions');
    body.replaceChildren(el('p', 'se-cue', t('That was it.')), el('p', 'se-muted', t('No replay.')), actions);
    app.ui.button(actions, t('Didn\'t understand'), () => askGap(item, false), scope, { key: 'no' });
    app.ui.button(actions, t('Understood'), () => confirmUnderstood(item), scope, { variant: 'default', key: 'yes' });
  }

  async function playNext() {
    error.clear();
    if (position >= queue.length) { showSummary(); return; }
    const scope = newStep();
    const item = queue[position];
    progress.textContent = t('Listen once · sentence {position}/{total}', { position: position + 1, total: queue.length });
    body.replaceChildren(el('p', 'se-cue', t('Playing…')), el('p', 'se-muted', t('Played once, with no text.')));
    let played = false;
    try {
      played = await player.play(item.sentence.id, { rate });
    } catch (cause) {
      if (!scope.aborted) error.show(cause);
    }
    if (scope.aborted) return;
    if (played) { askUnderstood(item); return; }
    const actions = el('div', 'se-actions');
    body.replaceChildren(el('p', '', t('This sentence could not be played.')), actions);
    app.ui.button(actions, t('Skip'), advance, scope, { key: 'next' });
  }

  function showSummary() {
    const scope = newStep();
    progress.textContent = t('Listen once');
    const missed = tally.sound + tally.pairing + tally.unsorted;
    const lines = [t('{total} sentences this round: {understood} understood, {missed} not understood.', { total: queue.length, understood: tally.understood, missed })];
    if (missed > 0) lines.push(t('Of those not understood: {sound} missing the sound, {pairing} missing the pairing.', { sound: tally.sound, pairing: tally.pairing }));
    const actions = el('div', 'se-actions');
    body.replaceChildren(...lines.map(line => el('p', '', line)), actions);
    app.ui.button(actions, t('Another round'), showIntro, scope);
    app.ui.button(actions, t('Back to home'), () => app.go({ name: 'home' }), scope, { variant: 'default', key: 'next' });
  }

  function showIntro() {
    const scope = newStep();
    const available = listenableSentences(app.state);
    const actions = el('div', 'se-actions');
    if (available.length === 0) {
      body.replaceChildren(el('p', '', t('No sentences with audio yet. Enter a passage first.')), actions);
      app.ui.button(actions, t('Back to home'), () => app.go({ name: 'home' }), scope, { variant: 'default' });
      return;
    }
    const fast = el('input');
    fast.type = 'checkbox';
    const fastLabel = el('label', 'se-radio');
    fastLabel.append(fast, t('Speed up to {rate}×', { rate: FAST_RATE }));
    body.replaceChildren(
      el('p', '', t('{count} sentences picked at random from {available} with audio.', { available: available.length, count: Math.min(ROUND_SIZE, available.length) })),
      el('p', 'se-muted', t('Each sentence is played once, with no text and no replay. Afterwards, say whether you understood it. You have shadowed all of these, so most are easy at the original speed; sped up, they are closer to how people really talk.')),
      fastLabel, actions,
    );
    app.ui.button(actions, t('Start'), () => {
      rate = fast.checked ? FAST_RATE : 1;
      queue = sample(available, ROUND_SIZE).map(item => ({ ...item, attemptId: crypto.randomUUID() }));
      position = 0;
      Object.assign(tally, { understood: 0, sound: 0, pairing: 0, unsorted: 0 });
      void playNext();
    }, scope, { variant: 'default', key: 'next' });
  }

  showIntro();
}
