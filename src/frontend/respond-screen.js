import { el, errorLine, lifetime } from './dom.js';
import { appendWithKey, REGISTER_LABELS } from './labels.js';
import { respondablePassages, sample } from './exercise-picks.js';
import { createBlobPlayer, createPlayer, createSentencePlayer, playOrStop, playSentences } from './sentence-player.js';
import { createTakeRecorder } from './take-recorder.js';
import { blobToWav } from './recorder.js';
import { toBase64 } from './wav.js';
import { renderLocalAssessment } from './local-assessment-view.js';
import { answerSpeakLimitMs, answerStartLimitMs, secondsLeft } from './time-limits.js';
import { t } from './i18n.js';

const ROUND_SIZE = 5;
const TICK_MS = 100;

/**
 * Optional exercise "respond": a question is asked once, in another voice and
 * with no text, and the learner answers aloud with the passage they have
 * memorized. They judge themselves; nothing is scored or scheduled.
 */
export function respondScreen(app, root, signal) {
  const questions = createPlayer(key => {
    const [passageId, questionId] = key.split('/');
    return app.call('question-audio', { passageId, questionId });
  }, signal);
  const reference = createSentencePlayer(app.call, signal);
  const ownTakes = createBlobPlayer(signal);
  const tally = { answered: 0, missed: 0 };
  let queue = [];
  let position = 0;
  let turn = null;
  let stepScope = lifetime(signal);
  let ticker = null;

  const header = el('div', 'se-header');
  app.ui.button(header, t('← Back'), () => app.go({ name: 'home' }), signal, { variant: 'ghost' });
  const progress = el('span', 'se-muted', t('Respond'));
  header.append(progress);
  const body = el('div', 'se-card');
  root.append(header, body);
  const error = errorLine(root);

  const stopTicker = () => { clearInterval(ticker); ticker = null; };
  signal.addEventListener('abort', stopTicker, { once: true });

  /** Ends the previous step's buttons and timer and returns the signal for the next step's. */
  function newStep() {
    stopTicker();
    stepScope.abort();
    stepScope = lifetime(signal);
    return stepScope.signal;
  }

  const recorder = createTakeRecorder({
    signal,
    onStart: () => { if (turn?.phase === 'answering') turn.prompt.textContent = t('Recording… Press Space again when you have finished.'); },
    onTake: taken => { if (turn?.phase === 'answering') { turn.taken = taken; turn.speakMs = taken.speakMs; showAnswer(); } },
    onError: cause => {
      error.show(cause);
      // The microphone failed, not the learner: the turn gets its start time back.
      if (turn?.phase === 'answering') { turn.responseMs = null; turn.askedAt = performance.now(); turn.prompt.textContent = t('Press Space to start answering.'); }
    },
  });

  /** Logs the outcome. Returns whether the backend took it. */
  async function record(current, answered, timedOut) {
    try {
      const state = await app.call('record-response', { attemptId: current.attemptId, passageId: current.passage.id, questionId: current.question.id, answered, timedOut, responseMs: current.responseMs, speakMs: current.speakMs });
      if (signal.aborted) return false;
      app.setState(state);
      tally[answered ? 'answered' : 'missed'] += 1;
      return true;
    } catch (cause) {
      if (!signal.aborted) error.show(cause);
      return false;
    }
  }

  function advance() {
    position += 1;
    ask();
  }

  async function giveVerdict(current, answered) {
    if (await record(current, answered, false)) advance();
  }

  /** What was asked and what the learner had ready to say, with both recordings to compare. */
  function showAnswer() {
    const current = turn;
    current.phase = 'answer';
    const scope = newStep();
    const { passage, question } = current;
    const listen = el('div', 'se-actions');
    const text = el('div', 'se-reading-text');
    for (const sentence of passage.sentences) {
      const line = el('p', 'se-target');
      appendWithKey(line, sentence.target, sentence.keyExpression);
      text.append(line);
    }
    const verdict = el('div', 'se-actions se-verdict');
    body.replaceChildren(el('p', 'se-muted', t('Question')), el('p', 'se-target se-target-large', question.target), el('p', 'se-native', question.native), el('p', 'se-muted', t('The answer you memorized')), text, listen, verdict);
    const playQuestion = () => questions.play(current.key).catch(error.show);
    app.ui.button(listen, t('▶ Question'), playQuestion, scope);
    app.keys.bind('reference', { run: playOrStop(questions, playQuestion), label: t('Question') }, scope);
    if (current.taken) app.ui.button(listen, t('▶ My answer'), () => { reference.stop(); return ownTakes.play(current.taken.blob); }, scope, { key: 'mine' });
    app.ui.button(listen, t('▶ Whole passage'), () => { ownTakes.stop(); return playSentences(reference, passage.sentences).catch(error.show); }, scope);
    if (current.timedOut) {
      body.append(el('p', 'se-muted', t('You did not start in time, so it is recorded as missed.')));
      app.ui.button(verdict, t('Next →'), advance, scope, { variant: 'default', key: 'next' });
      return;
    }
    app.ui.button(verdict, t('Missed it'), () => giveVerdict(current, false), scope, { key: 'no' });
    app.ui.button(verdict, t('Answered'), () => giveVerdict(current, true), scope, { variant: 'default', key: 'yes' });
    body.append(el('p', 'se-muted', t('It counts as answered when you got the meaning across with what you memorized. It need not be word for word, nor the whole passage.')));
    if (current.taken) {
      const localBox = el('div', 'se-local');
      body.append(localBox);
      void renderLocalAnswer(current, scope, localBox);
    }
  }

  /** Free-speech local scoring of the answer: it has no reference sentence, so OpenPronounce scores what it hears. */
  async function renderLocalAnswer(current, scope, localBox) {
    if (!app.state.settings.localAssessment) return;
    const run = async () => {
      localBox.replaceChildren(el('p', 'se-muted', t('Assessing with OpenPronounce…')));
      try {
        const { wav } = await blobToWav(current.taken.blob);
        const { assessment } = await app.call('local-free-assessment', { language: current.passage.targetLanguage, wavBase64: toBase64(wav) });
        if (scope.aborted || signal.aborted) return;
        renderLocalAssessment(localBox, assessment);
      } catch (cause) {
        if (scope.aborted || signal.aborted) return;
        localBox.replaceChildren(el('p', 'se-muted', t('Local assessment unavailable.')));
      }
    };
    if (app.state.settings.autoLocalAssessment) { void run(); return; }
    app.ui.button(localBox, t('Assess locally (free)'), run, scope, { variant: 'ghost' });
  }

  async function timeOut(current, limit) {
    stopTicker();
    recorder.cancel();
    current.phase = 'timed-out';
    current.responseMs = limit;
    current.timedOut = true;
    current.prompt.textContent = t('Time\'s up.');
    app.keys.refresh();
    await record(current, false, true);
    if (!signal.aborted && turn === current) showAnswer();
  }

  /** The question has been asked: the learner has a few seconds to start answering. */
  function awaitAnswer(current) {
    const scope = newStep();
    const limit = answerStartLimitMs(app.state.settings);
    const countdown = el('span', 'se-countdown', t('{seconds} s left', { seconds: secondsLeft(limit, 0) }));
    current.prompt = el('p', 'se-status', t('Press Space to start answering.'));
    current.phase = 'answering';
    current.askedAt = performance.now();
    body.replaceChildren(el('p', 'se-muted', t('Setting: {register}', { register: t(REGISTER_LABELS[current.passage.register]) })), el('p', 'se-cue', t('Your turn.')), countdown, current.prompt);
    ticker = setInterval(() => {
      if (scope.aborted || turn !== current || current.responseMs !== null) return;
      const elapsed = performance.now() - current.askedAt;
      if (elapsed >= limit) void timeOut(current, limit);
      else countdown.textContent = t('{seconds} s left', { seconds: secondsLeft(limit, elapsed) });
    }, TICK_MS);
  }

  async function ask() {
    error.clear();
    reference.stop();
    ownTakes.stop();
    if (position >= queue.length) { showSummary(); return; }
    const scope = newStep();
    const current = { ...queue[position], attemptId: crypto.randomUUID(), phase: 'asking', askedAt: null, responseMs: null, speakMs: null, taken: null, timedOut: false, prompt: null };
    current.key = `${current.passage.id}/${current.question.id}`;
    turn = current;
    progress.textContent = t('Respond · question {position}/{total}', { position: position + 1, total: queue.length });
    body.replaceChildren(el('p', 'se-cue', t('Asking you…')), el('p', 'se-muted', t('Asked once, with no text.')));
    let asked = false;
    try {
      asked = await questions.play(current.key);
    } catch (cause) {
      if (!scope.aborted) error.show(cause);
    }
    if (scope.aborted || turn !== current) return;
    if (asked) { awaitAnswer(current); return; }
    const actions = el('div', 'se-actions');
    body.replaceChildren(el('p', '', t('This question could not be played.')), actions);
    app.ui.button(actions, t('Skip'), advance, scope, { key: 'next' });
  }

  function showSummary() {
    const scope = newStep();
    turn = null;
    progress.textContent = t('Respond');
    const actions = el('div', 'se-actions');
    body.replaceChildren(el('p', '', t('{total} questions this round: {answered} answered, {missed} missed.', { total: tally.answered + tally.missed, answered: tally.answered, missed: tally.missed })), actions);
    app.ui.button(actions, t('Another round'), showIntro, scope);
    app.ui.button(actions, t('Back to home'), () => app.go({ name: 'home' }), scope, { variant: 'default', key: 'next' });
  }

  function showIntro() {
    const scope = newStep();
    turn = null;
    const passages = respondablePassages(app.state);
    const actions = el('div', 'se-actions');
    if (passages.length === 0) {
      body.replaceChildren(el('p', '', t('No passage is ready for Respond yet.')), el('p', 'se-muted', t('A passage needs all its sentences in review, and questions generated on its page.')), actions);
      app.ui.button(actions, t('Back to home'), () => app.go({ name: 'home' }), scope, { variant: 'default' });
      return;
    }
    body.replaceChildren(
      el('p', '', t('{count} passages picked at random from {available} you have memorized, one question each.', { available: passages.length, count: Math.min(ROUND_SIZE, passages.length) })),
      el('p', 'se-muted', t('The question is played once, with no text. Press Space within {seconds} seconds to start answering, and again when you have finished; not starting in time counts as missed.', { seconds: answerStartLimitMs(app.state.settings) / 1000 })),
      actions,
    );
    app.ui.button(actions, t('Start'), () => {
      queue = sample(passages, ROUND_SIZE).map(passage => ({ passage, question: sample(passage.questions.filter(question => question.audio), 1)[0] }));
      position = 0;
      Object.assign(tally, { answered: 0, missed: 0 });
      void ask();
    }, scope, { variant: 'default', key: 'next' });
  }

  function speak() {
    if (recorder.isRecording()) { void recorder.stop(); return; }
    if (turn.responseMs !== null) return;
    turn.responseMs = performance.now() - turn.askedAt;
    void recorder.start(answerSpeakLimitMs(turn.passage, app.state.settings));
  }
  app.keys.bind('record', { run: speak, label: t('Record'), enabled: () => turn?.phase === 'answering' }, signal);
  showIntro();
}
