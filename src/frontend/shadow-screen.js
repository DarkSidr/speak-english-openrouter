import { el, errorLine, lifetime } from './dom.js';
import { appendWithKey } from './labels.js';
import { blobToWav } from './recorder.js';
import { createBlobPlayer, createSentencePlayer, playOrStop, slowToggle } from './sentence-player.js';
import { createTakeRecorder, takeLimitMs } from './take-recorder.js';
import { createHandsFree } from './hands-free.js';
import { renderComparison } from './assessment-view.js';
import { renderLocalAssessment } from './local-assessment-view.js';
import { toBase64 } from './wav.js';
import { shouldAnalyseAutomatically } from './feedback-policy.js';
import { t } from './i18n.js';

function averageText(average) {
  return average ? t('Average word match of the last {count} sentences: {score}%', { count: average.count, score: average.matchRate }) : '';
}

/** Shadowing: hear one sentence, record it, see which words were off, then repeat or move on. */
export function shadowScreen(app, root, signal, { passageId }) {
  const passage = app.state.passages.find(item => item.id === passageId);
  if (!passage) { app.go({ name: 'home' }); return; }
  const sentences = passage.sentences;
  const player = createSentencePlayer(app.call, signal);
  const ownTakes = createBlobPlayer(signal);
  let index = 0;
  let take = null;
  let turn = 0;
  let hintScope = lifetime(signal);
  let feedbackScope = lifetime(signal);
  let localScope = lifetime(signal);
  let lastWavBase64 = null;

  const header = el('div', 'se-header');
  app.ui.button(header, t('← Back to passage'), () => app.go({ name: 'passage', passageId }), signal, { variant: 'ghost' });
  const position = el('span', 'se-muted');
  const average = el('span', 'se-muted', averageText(app.state.shadowAverage));
  header.append(position, average);
  const card = el('div', 'se-card');
  const meaning = el('p', 'se-native');
  const spoken = el('p', 'se-target se-target-large');
  const listen = el('div', 'se-actions');
  const handsFreeStatus = el('p', 'se-status se-hands-free-status');
  const handsFreeLevel = el('div', 'se-level');
  const handsFreeFill = el('div', 'se-level-fill');
  handsFreeLevel.append(handsFreeFill);
  const handsFreeControls = el('div', 'se-actions');
  handsFreeStatus.hidden = true;
  handsFreeLevel.hidden = true;
  handsFreeControls.hidden = true;
  const status = el('p', 'se-status');
  const result = el('div', 'se-result');
  const hint = el('div', 'se-hint');
  const aiFeedback = el('div', 'se-ai-feedback');
  const localFeedback = el('div', 'se-local');
  const after = el('div', 'se-actions');
  card.append(meaning, spoken, hint, listen, handsFreeStatus, handsFreeLevel, handsFreeControls, status, result, aiFeedback, localFeedback);
  root.append(header, card);
  const error = errorLine(root);
  const keyboardHint = el('p', 'se-muted', t('Press Space to start recording, and again when you have finished.'));
  root.append(after, keyboardHint);

  let resumeAfterPlayback = false;
  async function playOriginal() {
    if (handsFree) {
      resumeAfterPlayback = handsFree.state() === 'listening' || handsFree.state() === 'recording';
      handsFree.pause('speaking');
    }
    try {
      await player.play(sentences[index].id, { rate: rate() });
    } catch (cause) {
      error.show(cause);
    } finally {
      if (handsFree && resumeAfterPlayback && !signal.aborted) handsFree.resume();
    }
  }
  app.ui.button(listen, t('▶ Reference'), playOriginal, signal);
  app.keys.bind('reference', { run: playOrStop(player, playOriginal), label: t('Reference') }, signal);
  const rate = slowToggle(listen);
  const recordButton = app.ui.button(listen, t('● Record'), () => toggle(), signal, { variant: 'default' });
  const ownButton = app.ui.button(listen, t('▶ My recording'), async () => {
    if (!take) return;
    const resume = handsFree?.state() === 'listening';
    handsFree?.pause('speaking');
    try { await ownTakes.play(take.blob); } finally { if (handsFree && resume && !signal.aborted) handsFree.resume(); }
  }, signal, { disabled: true, key: 'mine' });

  async function score({ blob }) {
    const mine = turn;
    const sentence = sentences[index];
    take = { blob };
    ownButton.update({ disabled: false });
    status.textContent = t('Transcribing and comparing…');
    try {
      const { wav } = await blobToWav(blob);
      lastWavBase64 = toBase64(wav);
      const { comparison, state } = await app.call('score-attempt', { attemptId: crypto.randomUUID(), sentenceId: sentence.id, kind: 'shadow', wavBase64: lastWavBase64 });
      if (signal.aborted) return;
      app.setState(state);
      average.textContent = averageText(app.state.shadowAverage);
      if (mine !== turn) return;
      status.textContent = '';
      renderComparison(result, comparison, passage.targetLanguage);
      renderFeedbackAction(sentence);
    } catch (cause) {
      if (signal.aborted || mine !== turn) return;
      status.textContent = '';
      error.show(cause);
    } finally {
      // A newer sentence may have started listening while this take was scored.
      if (handsFree && !signal.aborted && mine === turn) handsFree.pause('paused');
    }
  }

  const recorder = createTakeRecorder({
    signal,
    onStart: () => { status.textContent = t('Recording…'); recordButton.update({ label: t('■ Stop') }); },
    onTake: taken => { recordButton.update({ label: t('● Record') }); void score(taken); },
    onError: cause => { recordButton.update({ label: t('● Record') }); status.textContent = ''; error.show(cause); },
  });

  const handsFree = app.state.settings.handsFree ? createHandsFree({
    signal,
    settings: app.state.settings,
    onState: state => renderHandsFreeState(state),
    onUtterance: taken => { recordButton.update({ label: t('● Record') }); status.textContent = ''; void score(taken); },
    onError: cause => {
      if (cause?.code === 'silent-microphone') silentMicrophone = true;
      error.show(cause);
    },
    onLevel: value => { handsFreeFill.style.width = `${Math.round(value * 100)}%`; },
  }) : null;
  let handsFreeFailed = false;
  let silentMicrophone = false;
  let listenToggle = null;
  let forceSendButton = null;
  let cancelTakeButton = null;

  function renderHandsFreeState(state) {
    if (!handsFree) return;
    if (state === 'listening' && silentMicrophone) {
      silentMicrophone = false;
      error.clear();
    }
    handsFreeStatus.className = `se-status se-hands-free-status se-hf-${state}`;
    if (state !== 'listening' && state !== 'recording') handsFreeFill.style.width = '0%';
    handsFreeStatus.textContent = state === 'listening' ? t('Hands-free: listening, say this sentence…')
      : state === 'recording' ? t('Hands-free: recording; it will send after you pause.')
        : state === 'processing' ? t('Hands-free: processing this recording…')
          : state === 'speaking' ? t('Hands-free: playing; not listening meanwhile.')
            : state === 'error' ? t('Hands-free: something went wrong; use manual recording.')
              : t('Hands-free: paused.');
    listenToggle?.update({ label: state === 'listening' || state === 'recording' ? t('Pause hands-free') : t('Resume hands-free') });
    forceSendButton?.update({ disabled: state !== 'recording' });
    cancelTakeButton?.update({ disabled: state !== 'recording' });
  }

  async function startListening() {
    if (!handsFree || handsFreeFailed) return;
    if (handsFree.isActive()) { handsFree.resume(); return; }
    handsFreeStatus.textContent = t('Hands-free: opening the microphone…');
    try {
      await handsFree.start();
    } catch (cause) {
      handsFreeFailed = true;
      handsFreeStatus.hidden = true;
      handsFreeLevel.hidden = true;
      handsFreeControls.hidden = true;
      error.show(cause);
    }
  }

  if (handsFree) {
    handsFreeStatus.hidden = false;
    handsFreeLevel.hidden = false;
    handsFreeControls.hidden = false;
    listenToggle = app.ui.button(handsFreeControls, t('Pause hands-free'), () => {
      const state = handsFree.state();
      if (state === 'listening' || state === 'recording') handsFree.pause();
      else void startListening();
    }, signal, { variant: 'ghost' });
    forceSendButton = app.ui.button(handsFreeControls, t('Send now'), () => handsFree.forceSend(), signal, { variant: 'ghost', disabled: true });
    cancelTakeButton = app.ui.button(handsFreeControls, t('Discard this recording'), () => handsFree.cancel(), signal, { variant: 'ghost', disabled: true });
    keyboardHint.textContent = t('Hands-free is on: a pause after the sentence submits it automatically; Space still records manually.');
  }

  function toggle() {
    if (recorder.isRecording()) return recorder.stop();
    handsFree?.pause();
    player.stop();
    ownTakes.stop();
    error.clear();
    result.replaceChildren();
    feedbackScope.abort();
    aiFeedback.replaceChildren();
    localScope.abort();
    localScope = lifetime(signal);
    localFeedback.replaceChildren();
    lastWavBase64 = null;
    turn += 1;
    return recorder.start(takeLimitMs(sentences[index]));
  }

  function renderFeedbackAction(sentence) {
    feedbackScope.abort();
    feedbackScope = lifetime(signal);
    aiFeedback.replaceChildren();
    renderLocalAction(sentence);
    if (app.state.settings.feedbackModel === '' || lastWavBase64 === null) return;
    // Paid: either the learner opted into automatic analysis, or they confirm with a second click.
    if (shouldAnalyseAutomatically(app.state.settings, lastWavBase64)) {
      void analyzePronunciation(sentence);
      return;
    }
    app.ui.confirmButton(aiFeedback, t('Analyse pronunciation (AI, costs credit)'), () => void analyzePronunciation(sentence), feedbackScope.signal, { variant: 'ghost' });
  }

  function renderLocalAction(sentence) {
    localScope.abort();
    localScope = lifetime(signal);
    localFeedback.replaceChildren();
    if (!app.state.settings.localAssessment || lastWavBase64 === null) return;
    if (app.state.settings.autoLocalAssessment) { void assessLocally(sentence); return; }
    app.ui.button(localFeedback, t('Assess locally (free)'), () => void assessLocally(sentence), localScope.signal, { variant: 'ghost' });
  }

  async function assessLocally(sentence) {
    const mine = turn;
    localFeedback.replaceChildren(el('p', 'se-muted', t('Assessing with OpenPronounce…')));
    try {
      const { assessment } = await app.call('local-pronunciation-assessment', { text: sentence.target, language: passage.targetLanguage, wavBase64: lastWavBase64 });
      if (signal.aborted || mine !== turn) return;
      renderLocalAssessment(localFeedback, assessment);
    } catch (cause) {
      if (signal.aborted || mine !== turn) return;
      localFeedback.replaceChildren();
      error.show(cause);
    }
  }

  async function analyzePronunciation(sentence) {
    const mine = turn;
    aiFeedback.replaceChildren(el('p', 'se-muted', t('Analysing pronunciation…')));
    try {
      const { feedback } = await app.call('pronunciation-feedback', { sentenceId: sentence.id, wavBase64: lastWavBase64 });
      if (signal.aborted || mine !== turn) return;
      renderAiFeedback(feedback);
    } catch (cause) {
      if (signal.aborted || mine !== turn) return;
      aiFeedback.replaceChildren();
      error.show(cause);
    }
  }

  function renderAiFeedback(feedback) {
    feedbackScope.abort();
    feedbackScope = lifetime(signal);
    const box = el('div', 'se-feedback-box');
    box.append(el('p', 'se-label', t('AI pronunciation feedback (experimental, not a calibrated score)')));
    const scores = el('div', 'se-scores');
    scores.append(
      el('span', 'se-score', t('Accuracy {value}%', { value: feedback.accuracy })),
      el('span', 'se-score', t('Fluency {value}%', { value: feedback.fluency })),
      el('span', 'se-score', t('Completeness {value}%', { value: feedback.completeness })),
    );
    box.append(scores);
    if (feedback.summary) box.append(el('p', '', feedback.summary));
    if (feedback.words.length > 0) {
      const list = el('ul', 'se-word-list');
      for (const item of feedback.words) {
        const detail = [item.heardAs === '' ? '' : t('heard as {heard}', { heard: item.heardAs }), item.tip].filter(Boolean).join(' — ');
        list.append(el('li', '', detail === '' ? item.word : `${item.word} · ${detail}`));
      }
      box.append(list);
    }
    aiFeedback.replaceChildren(box);
    app.ui.button(aiFeedback, t('Analyse again (AI)'), () => void analyzePronunciation(sentences[index]), feedbackScope.signal, { variant: 'ghost' });
  }

  function renderHint() {
    hintScope.abort();
    hintScope = lifetime(signal);
    const sentence = sentences[index];
    hint.replaceChildren();
    const stored = sentence.pronunciationHint;
    if (stored) {
      const box = el('div', 'se-hint-box');
      box.append(el('p', 'se-label', t('Pronunciation hint (IPA)')));
      box.append(el('p', 'se-ipa', stored.ipa));
      box.append(el('p', 'se-stress', stored.stress));
      if (stored.tip) box.append(el('p', 'se-muted', stored.tip));
      hint.append(box);
      app.ui.button(hint, t('Regenerate hint (AI)'), () => void loadHint(true), hintScope.signal, { variant: 'ghost' });
      return;
    }
    app.ui.button(hint, t('Show pronunciation hint (IPA)'), () => void loadHint(false), hintScope.signal, { variant: 'ghost' });
  }

  async function loadHint(force) {
    const sentence = sentences[index];
    hint.replaceChildren(el('p', 'se-muted', t('Generating the pronunciation hint…')));
    try {
      const { hint: next } = await app.call('pronunciation-hint', { sentenceId: sentence.id, force });
      if (signal.aborted) return;
      sentence.pronunciationHint = next;
      renderHint();
    } catch (cause) {
      if (signal.aborted) return;
      hint.replaceChildren();
      error.show(cause);
    }
  }

  function show(next) {
    recorder.cancel();
    handsFree?.pause();
    recordButton.update({ label: t('● Record') });
    turn += 1;
    index = next;
    take = null;
    const sentence = sentences[index];
    position.textContent = t('Shadowing · sentence {position}/{total}', { position: index + 1, total: sentences.length });
    meaning.textContent = sentence.native;
    spoken.replaceChildren();
    appendWithKey(spoken, sentence.target, sentence.keyExpression);
    feedbackScope.abort();
    localScope.abort();
    localScope = lifetime(signal);
    aiFeedback.replaceChildren();
    localFeedback.replaceChildren();
    lastWavBase64 = null;
    renderHint();
    status.textContent = sentence.audio ? '' : t('This sentence has no audio yet. You can synthesize it on the passage page.');
    result.replaceChildren();
    error.clear();
    ownButton.update({ disabled: true });
    previousButton.update({ disabled: index === 0 });
    nextButton.update({ label: index === sentences.length - 1 ? t('Done, back to passage') : t('Next →') });
    if (handsFree && !handsFreeFailed) {
      const mine = turn;
      void startListening().then(() => { if (mine === turn && sentence.audio) void playOriginal(); });
    } else if (sentence.audio) {
      void playOriginal();
    }
  }

  const previousButton = app.ui.button(after, t('← Previous'), () => show(index - 1), signal, { variant: 'ghost', key: 'previous' });
  app.ui.button(after, t('Play again'), playOriginal, signal);
  const nextButton = app.ui.button(after, t('Next →'), () => (index === sentences.length - 1 ? app.go({ name: 'passage', passageId }) : show(index + 1)), signal, { key: 'next' });
  app.keys.bind('record', { run: () => void toggle(), label: t('Record') }, signal);
  show(0);
}
