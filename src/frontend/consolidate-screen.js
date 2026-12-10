import { el, errorLine } from './dom.js';
import { appendWithKey } from './labels.js';
import { createSentencePlayer, playSentences } from './sentence-player.js';
import { REPEATS_WHEN_SLOW_TO_ADAPT, SPEED_LADDER, speedSteps } from './speed-run.js';
import { t } from './i18n.js';

const READS_ADVISED = 3;

function checkbox(parent, label, checked) {
  const wrap = el('label', 'se-radio');
  const input = el('input');
  input.type = 'checkbox';
  input.checked = checked;
  wrap.append(input, label);
  parent.append(wrap);
  return input;
}

/**
 * What follows understanding a passage and precedes shadowing: reading it aloud a few times with the
 * meaning in mind, then hearing it at rising and falling speeds. Both are counted, neither is scored.
 */
export function consolidateScreen(app, root, signal, { passageId }) {
  const findPassage = () => app.state.passages.find(item => item.id === passageId);
  if (!findPassage()) { app.go({ name: 'home' }); return; }
  const sentences = findPassage().sentences;
  const player = createSentencePlayer(app.call, signal);
  let running = false;
  const allHaveAudio = sentences.every(sentence => sentence.audio);

  const header = el('div', 'se-header');
  app.ui.button(header, t('← Back to passage'), () => app.go({ name: 'passage', passageId }), signal, { variant: 'ghost' });
  header.append(el('span', 'se-muted', t('Reading aloud and speed listening')));

  const reading = el('div', 'se-card');
  const readCount = el('p', 'se-muted');
  const readActions = el('div', 'se-actions');
  reading.append(el('h3', 'se-subtitle', t('Read aloud')), el('p', '', t('Read the text aloud. Keep the meaning in mind as you read; don\'t just pronounce the words. Click once after each read-through.')), readCount, readActions);

  const speed = el('div', 'se-card');
  const speedCount = el('p', 'se-muted');
  const speedActions = el('div', 'se-actions');
  const status = el('p', 'se-status');
  speed.append(el('h3', 'se-subtitle', t('Speed listening')), el('p', '', t('The whole passage plays at each of these speeds in turn: {ladder} (× normal). If you lose the thread, show the text and read along.', { ladder: SPEED_LADDER.join(' → ') })), speedCount, speedActions, status);

  const list = el('div', 'se-sentence-list');
  for (const sentence of sentences) {
    const text = el('div', 'se-sentence-text');
    const spoken = el('p', 'se-target');
    appendWithKey(spoken, sentence.target, sentence.keyExpression);
    text.append(spoken, el('p', 'se-native', sentence.native));
    list.append(text);
  }
  root.append(header, reading, speed);
  const error = errorLine(root);
  const textToggle = el('div', 'se-actions');
  root.append(textToggle, list);

  const showText = checkbox(textToggle, t('Show the text'), true);
  const applyTextToggle = () => { list.hidden = !showText.checked; };
  showText.addEventListener('change', applyTextToggle);

  function renderCounts() {
    const done = findPassage().consolidation ?? { readAloud: 0, speedRuns: 0 };
    readCount.textContent = t('Read aloud {count} times ({advised} advised)', { count: done.readAloud, advised: READS_ADVISED });
    speedCount.textContent = t('{count} runs finished', { count: done.speedRuns });
  }

  async function count(kind) {
    error.clear();
    try {
      const state = await app.call('record-consolidation', { passageId, kind });
      if (signal.aborted) return;
      app.setState(state);
      renderCounts();
    } catch (cause) {
      if (!signal.aborted) error.show(cause);
    }
  }

  /** Plays the passage up and down the speeds. The text is hidden when a run starts and can be shown again. */
  async function run() {
    if (running || !allHaveAudio) return;
    running = true;
    error.clear();
    showText.checked = false;
    applyTextToggle();
    const steps = speedSteps(threeTimes.checked ? REPEATS_WHEN_SLOW_TO_ADAPT : 1);
    try {
      for (const step of steps) {
        status.textContent = t('Now {rate}× · step {rung}/{total}', { rate: step.rate, rung: step.rung, total: SPEED_LADDER.length });
        if (!await playSentences(player, sentences, { rate: step.rate })) return;
      }
      await count('speed');
    } catch (cause) {
      if (!signal.aborted) error.show(cause);
    } finally {
      running = false;
      if (!signal.aborted) status.textContent = '';
    }
  }

  app.ui.button(readActions, t('Finished one read-through'), () => count('read'), signal);
  app.ui.button(speedActions, t('▶ Start speed listening'), run, signal, { variant: 'default', disabled: !allHaveAudio });
  app.ui.button(speedActions, t('■ Stop'), () => player.stop(), signal, { variant: 'ghost' });
  const threeTimes = checkbox(speedActions, t('Each speed {count} times', { count: REPEATS_WHEN_SLOW_TO_ADAPT }), false);
  app.keys.bind('reference', { run: () => (running ? player.stop() : void run()), label: t('Speed listening'), enabled: () => allHaveAudio }, signal);
  renderCounts();
}
