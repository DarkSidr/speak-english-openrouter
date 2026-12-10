import { el, errorLine, lifetime } from './dom.js';
import { passageSummary } from './labels.js';
import { listenableSentences, respondablePassages } from './exercise-picks.js';
import { t } from './i18n.js';
import { mountLanguageRows, pairLine } from './language-pair.js';

function missingSetup(state) {
  const missing = [];
  if (!state.secrets.openRouterKey) missing.push(t('The OpenRouter API key is missing, so speech synthesis and transcription cannot be used.'));
  if (!state.settings.ttsModel) missing.push(t('No speech model is selected, so new passages cannot get audio.'));
  if (!state.settings.sttModel) missing.push(t('No transcription model is selected, so recordings cannot be compared.'));
  return missing;
}

function renderNotices(app, parent, signal) {
  parent.replaceChildren();
  const missing = missingSetup(app.state);
  if (missing.length === 0) return;
  const box = el('div', 'se-notice');
  for (const line of missing) box.append(el('p', '', line));
  app.ui.button(box, t('Open settings'), () => app.ctx.app.openSettings(), signal);
  parent.append(box);
}

/**
 * Asks once which two languages to practise with: confirm the pair, or change it here.
 * Either answer is remembered, and the card does not come back. `redraw` draws the home screen again.
 */
function renderLanguages(app, parent, signal, error, redraw) {
  parent.replaceChildren();
  if (app.state.settings.languagesConfirmed) return;
  const box = el('div', 'se-notice');
  const actions = el('div', 'se-actions');
  box.append(el('p', 'se-label', t('Practice languages')), el('p', '', pairLine(app.state.settings)), el('p', 'se-muted', t('New passages are translated from your language into the language you practise. You can change this later in the plugin settings.')), actions);
  parent.append(box);
  /** Remembers that the learner has answered. Resolves to whether that worked. */
  const remember = async () => {
    try { app.setState(await app.call('save-settings', { languagesConfirmed: true })); return true; }
    catch (cause) { if (!signal.aborted) error.show(cause); return false; }
  };
  app.ui.button(actions, t('Confirm'), async () => { if (await remember() && !signal.aborted) redraw(); }, signal, { variant: 'default' });
  app.ui.button(actions, t('Change'), async () => {
    if (!(await remember()) || signal.aborted) return;
    box.replaceChildren(el('p', 'se-label', t('Practice languages')));
    mountLanguageRows(app, box, signal, error);
    const done = el('div', 'se-actions');
    box.append(done);
    app.ui.button(done, t('Done'), redraw, signal, { variant: 'default' });
  }, signal);
}

/** The way into today's review. Hidden until at least one sentence has entered spaced review. */
function renderReview(app, parent, signal) {
  parent.replaceChildren();
  const { review } = app.state;
  if (review.scheduled === 0) return;
  const canWait = review.waiting.length > 0 && review.doneToday < review.limit;
  const box = el('div', 'se-notice se-review');
  box.append(el('p', 'se-label', t('Due reviews')));
  box.append(el('p', '', review.dueIds.length > 0 ? t('{count} sentences are due now.', { count: review.dueIds.length }) : t('Nothing is due right now.')));
  if (canWait) box.append(el('p', '', t('{count} sentences you just missed come back after 10 minutes.', { count: review.waiting.length })));
  if (review.postponed > 0) box.append(el('p', '', t('{count} more sentences are over the daily limit and moved to tomorrow.', { count: review.postponed })));
  box.append(el('p', 'se-muted', t('{done}/{limit} reviews done today · {scheduled} sentences in review', { done: review.doneToday, limit: review.limit, scheduled: review.scheduled })));
  app.ui.button(box, t('Start review'), () => app.go({ name: 'review' }), signal, { variant: 'default', disabled: review.dueIds.length === 0 && !canWait });
  parent.append(box);
}

/** The optional, unscheduled exercises. Hidden until there is a sentence with audio to practise on. */
function renderExercises(app, parent, signal) {
  parent.replaceChildren();
  const listenable = listenableSentences(app.state).length;
  if (listenable === 0) return;
  const respondable = respondablePassages(app.state).length;
  const box = el('div', 'se-notice se-review');
  box.append(el('p', 'se-label', t('Optional exercises')), el('p', 'se-muted', t('Not scheduled; practise whenever you like. Listen once: each sentence is played a single time, to see whether you understand it on the spot. Respond: hear a question and answer with what you have memorized.')));
  const actions = el('div', 'se-actions');
  box.append(actions);
  app.ui.button(actions, t('Listen once'), () => app.go({ name: 'listen' }), signal);
  app.ui.button(actions, t('Respond'), () => app.go({ name: 'respond' }), signal, { disabled: respondable === 0 });
  if (respondable === 0) box.append(el('p', 'se-muted', t('Respond is not available yet: a passage needs all its sentences in review, and questions generated on its page.')));
  parent.append(box);
}

/** Read-aloud check: a fragment is read aloud, transcribed, compared and analysed, and the result is kept. */
function renderReadCheck(app, parent, signal) {
  parent.replaceChildren();
  const { settings, secrets } = app.state;
  const localOnly = settings.localAssessment && settings.readCheckSource === 'local';
  const ready = localOnly || (Boolean(secrets.openRouterKey) && settings.sttModel !== '' && settings.feedbackModel !== '');
  const box = el('div', 'se-notice se-review');
  box.append(el('p', 'se-label', t('Read-aloud check')));
  box.append(el('p', 'se-muted', localOnly
    ? t('Read a fragment aloud: OpenPronounce on this computer scores it and shows the words and sounds it heard differently. Every check is saved, so you can take the weak spots to the AI teacher later.')
    : t('Read a fragment aloud: the transcript marks the words you were heard saying differently, and an AI coach lists what to improve. Every check is saved, so you can take the weak spots to the AI teacher later.')));
  const actions = el('div', 'se-actions');
  box.append(actions);
  app.ui.button(actions, t('Start a read-aloud check'), () => app.go({ name: 'readcheck' }), signal, { variant: 'default', disabled: !ready });
  if (!ready) box.append(el('p', 'se-muted', t('Fill in the key, a transcription model and a pronunciation-analysis model first.')));
  parent.append(box);
}

/** Free conversation: no passage, no schedule; every turn is transcribed, answered and spoken back. */
function renderConversation(app, parent, signal) {
  parent.replaceChildren();
  const { settings, secrets } = app.state;
  const ready = secrets.openRouterKey && settings.ttsModel !== '' && settings.sttModel !== '';
  const box = el('div', 'se-notice se-review');
  box.append(el('p', 'se-label', t('Free conversation')));
  box.append(el('p', 'se-muted', t('Free conversation without a passage: you say a sentence, the model answers and reads its reply aloud, and it gently corrects your wording. Every turn costs speech and model credit.')));
  const actions = el('div', 'se-actions');
  box.append(actions);
  app.ui.button(actions, t('Start a free conversation'), () => app.go({ name: 'conversation' }), signal, { variant: 'default', disabled: !ready });
  if (!ready) box.append(el('p', 'se-muted', t('Fill in the key, a synthesis model and a transcription model first.')));
  parent.append(box);
}

function passageRow(app, passage) {
  const row = el('button', 'se-passage-row');
  row.type = 'button';
  row.append(el('span', 'se-passage-preview', passage.sentences[0]?.native ?? ''), el('span', 'se-muted', passageSummary(passage)));
  row.addEventListener('click', () => app.go({ name: 'passage', passageId: passage.id }));
  return row;
}

function renderPassages(app, parent) {
  parent.replaceChildren();
  if (app.state.passages.length === 0) {
    parent.append(el('p', 'se-muted', t('No passages yet. Click "New passage" and write down what you want to say.')));
    return;
  }
  for (const passage of app.state.passages) parent.append(passageRow(app, passage));
}

/** The first screen: the languages to confirm on first use, what is still missing in settings, today's review, the optional exercises, and the passages entered so far. */
export function homeScreen(app, root, signal) {
  // The host already shows the view's name above this screen.
  const header = el('div', 'se-header');
  header.append(el('h2', 'se-title', t('My passages')));
  app.ui.button(header, t('New passage'), () => app.go({ name: 'intake' }), signal, { variant: 'default' });
  const languages = el('div');
  const notices = el('div');
  const review = el('div');
  const exercises = el('div');
  const conversation = el('div');
  const readCheck = el('div');
  const passages = el('div', 'se-passages');
  root.append(languages, notices, review, exercises, conversation, readCheck, header);
  const error = errorLine(root);
  root.append(passages);

  // Each render mounts its own host buttons; the previous render's are disposed first.
  let buttons = lifetime(signal);
  const render = () => {
    buttons.abort();
    buttons = lifetime(signal);
    renderLanguages(app, languages, buttons.signal, error, render);
    renderNotices(app, notices, buttons.signal);
    renderReview(app, review, buttons.signal);
    renderExercises(app, exercises, buttons.signal);
    renderConversation(app, conversation, buttons.signal);
    renderReadCheck(app, readCheck, buttons.signal);
    renderPassages(app, passages);
  };
  render();
  // Settings live on another page, so what was loaded earlier may be out of date.
  app.call('get-state').then(state => {
    if (signal.aborted) return;
    app.setState(state);
    render();
  }, cause => { if (!signal.aborted) error.show(cause); });
}
