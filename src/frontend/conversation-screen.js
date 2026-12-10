import { el, errorLine } from './dom.js';
import { createTakeRecorder } from './take-recorder.js';
import { createHandsFree } from './hands-free.js';
import { createAnswerPlayer } from './answer-player.js';
import { blobToWav } from './recorder.js';
import { toBase64 } from './wav.js';
import { t } from './i18n.js';
import { aggregateLocal, localSummaryLine, renderLocalAssessment } from './local-assessment-view.js';

const TAKE_LIMIT_MS = 30_000;
const HISTORY_TURNS = 10;

/**
 * Free conversation: push to talk, the recording is transcribed, the text model
 * answers in character and the answer is spoken back; real mistakes are corrected
 * gently. The turns live only in this screen.
 */
export function conversationScreen(app, root, signal) {
  const turns = [];
  const localEnabled = app.state.settings.localAssessment && app.state.settings.autoLocalAssessment;
  const answers = createAnswerPlayer(signal);
  let busy = false;
  let userPaused = false;

  const header = el('div', 'se-header');
  app.ui.button(header, t('← Back'), () => app.go({ name: 'home' }), signal, { variant: 'ghost' });
  header.append(el('span', 'se-muted', t('Free conversation · CEFR {level}', { level: app.state.settings.cefrLevel })));
  const intro = el('p', 'se-muted', t('Talk about anything: say a sentence, the model answers and reads its reply aloud, and it gently corrects your wording. Every turn costs speech and model credit.'));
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
  const recordButton = app.ui.button(actions, t('● Start speaking'), () => toggle(), signal, { variant: 'default' });
  const finishButton = app.ui.button(actions, t('Finish conversation'), () => summary(), signal, { variant: 'ghost', disabled: true });
  const error = errorLine(root);
  root.append(header, intro, handsFreeHint, handsFreeStatus, handsFreeLevel, list, handsFreeControls, status, actions);

  function correctionLine(fix) {
    return t('{original} → {better}: {why}', { original: fix.learner, better: fix.better, why: fix.why });
  }

  function bubble(turn) {
    const box = el('div', `se-bubble se-${turn.role === 'user' ? 'learner' : 'tutor'}`);
    box.append(el('p', 'se-bubble-label', turn.role === 'user' ? t('You') : t('Conversation partner')));
    box.append(el('p', 'se-bubble-text', turn.text));
    if (turn.audio) {
      const controls = el('div', 'se-actions');
      box.append(controls);
      app.ui.button(controls, t('▶ Play again'), () => void answers.play(turn.audio.base64, turn.audio.mime), signal, { variant: 'ghost' });
    }
    if (turn.corrections?.length > 0) {
      const fixes = el('ul', 'se-corrections');
      for (const fix of turn.corrections) fixes.append(el('li', '', correctionLine(fix)));
      box.append(fixes);
    }
    if (turn.tip) box.append(el('p', 'se-muted', turn.tip));
    if (turn.local) box.append(el('p', 'se-muted', localSummaryLine(turn.local)));
    else if (turn.localPending) box.append(el('p', 'se-muted', t('Assessing locally…')));
    else if (turn.localError) box.append(el('p', 'se-muted', t('Local assessment unavailable.')));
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
    recordButton.update({ disabled: true, label: t('● Start speaking') });
    status.textContent = t('Transcribing and thinking…');
    error.clear();
    try {
      const { wav } = await blobToWav(blob);
      const wavBase64 = toBase64(wav);
      const result = await app.call('conversation-reply', { turns: history(), wavBase64 });
      if (signal.aborted) return;
      status.textContent = '';
      const userTurn = { role: 'user', text: result.transcript, wavBase64 };
      turns.push(userTurn);
      turns.push({ role: 'assistant', text: result.reply, audio: result.audio, corrections: result.corrections, tip: result.tip });
      render();
      await playReply(result.audio);
      if (localEnabled) void assessTurn(userTurn);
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
    onStart: () => { status.textContent = t('Recording… press again when you finish.'); recordButton.update({ label: t('■ Stop') }); },
    onTake: taken => { recordButton.update({ label: t('● Start speaking') }); void send(taken); },
    onError: cause => { recordButton.update({ label: t('● Start speaking') }); status.textContent = ''; error.show(cause); },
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
    handsFreeStatus.textContent = state === 'listening' ? t('Hands-free: listening, say something…')
      : state === 'recording' ? t('Hands-free: recording; it will send after you pause.')
        : state === 'processing' ? t('Hands-free: processing…')
          : state === 'speaking' ? t('Hands-free: playing the answer; not listening meanwhile.')
            : state === 'error' ? t('Hands-free: something went wrong; use manual recording.')
              : t('Hands-free: paused.');
    pauseButton?.update({ label: state === 'listening' || state === 'recording' ? t('Pause hands-free') : t('Resume hands-free') });
    forceSendButton?.update({ disabled: state !== 'recording' });
    cancelTakeButton?.update({ disabled: state !== 'recording' });
    if (!handsFreeFailed) {
      recordButton.update({ label: state === 'listening' || state === 'recording' ? t('Pause hands-free') : t('Resume hands-free') });
    }
  }

  function resumeHandsFree() {
    if (!handsFree || handsFreeFailed || userPaused) return;
    handsFree.resume();
  }

  async function startHandsFree() {
    if (!handsFree || handsFreeFailed) return;
    handsFreeStatus.textContent = t('Hands-free: opening the microphone…');
    try {
      await handsFree.start();
    } catch (cause) {
      handsFreeFailed = true;
      handsFreeStatus.hidden = true;
      handsFreeLevel.hidden = true;
      handsFreeControls.hidden = true;
      recordButton.update({ label: t('● Start speaking') });
      error.show(cause);
    }
  }

  if (handsFree) {
    handsFreeStatus.hidden = false;
    handsFreeLevel.hidden = false;
    handsFreeControls.hidden = false;
    handsFreeHint.hidden = false;
    handsFreeHint.textContent = t('Hands-free is on: just speak; after about {seconds} s of silence the take is sent, and listening resumes when the answer finishes.', { seconds: (app.state.settings.vadSilenceMs / 1000).toFixed(1) });
    pauseButton = app.ui.button(handsFreeControls, t('Pause hands-free'), () => toggle(), signal, { variant: 'ghost' });
    forceSendButton = app.ui.button(handsFreeControls, t('Send now'), () => handsFree.forceSend(), signal, { variant: 'ghost', disabled: true });
    cancelTakeButton = app.ui.button(handsFreeControls, t('Discard this recording'), () => handsFree.cancel(), signal, { variant: 'ghost', disabled: true });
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

  /** Scores one learner turn with OpenPronounce after the reply has been played; the bubble shows a one-line result. */
  async function assessTurn(turn) {
    turn.localPending = true;
    render();
    try {
      // A conversation has no reference sentence: the transcript is only what the
      // ASR heard, not what the learner meant. Score it as free speech.
      const { assessment } = await app.call('local-free-assessment', {
        language: app.state.settings.targetLanguage,
        wavBase64: turn.wavBase64,
      });
      if (signal.aborted) return;
      turn.local = assessment;
    } catch (cause) {
      if (signal.aborted) return;
      turn.localError = cause?.message ?? String(cause);
    } finally {
      turn.localPending = false;
      if (!signal.aborted) render();
    }
  }

  /** The end screen: how many turns were spoken and the collected corrections. */
  function summary() {
    recorder.cancel();
    answers.stop();
    handsFree?.stop();
    const fixes = turns.flatMap(turn => turn.corrections ?? []);
    root.replaceChildren();
    const back = el('div', 'se-header');
    app.ui.button(back, t('← Back'), () => app.go({ name: 'home' }), signal, { variant: 'ghost' });
    root.append(back, el('h2', 'se-title', t('Conversation finished')));
    root.append(el('p', '', t('You spoke {count} times this conversation.', { count: turns.filter(turn => turn.role === 'user').length })));
    const local = turns.filter(turn => turn.local).map(turn => turn.local);
    if (local.length > 0) {
      root.append(el('p', 'se-label', t('Local pronunciation')));
      const localBox = el('div');
      renderLocalAssessment(localBox, aggregateLocal(local));
      root.append(localBox);
    }
    if (fixes.length === 0) root.append(el('p', 'se-muted', t('Nothing needed correcting.')));
    else {
      root.append(el('p', 'se-label', t('Phrases that can be improved')));
      const listNode = el('ul', 'se-corrections');
      for (const fix of fixes) listNode.append(el('li', '', correctionLine(fix)));
      root.append(listNode);
    }
    app.ui.button(root, t('Back to daily practice'), () => app.go({ name: 'home' }), signal, { variant: 'default' });
  }

  render();
  if (handsFree) void startHandsFree();
}
