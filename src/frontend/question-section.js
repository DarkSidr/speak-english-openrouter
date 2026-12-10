import { el, lifetime } from './dom.js';
import { isMemorized } from './exercise-picks.js';
import { createPlayer } from './sentence-player.js';
import { t } from './i18n.js';
import { languageName } from './languages.js';

/** One suggested question as two editable fields: the question in the passage's target language, and its translation. */
function draftRow(draft, passage) {
  const row = el('div', 'se-question-draft');
  const question = el('input', 'se-input');
  question.value = draft.target;
  question.setAttribute('aria-label', t('Question ({language})', { language: languageName(passage.targetLanguage) }));
  const translation = el('input', 'se-input');
  translation.value = draft.native;
  translation.setAttribute('aria-label', t('Question in {language}', { language: languageName(passage.nativeLanguage) }));
  row.append(question, translation);
  return { row, read: () => ({ target: question.value, native: translation.value }) };
}

/**
 * The questions of one passage, for the "respond" exercise: listen to them,
 * delete them, or have the model suggest more. Suggestions can be edited and
 * are saved only when confirmed; saved questions are then synthesized one by one.
 * `error` is the page's error line.
 */
export function mountQuestions(app, parent, signal, passageId, error) {
  const findPassage = () => app.state.passages.find(passage => passage.id === passageId);
  const player = createPlayer(questionId => app.call('question-audio', { passageId, questionId }), signal);
  const section = el('div', 'se-questions');
  const hint = el('p', 'se-muted');
  const list = el('div', 'se-question-list');
  const status = el('p', 'se-muted se-status');
  const editor = el('div');
  const actions = el('div', 'se-actions');
  section.append(el('h3', 'se-subtitle', t('Questions for Respond')), hint, list, status, editor, actions);
  parent.append(section);
  let rows = lifetime(signal);
  let editing = lifetime(signal);
  let busy = false;

  const guarded = action => async () => {
    error.clear();
    try { await action(); } catch (cause) { if (!signal.aborted) error.show(cause); }
  };

  async function synthesize(questionId, force) {
    const state = await app.call('synthesize-question', { passageId, questionId, force });
    if (signal.aborted) return;
    player.forget(questionId);
    app.setState(state);
    render();
  }

  /** Synthesizes every question that has no audio yet, one at a time, and stops at the first failure. */
  async function synthesizeMissing() {
    if (busy) return;
    busy = true;
    try {
      for (const question of findPassage().questions.filter(item => !item.audio)) {
        if (signal.aborted) return;
        status.textContent = t('Synthesizing audio for the question: {question}', { question: question.target });
        await synthesize(question.id, false);
      }
    } finally {
      busy = false;
      if (!signal.aborted) { status.textContent = ''; render(); }
    }
  }

  function questionRow(question) {
    const row = el('div', 'se-sentence');
    const text = el('div', 'se-sentence-text');
    text.append(el('p', 'se-target', question.target), el('p', 'se-native', question.native));
    const controls = el('div', 'se-sentence-controls');
    if (question.audio) app.ui.button(controls, '▶', guarded(() => player.play(question.id)), rows.signal);
    else controls.append(el('span', 'se-muted', busy ? t('Waiting for audio…') : t('No audio yet')));
    app.ui.confirmButton(controls, t('Delete'), guarded(async () => {
      const state = await app.call('delete-question', { passageId, questionId: question.id });
      if (signal.aborted) return;
      app.setState(state);
      render();
    }), rows.signal, { variant: 'ghost' });
    row.append(text, controls);
    return row;
  }

  function closeEditor() {
    editing.abort();
    editor.replaceChildren();
    render();
  }

  /** Shows the suggested questions in editable fields. Nothing is saved until the learner confirms. */
  function openEditor(drafts) {
    editing.abort();
    editing = lifetime(signal);
    actions.replaceChildren();
    const passage = findPassage();
    const fields = drafts.map(draft => draftRow(draft, passage));
    const buttons = el('div', 'se-actions');
    editor.replaceChildren(el('p', 'se-muted', t('Edit them as you like; clear the {language} field of any you do not want. Audio is synthesized after saving.', { language: languageName(passage.targetLanguage) })), ...fields.map(field => field.row), buttons);
    app.ui.button(buttons, t('Save questions'), guarded(async () => {
      const questions = fields.map(field => field.read()).filter(question => question.target.trim() !== '');
      if (questions.length === 0) { closeEditor(); return; }
      const { state } = await app.call('add-questions', { passageId, questions });
      if (signal.aborted) return;
      app.setState(state);
      closeEditor();
      await synthesizeMissing();
    }), editing.signal, { variant: 'default' });
    app.ui.button(buttons, t('Cancel'), closeEditor, editing.signal, { variant: 'ghost' });
  }

  async function suggest() {
    status.textContent = t('Asking the model for questions; this takes ten seconds or so…');
    try {
      const { questions } = await app.call('suggest-questions', { passageId });
      if (!signal.aborted) openEditor(questions);
    } finally {
      if (!signal.aborted) status.textContent = '';
    }
  }

  function render() {
    rows.abort();
    rows = lifetime(signal);
    const passage = findPassage();
    if (!passage) return;
    const { questions } = passage;
    hint.textContent = isMemorized(passage)
      ? t('The Respond exercise asks you one of these questions at random, and you answer with this passage as you memorized it.')
      : t('This passage appears in the Respond exercise once all its sentences are in review. You can prepare the questions now.');
    list.replaceChildren(...questions.map(questionRow));
    actions.replaceChildren();
    app.ui.button(actions, questions.length > 0 ? t('Generate more questions') : t('Generate questions'), guarded(suggest), rows.signal);
    const missing = questions.filter(question => !question.audio).length;
    if (missing > 0 && !busy) app.ui.button(actions, t('Synthesize the remaining {count} questions', { count: missing }), guarded(synthesizeMissing), rows.signal);
  }

  render();
}
