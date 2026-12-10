import { el, errorLine, lifetime } from './dom.js';
import { appendWithKey, passageSummary } from './labels.js';
import { createSentencePlayer, playSentences, slowToggle } from './sentence-player.js';
import { mountQuestions } from './question-section.js';
import { mountLessonButtons } from './lesson-start.js';
import { mark, t } from './i18n.js';

const RECALL_NOTES = { scheduled: mark('In review'), tomorrow: mark('Recall again tomorrow'), pending: '' };

/** A line under a sentence saying where it stands: waiting for recall, or when it is next reviewed. */
function recallNote(sentence) {
  const note = t(RECALL_NOTES[sentence.recall]);
  const dueDay = sentence.schedule?.dueDay;
  return dueDay ? t('{note} · next on {month} {day}', { note, month: Number(dueDay.slice(5, 7)), day: Number(dueDay.slice(8, 10)) }) : note;
}

/**
 * One passage. This screen is the "listen" step (whole passage or one sentence,
 * optionally slowed down) and the way into shadowing, whole reading and recall.
 * Above those is the optional first step: a listening diagnostic, a lesson with
 * the app's teacher, then reading aloud and speed listening.
 * Below the sentences are the passage's questions for the "respond" exercise.
 * Missing reference audio is synthesized one sentence at a time.
 */
export function passageScreen(app, root, signal, { passageId }) {
  const findPassage = () => app.state.passages.find(passage => passage.id === passageId);
  if (!findPassage()) { app.go({ name: 'home' }); return; }
  const player = createSentencePlayer(app.call, signal);
  let synthesizing = false;
  let playingId = null;
  // Rows are rebuilt on every render; their host buttons are disposed with this scope.
  let rows = lifetime(signal);

  const header = el('div', 'se-header');
  app.ui.button(header, t('← Back'), () => app.go({ name: 'home' }), signal, { variant: 'ghost' });
  const summary = el('span', 'se-muted');
  header.append(summary);
  const study = el('div', 'se-actions se-study');
  const steps = el('div', 'se-actions se-steps');
  const listen = el('div', 'se-actions');
  const status = el('p', 'se-muted se-status');
  const list = el('div', 'se-sentence-list');
  root.append(header, study, steps, listen, status);
  const error = errorLine(root);
  const retrySlot = el('div', 'se-actions');
  root.append(retrySlot, list);
  mountQuestions(app, root, signal, passageId, error);
  const footer = el('div', 'se-actions se-footer');
  root.append(footer);
  // Mounted once, not with the rows: a lesson that is starting outlives the redraws during synthesis.
  const lesson = mountLessonButtons(app, study, signal, passageId, error);

  const guarded = action => async () => {
    error.clear();
    try { await action(); } catch (cause) { if (!signal.aborted) error.show(cause); }
  };
  const markPlaying = sentenceId => {
    playingId = sentenceId;
    for (const row of list.children) row.classList.toggle('se-current', row.dataset.sentenceId === sentenceId);
  };

  const playAll = guarded(() => playSentences(player, findPassage().sentences, { rate: rate(), onSentence: markPlaying }));
  const stopAll = () => { player.stop(); markPlaying(null); };
  app.ui.button(listen, t('▶ Whole passage'), playAll, signal);
  app.ui.button(listen, t('■ Stop'), stopAll, signal, { variant: 'ghost' });
  app.keys.bind('reference', { run: () => (player.isPlaying() ? stopAll() : playAll()), label: t('Whole passage') }, signal);
  const rate = slowToggle(listen);

  async function synthesize(sentenceId, force) {
    const state = await app.call('synthesize-sentence', { sentenceId, force });
    if (signal.aborted) return;
    player.forget(sentenceId);
    app.setState(state);
    render();
  }

  function sentenceRow(sentence, index) {
    const row = el('div', 'se-sentence');
    row.dataset.sentenceId = sentence.id;
    row.classList.toggle('se-current', sentence.id === playingId);
    const text = el('div', 'se-sentence-text');
    const spoken = el('p', 'se-target');
    appendWithKey(spoken, sentence.target, sentence.keyExpression);
    text.append(el('p', 'se-native', sentence.native), spoken);
    if (recallNote(sentence)) text.append(el('p', 'se-muted', recallNote(sentence)));
    const controls = el('div', 'se-sentence-controls');
    if (sentence.audio) {
      app.ui.button(controls, t('▶ Reference'), guarded(async () => { markPlaying(null); await player.play(sentence.id, { rate: rate() }); }), rows.signal);
      controls.append(el('span', 'se-muted', t('{seconds} s', { seconds: sentence.audio.seconds.toFixed(1) })));
      app.ui.button(controls, t('Synthesize again'), guarded(() => synthesize(sentence.id, true)), rows.signal, { variant: 'ghost', disabled: synthesizing });
    } else {
      controls.append(el('span', 'se-muted', synthesizing ? t('Waiting for audio…') : t('No audio yet')));
    }
    row.append(el('span', 'se-sentence-number', String(index + 1)), text, controls);
    return row;
  }

  function renderStudy(passage) {
    study.replaceChildren(el('span', 'se-muted', t('Study it first (optional)')));
    const go = name => () => app.go({ name, passageId });
    app.ui.button(study, passage.diagnosis ? t('Diagnostic results') : t('Diagnostic'), go(passage.diagnosis ? 'gaps' : 'diagnose'), rows.signal);
    study.append(lesson.element);
    lesson.refresh();
    app.ui.button(study, passage.consolidation ? t('Reading aloud and speed listening (done)') : t('Reading aloud and speed listening'), go('consolidate'), rows.signal);
  }

  function renderSteps(passage) {
    steps.replaceChildren();
    const pending = passage.sentences.filter(sentence => sentence.recall === 'pending').length;
    const go = name => () => app.go({ name, passageId });
    app.ui.button(steps, t('Shadowing'), go('shadow'), rows.signal);
    app.ui.button(steps, passage.firstReading ? t('Read-along (recorded)') : t('Read-along'), go('reading'), rows.signal);
    app.ui.button(steps, pending > 0 ? t('Recall ({count} sentences)', { count: pending }) : t('Recall'), go('recall'), rows.signal, { disabled: pending === 0 });
  }

  function render() {
    rows.abort();
    rows = lifetime(signal);
    const passage = findPassage();
    summary.textContent = passageSummary(passage);
    renderStudy(passage);
    renderSteps(passage);
    list.replaceChildren(...passage.sentences.map(sentenceRow));
    retrySlot.replaceChildren();
    const missing = passage.sentences.filter(sentence => !sentence.audio).length;
    if (missing > 0 && !synthesizing) app.ui.button(retrySlot, t('Synthesize the remaining {count} sentences', { count: missing }), synthesizeMissing, rows.signal);
  }

  async function synthesizeMissing() {
    if (synthesizing) return;
    synthesizing = true;
    error.clear();
    const total = findPassage().sentences.length;
    try {
      for (const sentence of findPassage().sentences.filter(item => !item.audio)) {
        if (signal.aborted) return;
        const done = findPassage().sentences.filter(item => item.audio).length;
        status.textContent = t('Synthesizing audio {position}/{total}…', { position: done + 1, total });
        render();
        await synthesize(sentence.id, false);
      }
    } catch (cause) {
      if (!signal.aborted) error.show(cause);
    } finally {
      synthesizing = false;
      if (!signal.aborted) { status.textContent = ''; render(); }
    }
  }

  app.ui.confirmButton(footer, t('Delete this passage'), guarded(async () => {
    const state = await app.call('delete-passage', { passageId });
    if (signal.aborted) return;
    app.setState(state);
    app.go({ name: 'home' });
  }), signal, { variant: 'ghost' });

  app.ui.confirmButton(footer, t('Synthesize all audio again with the current settings'), guarded(async () => {
    if (synthesizing) return;
    synthesizing = true;
    try {
      const sentences = findPassage().sentences;
      for (const [index, sentence] of sentences.entries()) {
        if (signal.aborted) return;
        status.textContent = t('Synthesizing again {position}/{total}…', { position: index + 1, total: sentences.length });
        await synthesize(sentence.id, true);
      }
    } finally {
      synthesizing = false;
      if (!signal.aborted) { status.textContent = ''; render(); }
    }
  }), signal, { variant: 'ghost' });

  render();
  if (findPassage().sentences.some(sentence => !sentence.audio) && app.state.secrets.openRouterKey) void synthesizeMissing();
}
