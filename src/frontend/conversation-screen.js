import { el, errorLine } from './dom.js';
import { createTakeRecorder } from './take-recorder.js';
import { createHandsFree } from './hands-free.js';
import { createAnswerPlayer } from './answer-player.js';
import { blobToWav } from './recorder.js';
import { toBase64 } from './wav.js';
import { t } from './i18n.js';

const TAKE_LIMIT_MS = 30_000;
const HISTORY_TURNS = 10;

/**
 * Free conversation: push to talk, the recording is transcribed, the text model
 * answers in character and the answer is spoken back; real mistakes are corrected
 * gently. The turns live only in this screen.
 */
export function conversationScreen(app, root, signal) {
  const turns = [];
  const answers = createAnswerPlayer(signal);
  let busy = false;
  let userPaused = false;

  const header = el('div', 'se-header');
  app.ui.button(header, t('← 返回'), () => app.go({ name: 'home' }), signal, { variant: 'ghost' });
  header.append(el('span', 'se-muted', t('自由对话 · CEFR {level}', { level: app.state.settings.cefrLevel })));
  const intro = el('p', 'se-muted', t('随便聊：你说一句，模型回答并读给你听，还会轻轻纠正你的说法。每轮都会产生语音和模型费用。'));
  const handsFreeHint = el('p', 'se-muted');
  handsFreeHint.hidden = true;
  const list = el('div', 'se-conversation');
  const handsFreeStatus = el('p', 'se-status se-hands-free-status');
  const handsFreeLevel = el('div', 'se-level');
  const handsFreeFill = el('div', 'se-level-fill');
  handsFreeLevel.append(handsFreeFill);
  const handsFreeControls = el('div', 'se-actions');
  handsFreeStatus.hidden = true;
  handsFreeLevel.hidden = true;
  handsFreeControls.hidden = true;
  const status = el('p', 'se-status');
  const actions = el('div', 'se-actions');
  const recordButton = app.ui.button(actions, t('● 开始说话'), () => toggle(), signal, { variant: 'default' });
  const finishButton = app.ui.button(actions, t('结束对话'), () => summary(), signal, { variant: 'ghost', disabled: true });
  const error = errorLine(root);
  root.append(header, intro, handsFreeHint, handsFreeStatus, handsFreeLevel, list, handsFreeControls, status, actions);

  function correctionLine(fix) {
    return t('{original} → {better}：{why}', { original: fix.learner, better: fix.better, why: fix.why });
  }

  function bubble(turn) {
    const box = el('div', `se-bubble se-${turn.role === 'user' ? 'learner' : 'tutor'}`);
    box.append(el('p', 'se-bubble-label', turn.role === 'user' ? t('你说') : t('对话伙伴')));
    box.append(el('p', 'se-bubble-text', turn.text));
    if (turn.audio) {
      const controls = el('div', 'se-actions');
      box.append(controls);
      app.ui.button(controls, t('▶ 再听一遍'), () => void answers.play(turn.audio.base64, turn.audio.mime), signal, { variant: 'ghost' });
    }
    if (turn.corrections?.length > 0) {
      const fixes = el('ul', 'se-corrections');
      for (const fix of turn.corrections) fixes.append(el('li', '', correctionLine(fix)));
      box.append(fixes);
    }
    if (turn.tip) box.append(el('p', 'se-muted', turn.tip));
    list.append(box);
  }

  function render() {
    list.replaceChildren();
    for (const turn of turns) bubble(turn);
    finishButton.update({ disabled: turns.length === 0 });
  }

  const history = () => turns.map(turn => ({ role: turn.role, text: turn.text })).slice(-HISTORY_TURNS);

  async function send({ blob }) {
    if (busy) return;
    busy = true;
    if (handsFree && !handsFreeFailed) handsFree.pause('processing');
    recordButton.update({ disabled: true, label: t('● 开始说话') });
    status.textContent = t('正在转写和思考…');
    error.clear();
    try {
      const { wav } = await blobToWav(blob);
      const result = await app.call('conversation-reply', { turns: history(), wavBase64: toBase64(wav) });
      if (signal.aborted) return;
      status.textContent = '';
      turns.push({ role: 'user', text: result.transcript });
      turns.push({ role: 'assistant', text: result.reply, audio: result.audio, corrections: result.corrections, tip: result.tip });
      render();
      await playReply(result.audio);
    } catch (cause) {
      if (signal.aborted) return;
      status.textContent = '';
      error.show(cause);
    } finally {
      busy = false;
      if (!signal.aborted) {
        recordButton.update({ disabled: false });
        resumeHandsFree();
      }
    }
  }

  /**
   * Plays the model's answer. The microphone does not listen while the plugin
   * speaks, and listening resumes only after playback has finished: awaiting the
   * start of the sound (as the old helper did) made the detector hear the answer
   * itself and send it back as another turn.
   */
  async function playReply(audio) {
    const listeningPaused = Boolean(handsFree) && !handsFreeFailed;
    if (listeningPaused) handsFree.pause('speaking');
    try {
      await answers.play(audio.base64, audio.mime);
    } finally {
      if (listeningPaused && !signal.aborted && !userPaused) handsFree.resume();
    }
  }

  const recorder = createTakeRecorder({
    signal,
    onStart: () => { status.textContent = t('正在录音… 说完再按一次。'); recordButton.update({ label: t('■ 停止') }); },
    onTake: taken => { recordButton.update({ label: t('● 开始说话') }); void send(taken); },
    onError: cause => { recordButton.update({ label: t('● 开始说话') }); status.textContent = ''; error.show(cause); },
  });

  const handsFree = app.state.settings.handsFree ? createHandsFree({
    signal,
    settings: app.state.settings,
    onState: state => renderHandsFreeState(state),
    onUtterance: taken => void send(taken),
    onError: cause => {
      if (cause?.code === 'silent-microphone') silentMicrophone = true;
      error.show(cause);
    },
    onLevel: value => { handsFreeFill.style.width = `${Math.round(value * 100)}%`; },
  }) : null;
  let handsFreeFailed = false;
  let silentMicrophone = false;
  let pauseButton = null;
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
    handsFreeStatus.textContent = state === 'listening' ? t('免提：正在听，请说一句…')
      : state === 'recording' ? t('免提：正在录音，停顿后会发送。')
        : state === 'processing' ? t('免提：正在处理…')
          : state === 'speaking' ? t('免提：正在播放回答，暂时不录音。')
            : state === 'error' ? t('免提：出错了，请改用手动录音。')
              : t('免提：已暂停。');
    pauseButton?.update({ label: state === 'listening' || state === 'recording' ? t('暂停免提') : t('继续免提') });
    forceSendButton?.update({ disabled: state !== 'recording' });
    cancelTakeButton?.update({ disabled: state !== 'recording' });
    if (!handsFreeFailed) {
      recordButton.update({ label: state === 'listening' || state === 'recording' ? t('暂停免提') : t('继续免提') });
    }
  }

  function resumeHandsFree() {
    if (!handsFree || handsFreeFailed || userPaused) return;
    handsFree.resume();
  }

  async function startHandsFree() {
    if (!handsFree || handsFreeFailed) return;
    handsFreeStatus.textContent = t('免提：正在打开麦克风…');
    try {
      await handsFree.start();
    } catch (cause) {
      handsFreeFailed = true;
      handsFreeStatus.hidden = true;
      handsFreeLevel.hidden = true;
      handsFreeControls.hidden = true;
      recordButton.update({ label: t('● 开始说话') });
      error.show(cause);
    }
  }

  if (handsFree) {
    handsFreeStatus.hidden = false;
    handsFreeLevel.hidden = false;
    handsFreeControls.hidden = false;
    handsFreeHint.hidden = false;
    handsFreeHint.textContent = t('免提已开启：直接说话，停顿约 {seconds} 秒后自动发送；回复播完会自动继续听。', { seconds: (app.state.settings.vadSilenceMs / 1000).toFixed(1) });
    pauseButton = app.ui.button(handsFreeControls, t('暂停免提'), () => toggle(), signal, { variant: 'ghost' });
    forceSendButton = app.ui.button(handsFreeControls, t('立即发送'), () => handsFree.forceSend(), signal, { variant: 'ghost', disabled: true });
    cancelTakeButton = app.ui.button(handsFreeControls, t('取消这段录音'), () => handsFree.cancel(), signal, { variant: 'ghost', disabled: true });
  }

  function toggle() {
    if (busy) return;
    if (handsFree && !handsFreeFailed) {
      const state = handsFree.state();
      if (state === 'listening' || state === 'recording') {
        userPaused = true;
        handsFree.pause();
      } else {
        userPaused = false;
        handsFree.resume();
      }
      return;
    }
    if (recorder.isRecording()) return recorder.stop();
    error.clear();
    return recorder.start(TAKE_LIMIT_MS);
  }

  /** The end screen: how many turns were spoken and the collected corrections. */
  function summary() {
    recorder.cancel();
    answers.stop();
    handsFree?.stop();
    const fixes = turns.flatMap(turn => turn.corrections ?? []);
    root.replaceChildren();
    const back = el('div', 'se-header');
    app.ui.button(back, t('← 返回'), () => app.go({ name: 'home' }), signal, { variant: 'ghost' });
    root.append(back, el('h2', 'se-title', t('对话结束')));
    root.append(el('p', '', t('这一轮你说了 {count} 次。', { count: turns.filter(turn => turn.role === 'user').length })));
    if (fixes.length === 0) root.append(el('p', 'se-muted', t('没有需要纠正的地方。')));
    else {
      root.append(el('p', 'se-label', t('可以改进的说法')));
      const listNode = el('ul', 'se-corrections');
      for (const fix of fixes) listNode.append(el('li', '', correctionLine(fix)));
      root.append(listNode);
    }
    app.ui.button(root, t('回到每日练习'), () => app.go({ name: 'home' }), signal, { variant: 'default' });
  }

  render();
  if (handsFree) void startHandsFree();
}
