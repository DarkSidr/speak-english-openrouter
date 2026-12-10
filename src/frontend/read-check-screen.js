import { el, errorLine, lifetime } from './dom.js';
import { passageDate } from './labels.js';
import { renderComparison } from './assessment-view.js';
import { renderLocalAssessment } from './local-assessment-view.js';
import { createTakeRecorder } from './take-recorder.js';
import { createBlobPlayer } from './sentence-player.js';
import { createAnswerPlayer } from './answer-player.js';
import { blobToWav } from './recorder.js';
import { toBase64 } from './wav.js';
import { openTeacherChat } from './lesson-start.js';
import { t } from './i18n.js';

// Two minutes is enough for two textbook dialogues and already a paid listening job.
const MAX_CHECK_MS = 120_000;
const TEACHER_RECORDS = 5;

const clock = ms => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

/** The one-line summary of a saved check: how much of the transcript matched, and the model's estimates. */
function summaryLine(record, { long = false } = {}) {
  if (record.local) {
    const score = typeof record.local.score === 'number' ? Math.round(record.local.score * 10) / 10 : '—';
    return long
      ? t('Local OpenPronounce · overall {score}% · accuracy {accuracy}% · fluency {fluency}%', {
        score,
        accuracy: typeof record.local.scores?.accuracy === 'number' ? Math.round(record.local.scores.accuracy) : '—',
        fluency: typeof record.local.scores?.fluency === 'number' ? Math.round(record.local.scores.fluency) : '—',
      })
      : t('Local score {score}%', { score });
  }
  const parts = [];
  if (typeof record.comparison?.matchRate === 'number') {
    parts.push(t('Transcript word match {percent}%', { percent: Math.round(record.comparison.matchRate * 100) }));
  }
  if (record.feedback) {
    parts.push(long
      ? t('AI estimates · accuracy {accuracy}% · fluency {fluency}% · completeness {completeness}%', { accuracy: record.feedback.accuracy, fluency: record.feedback.fluency, completeness: record.feedback.completeness })
      : t('AI estimates {accuracy}/{fluency}/{completeness}', { accuracy: record.feedback.accuracy, fluency: record.feedback.fluency, completeness: record.feedback.completeness }));
  }
  return parts.join(' · ');
}

/** One check as it is shown after it finishes and again when its history entry is opened. */
function renderCheck(parent, record) {
  const box = el('div', 'se-feedback-box');
  box.append(el('p', 'se-label', t('Check result · {date}', { date: passageDate(record.createdAt) })));
  if (record.local) {
    const local = el('div');
    renderLocalAssessment(local, record.local);
    box.append(local);
    if (record.recording) {
      box.append(el('p', 'se-muted', t('Recording {seconds} s · peak level {peak}%', { seconds: record.recording.seconds, peak: record.recording.peakPercent })));
    }
    parent.replaceChildren(box);
    return;
  }
  if (record.feedback) {
    const scores = el('div', 'se-scores');
    scores.append(
      el('span', 'se-score', t('Accuracy {value}%', { value: record.feedback.accuracy })),
      el('span', 'se-score', t('Fluency {value}%', { value: record.feedback.fluency })),
      el('span', 'se-score', t('Completeness {value}%', { value: record.feedback.completeness })),
    );
    box.append(scores);
  }
  if (record.comparison) {
    const comparison = el('div');
    renderComparison(comparison, record.comparison, record.language);
    box.append(comparison);
  }
  if (record.feedback?.summary) box.append(el('p', '', record.feedback.summary));
  if (record.feedback?.words?.length > 0) {
    box.append(el('p', 'se-label', t('What to improve')));
    const list = el('ul', 'se-word-list');
    for (const item of record.feedback.words) {
      const detail = [item.heardAs === '' ? '' : t('heard as {heard}', { heard: item.heardAs }), item.tip].filter(Boolean).join(' — ');
      list.append(el('li', '', detail === '' ? item.word : `${item.word} · ${detail}`));
    }
    box.append(list);
  }
  if (record.recording) {
    box.append(el('p', 'se-muted', t('Recording {seconds} s · peak level {peak}%', { seconds: record.recording.seconds, peak: record.recording.peakPercent })));
  }
  parent.replaceChildren(box);
}

/** The text of the message that opens a teacher session: the latest checks and their weak spots. */
function teacherPrompt(records) {
  const count = Math.min(records.length, TEACHER_RECORDS);
  const lines = [t('Here are the results of my last {count} read-aloud checks. Please make exercises for these weak spots, and correct my pronunciation while I read.', { count }), ''];
  for (const record of records.slice(0, TEACHER_RECORDS)) {
    lines.push(`— ${passageDate(record.createdAt)} · ${summaryLine(record, { long: true })}`);
    lines.push(record.text.length > 400 ? `${record.text.slice(0, 400)}…` : record.text);
    if (record.local) {
      const heard = (record.local.errors ?? []).map(item => (item.missing
        ? t('{word}: not said', { word: item.word })
        : t('{word}: expected /{expected}/, heard /{heard}/', { word: item.word, expected: item.expected || '—', heard: item.heard || '—' })));
      if (heard.length > 0) lines.push(t('Weak spots: {words}', { words: heard.join('; ') }));
      lines.push('');
      continue;
    }
    if (record.feedback?.summary) lines.push(record.feedback.summary);
    const words = (record.feedback?.words ?? []).map(item => [item.word, item.heardAs ? `→ ${item.heardAs}` : '', item.tip].filter(Boolean).join(' '));
    if (words.length > 0) lines.push(t('Weak spots: {words}', { words: words.join('; ') }));
    lines.push('');
  }
  return lines.join('\n');
}

/**
 * Read a fragment aloud: the take is transcribed and compared with the text word
 * by word, an audio model says what to improve, and the result is kept so the
 * weak spots can be taken to the teacher later.
 */
export function readCheckScreen(app, root, signal) {
  const { settings, secrets } = app.state;
  const localOnly = settings.localAssessment && settings.readCheckSource === 'local';
  const ready = localOnly || (Boolean(secrets.openRouterKey) && settings.sttModel !== '' && settings.feedbackModel !== '');
  const ownTakes = createBlobPlayer(signal);
  const examplePlayer = createAnswerPlayer(signal);
  let take = null;
  let busy = false;
  let exampleBusy = false;
  let lastExample = null;
  let lastWavBase64 = null;
  let localScope = lifetime(signal);
  let ticker = null;
  // The history's buttons are rebuilt after every check; the previous ones are disposed with this scope.
  let historyScope = lifetime(signal);

  const header = el('div', 'se-header');
  app.ui.button(header, t('← Back'), () => app.go({ name: 'home' }), signal, { variant: 'ghost' });
  header.append(el('span', 'se-muted', t('Read-aloud check · CEFR {level}', { level: settings.cefrLevel })));
  const intro = el('p', 'se-muted', localOnly
    ? t('Read a fragment aloud: OpenPronounce on this computer scores it and shows the words and sounds it heard differently. Every check is saved, so you can take the weak spots to the AI teacher later.')
    : t('Read a fragment aloud: the transcript marks the words you were heard saying differently, and an AI coach lists what to improve. Every check is saved, so you can take the weak spots to the AI teacher later.'));
  const card = el('div', 'se-card');
  const source = el('div', 'se-field');
  const sourceSelect = el('select', 'se-select');
  const text = el('textarea', 'se-input se-check-text');
  text.rows = 6;
  text.maxLength = 3000;
  text.placeholder = t('Paste a dialogue or a short text from your textbook…');
  text.setAttribute('aria-label', t('Text to read'));
  source.append(el('span', 'se-label', t('Text to read')), sourceSelect, text);
  const actions = el('div', 'se-actions');
  const status = el('p', 'se-status');
  card.append(source, actions);
  const result = el('div', 'se-result');
  const localResult = el('div', 'se-local');
  const historyBox = el('div', 'se-check-history');
  const exampleNote = el('p', 'se-muted');
  card.append(exampleNote);
  root.append(header, intro, card, status, result, localResult, historyBox);
  const error = errorLine(root);

  const placeholder = el('option', '', t('— Type your own —'));
  placeholder.value = '';
  sourceSelect.append(placeholder);
  for (const passage of app.state.passages) {
    const option = el('option', '', passage.sentences[0]?.target ?? passage.source);
    option.value = passage.id;
    sourceSelect.append(option);
  }
  if (app.state.passages.length === 0) sourceSelect.hidden = true;

  const selectedPassage = () => app.state.passages.find(item => item.id === sourceSelect.value) ?? null;
  const language = () => selectedPassage()?.targetLanguage ?? app.state.settings.targetLanguage;

  sourceSelect.addEventListener('change', () => {
    const passage = selectedPassage();
    if (passage) text.value = passage.sentences.map(sentence => sentence.target).join(' ');
    error.clear();
    updateExampleButton();
  });
  text.addEventListener('input', () => updateExampleButton());

  if (!ready) {
    const notice = el('div', 'se-notice');
    notice.append(el('p', '', t('Fill in the key, a transcription model and a pronunciation-analysis model to check a reading.')));
    app.ui.button(notice, t('Open settings'), () => app.ctx.app.openSettings(), signal);
    root.insertBefore(notice, intro);
  }

  const stopClock = () => { clearInterval(ticker); ticker = null; };
  signal.addEventListener('abort', stopClock, { once: true });

  const exampleMatches = value => Boolean(lastExample
    && lastExample.text === value
    && lastExample.modelId === app.state.settings.ttsModel
    && lastExample.voice === app.state.settings.ttsVoice);

  function exampleLabel(value) {
    return exampleMatches(value) ? t('▶ Play the example again') : t('▶ Example (AI voice)');
  }

  function updateExampleButton() {
    const value = text.value.trim();
    const canAsk = ready && app.state.settings.ttsModel !== '' && value !== '' && !busy && !exampleBusy && !recorder.isRecording();
    if (exampleButton) exampleButton.update({ disabled: !canAsk, label: exampleLabel(value) });
    exampleNote.textContent = app.state.settings.ttsModel === ''
      ? t('Choose a speech model in settings to hear an example.')
      : t('The example is read by your speech model and voice; generating it costs credit.');
  }

  async function playExample() {
    if (busy || exampleBusy) return;
    const value = text.value.trim();
    if (value === '') { error.show(new Error(t('Paste or type the text to read aloud first.'))); return; }
    if (app.state.settings.ttsModel === '') { error.show(new Error(t('No speech model is selected. Choose one in the plugin settings.'))); return; }
    error.clear();
    if (exampleMatches(value)) {
      exampleBusy = true;
      updateExampleButton();
      recordButton.update({ disabled: true });
      status.textContent = t('Playing the example…');
      try { await examplePlayer.play(lastExample.base64, lastExample.mime); }
      catch (cause) { if (!signal.aborted) error.show(cause); }
      finally {
        exampleBusy = false;
        status.textContent = '';
        if (!signal.aborted) { recordButton.update({ disabled: false }); updateExampleButton(); }
      }
      return;
    }
    exampleBusy = true;
    updateExampleButton();
    recordButton.update({ disabled: true });
    status.textContent = t('Generating the example with the AI voice…');
    try {
      const audio = await app.call('read-check-example', { text: value });
      if (signal.aborted) return;
      lastExample = { text: value, ...audio };
      status.textContent = t('Playing the example…');
      updateExampleButton();
      await examplePlayer.play(audio.base64, audio.mime);
    } catch (cause) {
      if (!signal.aborted) error.show(cause);
    } finally {
      exampleBusy = false;
      status.textContent = '';
      if (!signal.aborted) { recordButton.update({ disabled: false }); updateExampleButton(); }
    }
  }

  async function score(taken) {
    if (busy) return;
    const value = text.value.trim();
    if (value === '') { error.show(new Error(t('Paste or type the text to read aloud first.'))); return; }
    busy = true;
    stopClock();
    updateExampleButton();
    recordButton.update({ disabled: true, label: t('● Start reading') });
    status.textContent = t('Preparing the recording…');
    error.clear();
    try {
      const { wav } = await blobToWav(taken.blob);
      if (signal.aborted) return;
      lastWavBase64 = toBase64(wav);
      status.textContent = localOnly ? t('Scoring with OpenPronounce…') : t('Transcribing and analysing… every part of this costs credit.');
      const { record, state } = localOnly
        ? await app.call('local-read-check', { text: value, language: language(), wavBase64: lastWavBase64 })
        : await app.call('score-read-check', { text: value, language: language(), wavBase64: lastWavBase64 });
      if (signal.aborted) return;
      app.setState(state);
      status.textContent = '';
      renderCheck(result, record);
      if (!localOnly) renderLocalAction(record);
      renderHistory();
    } catch (cause) {
      if (signal.aborted) return;
      status.textContent = '';
      error.show(cause);
    } finally {
      busy = false;
      if (!signal.aborted) { recordButton.update({ disabled: false }); updateExampleButton(); }
    }
  }

  const recorder = createTakeRecorder({
    signal,
    onStart: () => {
      examplePlayer.stop();
      updateExampleButton();
      const startedAt = performance.now();
      recordButton.update({ label: t('■ Finish reading') });
      status.textContent = t('Recording {time}', { time: clock(0) });
      ticker = setInterval(() => { status.textContent = t('Recording {time}', { time: clock(performance.now() - startedAt) }); }, 500);
    },
    onTake: taken => {
      ownTakes.stop();
      take = taken;
      ownButton.update({ disabled: false });
      recordButton.update({ label: t('● Start reading') });
      void score(taken);
    },
    onError: cause => {
      stopClock();
      recordButton.update({ label: t('● Start reading') });
      status.textContent = '';
      updateExampleButton();
      error.show(cause);
    },
  });

  function toggle() {
    if (busy || exampleBusy) return;
    if (recorder.isRecording()) return recorder.stop();
    if (text.value.trim() === '') { error.show(new Error(t('Paste or type the text to read aloud first.'))); return; }
    error.clear();
    result.replaceChildren();
    localScope.abort();
    localScope = lifetime(signal);
    localResult.replaceChildren();
    lastWavBase64 = null;
    ownTakes.stop();
    examplePlayer.stop();
    return recorder.start(MAX_CHECK_MS);
  }

  const recordButton = app.ui.button(actions, t('● Start reading'), () => void toggle(), signal, { variant: 'default', disabled: !ready });
  const ownButton = app.ui.button(actions, t('▶ My recording'), async () => {
    if (!take) return;
    try { await ownTakes.play(take.blob); }
    catch (cause) { if (!signal.aborted) error.show(cause); }
  }, signal, { disabled: true });
  const exampleButton = app.ui.button(actions, t('▶ Example (AI voice)'), () => void playExample(), signal, { variant: 'ghost' });

  function renderLocalAction(record) {
    localScope.abort();
    localScope = lifetime(signal);
    localResult.replaceChildren();
    if (!app.state.settings.localAssessment || app.state.settings.readCheckSource !== 'both' || lastWavBase64 === null) return;
    app.ui.button(localResult, t('Assess locally (free)'), async () => {
      localResult.replaceChildren(el('p', 'se-muted', t('Assessing with OpenPronounce…')));
      try {
        const { assessment } = await app.call('local-pronunciation-assessment', { text: record.text, language: record.language, wavBase64: lastWavBase64 });
        if (signal.aborted) return;
        renderLocalAssessment(localResult, assessment);
      } catch (cause) {
        if (signal.aborted) return;
        localResult.replaceChildren();
        error.show(cause);
      }
    }, localScope.signal, { variant: 'ghost' });
  }

  function renderHistory() {
    historyScope.abort();
    historyScope = lifetime(signal);
    historyBox.replaceChildren();
    const records = app.state.readChecks ?? [];
    if (records.length === 0) return;
    const title = el('div', 'se-header');
    title.append(el('h3', 'se-subtitle', t('Check history')));
    const tools = el('div', 'se-actions');
    title.append(tools);
    historyBox.append(title);
    if (app.state.lessonAvailable) {
      app.ui.button(tools, t('Take the weak spots to the teacher'), async () => {
        error.clear();
        try { await openTeacherChat(app, teacherPrompt(records), signal); }
        catch (cause) { if (!signal.aborted) error.show(cause); }
      }, historyScope.signal, { variant: 'default' });
    }
    app.ui.confirmButton(tools, t('Clear check history'), async () => {
      error.clear();
      try { app.setState(await app.call('clear-read-checks')); if (!signal.aborted) renderHistory(); }
      catch (cause) { if (!signal.aborted) error.show(cause); }
    }, historyScope.signal, { variant: 'ghost' });
    for (const record of records) {
      const item = el('details', 'se-check-entry');
      const summary = el('summary');
      const preview = record.text.length > 70 ? `${record.text.slice(0, 70)}…` : record.text;
      summary.append(el('span', '', preview), el('span', 'se-muted', summaryLine(record)));
      item.append(summary);
      const body = el('div');
      renderCheck(body, record);
      item.append(body);
      historyBox.append(item);
    }
  }

  renderHistory();
  updateExampleButton();
  if (!ready) recordButton.update({ disabled: true });
}
