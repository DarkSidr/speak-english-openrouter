import { el, errorLine, lifetime } from './dom.js';
import { findSentence } from './lookup.js';
import { t } from './i18n.js';
import { languageName } from './languages.js';

function option(title) {
  const box = el('div', 'se-option');
  box.append(el('p', 'se-label', title));
  return box;
}

/**
 * Shown after a miss on a sentence that has been missed often: the answer, and
 * the suggestion to look at the explanation. Buttons live until `scope` aborts.
 */
export function suggestExplanation(app, body, scope, sentence, { onExplain, onNext }) {
  const { misses } = findSentence(app.state, sentence.id).sentence;
  const actions = el('div', 'se-actions');
  body.replaceChildren(el('p', 'se-native', sentence.native), el('p', 'se-target se-target-large', sentence.target), el('p', '', t('You have missed this sentence {misses} times. See the explanation to find out where you get stuck?', { misses })), actions);
  app.ui.button(actions, t('See the explanation'), onExplain, scope, { variant: 'default', key: 'explain' });
  app.ui.button(actions, t('Next →'), onNext, scope, { key: 'next' });
}

/**
 * The explanation flow for one sentence, drawn into `body` in place of the card.
 * First it sorts out what is missing: the learner tries once more without a time
 * limit. Being able to say it means only speed is missing, and nothing is
 * explained. Otherwise the model explains, and its simpler wording or its split
 * can be adopted in place of the sentence.
 * `onDone(replaced)` is called when the learner leaves; `replaced` is true when the sentence no longer exists.
 */
export function openExplanation(app, body, signal, sentenceId, onDone) {
  const scope = lifetime(signal);
  let step = lifetime(scope.signal);
  const errorHolder = el('div');
  const error = errorLine(errorHolder);
  const done = replaced => { scope.abort(); onDone(replaced); };
  const found = findSentence(app.state, sentenceId);
  if (!found) { done(true); return; }
  const { sentence, passage } = found;

  /** Starts a new step: its title and content, then a row for its buttons, which is returned. */
  function frame(title, ...content) {
    step.abort();
    step = lifetime(scope.signal);
    error.clear();
    const actions = el('div', 'se-actions');
    body.replaceChildren(el('p', 'se-subtitle', title), ...content, actions, errorHolder);
    return actions;
  }
  const button = (parent, label, action, options) => app.ui.button(parent, label, action, step.signal, options);

  function showClassify() {
    const actions = frame(t('First, what is missing?'), el('p', 'se-cue', sentence.native), el('p', '', t('With no time limit, look at the {language}, say the sentence once more, then judge for yourself.', { language: languageName(passage.nativeLanguage) })));
    button(actions, t('Still can\'t say it'), askModel, { key: 'no' });
    button(actions, t('I can say it'), recordSpeedGap, { key: 'yes' });
    button(actions, t('Back'), () => done(false), { variant: 'ghost' });
  }

  async function recordSpeedGap() {
    try {
      const state = await app.call('record-speed-gap', { sentenceId });
      if (scope.signal.aborted) return;
      app.setState(state);
    } catch (cause) {
      if (!scope.signal.aborted) error.show(cause);
      return;
    }
    const actions = frame(t('Only speed is missing'), el('p', '', t('You can say it without a time limit, so you know this sentence; only speed is missing. No explanation is needed: keep practising on schedule.')));
    button(actions, t('OK'), () => done(false), { variant: 'default', key: 'next' });
  }

  async function askModel() {
    frame(t('Explain'), el('p', 'se-muted', t('Asking the model for an explanation; this takes ten seconds or so…')));
    try {
      const { explanation, state } = await app.call('explain-sentence', { sentenceId });
      if (scope.signal.aborted) return;
      app.setState(state);
      showExplanation(explanation);
    } catch (cause) {
      if (scope.signal.aborted) return;
      const actions = frame(t('Explain'));
      error.show(cause);
      button(actions, t('Try again'), askModel);
      button(actions, t('Back'), () => done(false), { variant: 'ghost' });
    }
  }

  function showExplanation(explanation) {
    const difficulties = el('ul', 'se-hints');
    for (const item of explanation.difficulty) difficulties.append(el('li', '', item));
    const simpler = option(t('A simpler way to say it'));
    simpler.append(el('p', 'se-target', explanation.simpler.target), el('p', 'se-muted', explanation.simpler.why));
    const content = [el('p', 'se-native', sentence.native), el('p', 'se-target', sentence.target), difficulties, simpler];
    let split = null;
    if (explanation.split) {
      split = option(t('Split into two sentences'));
      for (const part of explanation.split) split.append(el('p', 'se-native', part.native), el('p', 'se-target', part.target));
      content.push(split);
    }
    content.push(el('p', 'se-muted', t('Adopting replaces this card with the new sentence: its audio is synthesized again, it goes back to the passage for recall, and its schedule starts over. The practice record of the old sentence is deleted.')));
    const actions = frame(t('Why this sentence is hard'), ...content);
    app.ui.confirmButton(simpler, t('Adopt this wording'), () => adopt('simpler'), step.signal);
    if (split) app.ui.confirmButton(split, t('Adopt the split'), () => adopt('split'), step.signal);
    button(actions, t('Keep the original sentence'), () => done(false), { variant: 'default', key: 'next' });
    button(actions, t('Explain again'), askModel, { variant: 'ghost' });
  }

  /** Synthesizes the new sentences one by one. Returns the first failure, or null. */
  async function synthesize(sentenceIds) {
    for (const id of sentenceIds) {
      try {
        const state = await app.call('synthesize-sentence', { sentenceId: id });
        if (scope.signal.aborted) return null;
        app.setState(state);
      } catch (cause) {
        return cause;
      }
    }
    return null;
  }

  async function adopt(choice) {
    let sentenceIds;
    try {
      const result = await app.call('adopt-explanation', { sentenceId, choice });
      if (scope.signal.aborted) return;
      app.setState(result.state);
      sentenceIds = result.sentenceIds;
    } catch (cause) {
      if (!scope.signal.aborted) error.show(cause);
      return;
    }
    frame(t('Card replaced'), el('p', 'se-muted', t('Synthesizing audio for the new sentence…')));
    const failure = await synthesize(sentenceIds);
    if (scope.signal.aborted) return;
    const actions = frame(t('Card replaced'), el('p', '', t('The new sentence waits in the passage for recall, and enters review again once you can say it.')));
    if (failure) { error.show(failure); actions.before(el('p', 'se-muted', t('The audio could not be synthesized. You can try again on the passage page.'))); }
    button(actions, t('Continue'), () => done(true), { variant: 'default', key: 'next' });
  }

  if (sentence.explanation) showExplanation(sentence.explanation);
  else showClassify();
}
