import { el, errorLine, lifetime } from './dom.js';
import { appendWithKey } from './labels.js';
import { blobToWav } from './recorder.js';
import { createBlobPlayer, createSentencePlayer, playOrStop, slowToggle } from './sentence-player.js';
import { createTakeRecorder, takeLimitMs } from './take-recorder.js';
import { createHandsFree } from './hands-free.js';
import { renderComparison } from './assessment-view.js';
import { toBase64 } from './wav.js';
import { shouldAnalyseAutomatically } from './feedback-policy.js';
import { t } from './i18n.js';

function averageText(average) {
  return average ? t('最近 {count} 句平均词匹配 {score}%', { count: average.count, score: average.matchRate }) : '';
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
  let lastWavBase64 = null;

  const header = el('div', 'se-header');
  app.ui.button(header, t('← 返回段落'), () => app.go({ name: 'passage', passageId }), signal, { variant: 'ghost' });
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
  const after = el('div', 'se-actions');
  card.append(meaning, spoken, hint, listen, handsFreeStatus, handsFreeLevel, handsFreeControls, status, result, aiFeedback);
  root.append(header, card);
  const error = errorLine(root);
  const keyboardHint = el('p', 'se-muted', t('按空格开始录音，说完再按一次空格。'));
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
  app.ui.button(listen, t('▶ 原声'), playOriginal, signal);
  app.keys.bind('reference', { run: playOrStop(player, playOriginal), label: t('原声') }, signal);
  const rate = slowToggle(listen);
  const recordButton = app.ui.button(listen, t('● 开始录音'), () => toggle(), signal, { variant: 'default' });
  const ownButton = app.ui.button(listen, t('▶ 我的录音'), async () => {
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
    status.textContent = t('正在转写和比对…');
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
    onStart: () => { status.textContent = t('正在录音…'); recordButton.update({ label: t('■ 停止') }); },
    onTake: taken => { recordButton.update({ label: t('● 开始录音') }); void score(taken); },
    onError: cause => { recordButton.update({ label: t('● 开始录音') }); status.textContent = ''; error.show(cause); },
  });

  const handsFree = app.state.settings.handsFree ? createHandsFree({
    signal,
    settings: app.state.settings,
    onState: state => renderHandsFreeState(state),
    onUtterance: taken => { recordButton.update({ label: t('● 开始录音') }); status.textContent = ''; void score(taken); },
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
    handsFreeStatus.textContent = state === 'listening' ? t('免提：正在听，请说这句话…')
      : state === 'recording' ? t('免提：正在录音，停顿后会发送。')
        : state === 'processing' ? t('免提：正在处理这段录音…')
          : state === 'speaking' ? t('免提：正在播放，暂时不录音。')
            : state === 'error' ? t('免提：出错了，请改用手动录音。')
              : t('免提：已暂停。');
    listenToggle?.update({ label: state === 'listening' || state === 'recording' ? t('暂停免提') : t('继续免提') });
    forceSendButton?.update({ disabled: state !== 'recording' });
    cancelTakeButton?.update({ disabled: state !== 'recording' });
  }

  async function startListening() {
    if (!handsFree || handsFreeFailed) return;
    if (handsFree.isActive()) { handsFree.resume(); return; }
    handsFreeStatus.textContent = t('免提：正在打开麦克风…');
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
    listenToggle = app.ui.button(handsFreeControls, t('暂停免提'), () => {
      const state = handsFree.state();
      if (state === 'listening' || state === 'recording') handsFree.pause();
      else void startListening();
    }, signal, { variant: 'ghost' });
    forceSendButton = app.ui.button(handsFreeControls, t('立即发送'), () => handsFree.forceSend(), signal, { variant: 'ghost', disabled: true });
    cancelTakeButton = app.ui.button(handsFreeControls, t('取消这段录音'), () => handsFree.cancel(), signal, { variant: 'ghost', disabled: true });
    keyboardHint.textContent = t('免提模式已开启：说完这句话，停顿后会自己提交；也可以用空格手动录音。');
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
    lastWavBase64 = null;
    turn += 1;
    return recorder.start(takeLimitMs(sentences[index]));
  }

  function renderFeedbackAction(sentence) {
    feedbackScope.abort();
    feedbackScope = lifetime(signal);
    aiFeedback.replaceChildren();
    if (app.state.settings.feedbackModel === '' || lastWavBase64 === null) return;
    // Paid: either the learner opted into automatic analysis, or they confirm with a second click.
    if (shouldAnalyseAutomatically(app.state.settings, lastWavBase64)) {
      void analyzePronunciation(sentence);
      return;
    }
    app.ui.confirmButton(aiFeedback, t('分析发音（AI，会产生费用）'), () => void analyzePronunciation(sentence), feedbackScope.signal, { variant: 'ghost' });
  }

  async function analyzePronunciation(sentence) {
    const mine = turn;
    aiFeedback.replaceChildren(el('p', 'se-muted', t('正在分析发音…')));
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
    box.append(el('p', 'se-label', t('AI 发音分析（实验，不是校准评分）')));
    const scores = el('div', 'se-scores');
    scores.append(
      el('span', 'se-score', t('准确度 {value}%', { value: feedback.accuracy })),
      el('span', 'se-score', t('流利度 {value}%', { value: feedback.fluency })),
      el('span', 'se-score', t('完整度 {value}%', { value: feedback.completeness })),
    );
    box.append(scores);
    if (feedback.summary) box.append(el('p', '', feedback.summary));
    if (feedback.words.length > 0) {
      const list = el('ul', 'se-word-list');
      for (const item of feedback.words) {
        const detail = [item.heardAs === '' ? '' : t('听成了 {heard}', { heard: item.heardAs }), item.tip].filter(Boolean).join(' — ');
        list.append(el('li', '', detail === '' ? item.word : `${item.word} · ${detail}`));
      }
      box.append(list);
    }
    aiFeedback.replaceChildren(box);
    app.ui.button(aiFeedback, t('重新分析（AI）'), () => void analyzePronunciation(sentences[index]), feedbackScope.signal, { variant: 'ghost' });
  }

  function renderHint() {
    hintScope.abort();
    hintScope = lifetime(signal);
    const sentence = sentences[index];
    hint.replaceChildren();
    const stored = sentence.pronunciationHint;
    if (stored) {
      const box = el('div', 'se-hint-box');
      box.append(el('p', 'se-label', t('发音提示（IPA）')));
      box.append(el('p', 'se-ipa', stored.ipa));
      box.append(el('p', 'se-stress', stored.stress));
      if (stored.tip) box.append(el('p', 'se-muted', stored.tip));
      hint.append(box);
      app.ui.button(hint, t('重新生成发音提示（AI）'), () => void loadHint(true), hintScope.signal, { variant: 'ghost' });
      return;
    }
    app.ui.button(hint, t('显示发音提示（IPA）'), () => void loadHint(false), hintScope.signal, { variant: 'ghost' });
  }

  async function loadHint(force) {
    const sentence = sentences[index];
    hint.replaceChildren(el('p', 'se-muted', t('正在生成发音提示…')));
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
    recordButton.update({ label: t('● 开始录音') });
    turn += 1;
    index = next;
    take = null;
    const sentence = sentences[index];
    position.textContent = t('分段跟读 · 第 {position}/{total} 句', { position: index + 1, total: sentences.length });
    meaning.textContent = sentence.native;
    spoken.replaceChildren();
    appendWithKey(spoken, sentence.target, sentence.keyExpression);
    feedbackScope.abort();
    aiFeedback.replaceChildren();
    lastWavBase64 = null;
    renderHint();
    status.textContent = sentence.audio ? '' : t('这一句还没有语音，可以先回段落页合成。');
    result.replaceChildren();
    error.clear();
    ownButton.update({ disabled: true });
    previousButton.update({ disabled: index === 0 });
    nextButton.update({ label: index === sentences.length - 1 ? t('完成，回到段落') : t('下一句 →') });
    if (handsFree && !handsFreeFailed) {
      const mine = turn;
      void startListening().then(() => { if (mine === turn && sentence.audio) void playOriginal(); });
    } else if (sentence.audio) {
      void playOriginal();
    }
  }

  const previousButton = app.ui.button(after, t('← 上一句'), () => show(index - 1), signal, { variant: 'ghost', key: 'previous' });
  app.ui.button(after, t('再听一遍'), playOriginal, signal);
  const nextButton = app.ui.button(after, t('下一句 →'), () => (index === sentences.length - 1 ? app.go({ name: 'passage', passageId }) : show(index + 1)), signal, { key: 'next' });
  app.keys.bind('record', { run: () => void toggle(), label: t('录音') }, signal);
  show(0);
}
