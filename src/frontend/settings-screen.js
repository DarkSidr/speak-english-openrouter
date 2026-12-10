import { el, errorLine, errorText, lifetime } from './dom.js';
import { recordWavFor } from './recorder.js';
import { toBase64 } from './wav.js';
import { renderComparison } from './assessment-view.js';
import { mark, t } from './i18n.js';
import { LANGUAGES } from './languages.js';
import { languageRows } from './language-pair.js';

const MIC_TEST_SENTENCE = "I'll tell him about it.";
const MIC_TEST_MS = 4000;
const VOICE_SAME = '';

/** One key: whether it is set, a field to paste a new one, save and clear. The stored value is never shown. */
function secretRow(env, parent, name, label, after) {
  const row = el('div', 'se-secret');
  const status = el('span', 'se-secret-status');
  const input = el('input', 'se-input');
  input.type = 'password';
  input.autocomplete = 'off';
  input.placeholder = t('Paste the key');
  input.setAttribute('aria-label', label);
  const heading = el('div', 'se-secret-heading');
  heading.append(el('span', 'se-label', label), status);
  const controls = el('div', 'se-actions');
  controls.append(input);
  // The stored value is never sent back to the page, so the field is empty even when a key is set.
  const hint = el('p', 'se-muted se-secret-hint', t('The field clears after saving and the key is never shown again; use "Check the key" below to verify it.'));
  row.append(heading, controls, hint);
  parent.append(row);
  env.ui.button(controls, t('Save'), env.guarded(async () => {
    env.apply(await env.ctx.call('set-secret', { name, value: input.value }));
    input.value = '';
  }), env.signal);
  env.ui.button(controls, t('Clear'), env.guarded(async () => env.apply(await env.ctx.call('clear-secret', { name }))), env.signal, { variant: 'ghost' });
  if (after) after(controls, row);
  return state => {
    status.textContent = state.secrets[name] ? t('Set') : t('Not set');
    status.classList.toggle('se-set', state.secrets[name]);
  };
}

/** A labelled text field used for the manual model/voice entry and for search boxes. */
function field(labelText, placeholder) {
  const wrap = el('label', 'se-field');
  const label = el('span', 'se-label', labelText);
  const input = el('input', 'se-input');
  input.type = 'text';
  input.autocomplete = 'off';
  if (placeholder) input.placeholder = placeholder;
  wrap.append(label, input);
  return { wrap, input };
}

function selectField(labelText) {
  const wrap = el('label', 'se-field');
  const label = el('span', 'se-label', labelText);
  const select = el('select', 'se-select');
  wrap.append(label, select);
  return { wrap, select };
}

/** Plays base64 audio once, stopping when the page goes away. */
function playOnce(base64, mime, signal) {
  const audio = new Audio(`data:${mime};base64,${base64}`);
  const stop = () => { audio.pause(); audio.removeAttribute('src'); };
  signal.addEventListener('abort', stop, { once: true });
  return audio.play().then(() => new Promise(resolve => audio.addEventListener('ended', resolve, { once: true })));
}

function settingsRows(env, settings) {
  const save = async patch => {
    try { env.apply(await env.ctx.call('save-settings', patch)); env.error.clear(); }
    catch (cause) { env.error.show(cause); throw cause; }
  };
  const row = (key, label, value, type, extras = {}, parse = input => input) => ({ key, label, value, type, ...extras, onChange: input => save({ [key]: parse(input) }) });
  const readsByChar = LANGUAGES[settings.nativeLanguage].readBy === 'char';
  return [
    ...languageRows(settings, save),
    row('dailyReviewLimit', t('Daily review limit (reviews)'), settings.dailyReviewLimit, 'number', { min: 1, max: 500, step: 1 }, Number),
    row('retention', t('Target retention (%)'), Math.round(settings.retention * 100), 'number', { min: 70, max: 99, step: 1 }, input => Number(input) / 100),
    row('readingSpeed', readsByChar ? t('Reading speed (characters per second)') : t('Reading speed (words per second)'), settings.readingSpeed, 'number', {
      min: 1, max: 20, step: 1,
      description: readsByChar ? t('Start limit = characters of the cue in your language ÷ reading speed + thinking time. Changing your language resets this to the default.') : t('Start limit = words of the cue in your language ÷ reading speed + thinking time. Changing your language resets this to the default.'),
    }, Number),
    row('startAllowanceSeconds', t('Thinking time (seconds)'), settings.startAllowanceSeconds, 'number', { min: 0, max: 30, step: 1 }, Number),
    row('speakingTimeFactor', t('Speaking limit (times the reference length)'), settings.speakingTimeFactor, 'number', { min: 1, max: 5, step: 0.5 }, Number),
    row('cefrLevel', t('Conversation level (CEFR)'), settings.cefrLevel, 'dropdown', { description: t('The difficulty the free-conversation partner aims at.'), options: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'].map(level => ({ value: level, label: level })) }),
    row('readCheckSource', t('Read-aloud check assessment'), settings.readCheckSource, 'dropdown', {
      description: t('Local only uses OpenPronounce on this computer and no OpenRouter credit. Both keeps the AI check and offers local on demand.'),
      options: [
        { value: 'ai', label: t('OpenRouter AI only') },
        { value: 'both', label: t('OpenRouter AI, with local on demand') },
        { value: 'local', label: t('Local OpenPronounce only') },
      ],
    }),
    row('explainAfterFailures', t('Misses before an explanation is suggested'), settings.explainAfterFailures, 'number', { min: 1, max: 20, step: 1 }, Number),
    row('handsFree', t('Hands-free mode'), settings.handsFree, 'toggle', { description: t('Start and end the recording automatically: a pause submits the take. Currently used for shadowing, recall and free conversation.') }),
    row('vadSilenceMs', t('Submit after silence (ms)'), settings.vadSilenceMs, 'number', { min: 500, max: 5000, step: 100, description: t('In hands-free mode, a pause this long counts as the end of a take.') }, Number),
    row('vadMinSpeechMs', t('Minimum speech (ms)'), settings.vadMinSpeechMs, 'number', { min: 100, max: 2000, step: 50, description: t('Shorter sounds are ignored as noise.') }, Number),
    row('vadSensitivity', t('Speech detection sensitivity'), settings.vadSensitivity, 'dropdown', {
      options: [{ value: 'low', label: t('Low (noisy room)') }, { value: 'medium', label: t('Medium') }, { value: 'high', label: t('High (quiet room)') }],
    }),
    row('vadMaxMs', t('Maximum recording (ms)'), settings.vadMaxMs, 'number', { min: 10000, max: 300000, step: 5000, description: t('A take is sent at the latest after this long.') }, Number),
    row('vadPreRollMs', t('Pre-roll buffer (ms)'), settings.vadPreRollMs, 'number', { min: 0, max: 2000, step: 50, description: t('Audio kept from before the detected speech start, so the first words are not cut off.') }, Number),
  ];
}

/** OpenPronounce on this computer: off by default, with the local service URL and a connection test. */
function localSection(env, parent) {
  const note = el('p', 'se-muted', t('OpenPronounce runs on this computer: no OpenRouter credit is used and the recording stays local. Start the local service before checking.'));
  const toggleLabel = el('label', 'se-radio');
  const toggle = el('input');
  toggle.type = 'checkbox';
  toggleLabel.append(toggle, t('Use OpenPronounce for pronunciation scores'));
  const autoLabel = el('label', 'se-radio');
  const auto = el('input');
  auto.type = 'checkbox';
  autoLabel.append(auto, t('Assess every speaking take locally without pressing a button'));
  const urlField = el('label', 'se-field');
  const urlInput = el('input', 'se-input');
  urlInput.type = 'url';
  urlInput.placeholder = 'http://127.0.0.1:8765';
  urlField.append(el('span', 'se-label', t('Local service URL')), urlInput);
  const actions = el('div', 'se-actions');
  const serviceStatus = el('p', 'se-muted');
  const status = el('p', 'se-muted');
  parent.append(note, toggleLabel, autoLabel, urlField, actions, serviceStatus, status);
  const save = patch => env.guarded(async () => env.apply(await env.ctx.call('save-settings', patch)))();
  toggle.addEventListener('change', () => void save({ localAssessment: toggle.checked }));
  auto.addEventListener('change', () => void save({ autoLocalAssessment: auto.checked }));
  urlInput.addEventListener('change', () => void save({ localAssessmentUrl: urlInput.value.trim() }));
  const setServiceStatus = active => {
    serviceStatus.textContent = active ? t('OpenPronounce service: running.') : t('OpenPronounce service: stopped.');
    startButton.update({ disabled: active });
    stopButton.update({ disabled: !active });
  };
  const refreshServiceStatus = async () => {
    try {
      const { active } = await env.ctx.call('local-service-status');
      if (!env.signal.aborted) setServiceStatus(active);
    } catch { /* The status line is only a hint; the test button reports real failures. */ }
  };
  const control = async action => {
    status.textContent = action === 'start' ? t('Starting OpenPronounce…') : t('Stopping OpenPronounce…');
    try {
      const { active } = await env.ctx.call('local-service-control', { action });
      if (env.signal.aborted) return;
      setServiceStatus(active);
      status.textContent = active ? t('The service is running; the first check may wait for the models to load.') : t('The service is stopped.');
    } catch (cause) {
      if (!env.signal.aborted) env.error.show(cause);
    }
  };
  const startButton = env.ui.button(actions, t('Start OpenPronounce'), () => void control('start'), env.signal);
  const stopButton = env.ui.button(actions, t('Stop OpenPronounce'), () => void control('stop'), env.signal, { variant: 'ghost' });
  env.ui.button(actions, t('Test the local service'), async () => {
    status.textContent = t('Checking the local service…');
    try {
      const { health } = await env.ctx.call('test-local-assessment');
      status.textContent = t('OpenPronounce {version} is running; languages: {languages}.', { version: health.version, languages: (health.languages ?? []).join(', ') });
    } catch (cause) {
      status.textContent = '';
      if (!env.signal.aborted) env.error.show(cause);
    }
  }, env.signal);
  const update = state => {
    toggle.checked = state.settings.localAssessment;
    auto.checked = state.settings.autoLocalAssessment;
    urlInput.value = state.settings.localAssessmentUrl;
  };
  update(env.state());
  void refreshServiceStatus();
  return update;
}

/** Translation model: follow the app's cheap slot, or pick one for this plugin. */
function modelSection(env, parent) {
  const toggleSlot = el('div');
  const pickerSlot = el('div', 'se-model-picker');
  parent.append(toggleSlot, pickerSlot);
  const save = patch => env.guarded(async () => env.apply(await env.ctx.call('save-settings', patch)))();
  let choosing = false;
  const toggleRow = settings => ({
    key: 'followCheap', label: t('Model for translation and explanation'), description: t('Follow the app\'s cheap slot'), type: 'toggle', value: !settings.modelOverride && !choosing,
    onChange: async follow => {
      choosing = !follow;
      if (follow) await save({ modelOverride: null });
      else update(env.state());
    },
  });
  const toggle = env.ui.widget(env.ctx.ui.mountSettingsRows(toggleSlot, { rows: [toggleRow(env.state().settings)] }, { signal: env.signal }), env.signal);
  const picker = env.ui.widget(env.ctx.ui.mountModelPicker(pickerSlot, {
    value: env.state().settings.modelOverride ?? undefined,
    onChange: async value => { choosing = false; await save({ modelOverride: value }); },
  }, { signal: env.signal }), env.signal);
  function update(state) {
    toggle.update({ rows: [toggleRow(state.settings)] });
    picker.update({ value: state.settings.modelOverride ?? undefined });
    pickerSlot.hidden = !state.settings.modelOverride && !choosing;
  }
  return update;
}

const optionsFor = (items, current, labelOf) => {
  const options = [];
  if (current === '' || items.every(item => item.id !== current)) options.push({ value: '', label: t('(not selected)') });
  for (const item of items) options.push({ value: item.id, label: labelOf(item) });
  if (current !== '' && items.every(item => item.id !== current)) options.push({ value: current, label: t('{id} (not in the current catalog)', { id: current }) });
  return options;
};

function fillSelect(select, options, value) {
  select.replaceChildren(...options.map(option => {
    const node = el('option', '', option.label);
    node.value = option.value;
    return node;
  }));
  select.value = value;
}

/**
 * The OpenRouter speech settings: one key, the catalogs of synthesis and
 * transcription models, the voices of the selected synthesis model, and the
 * explicit test actions. The catalog is public, so it loads before a key is set;
 * the key is only needed for paid calls.
 */
function speechSection(env, parent) {
  const root = el('div', 'se-speech');
  parent.append(root);
  const catalogLine = el('p', 'se-muted', t('Loading the model catalog…'));
  const catalogActions = el('div', 'se-actions');
  const keyActions = el('div', 'se-actions se-key-test');
  const keyResult = el('p', 'se-muted se-key-result');
  root.append(catalogLine, catalogActions, keyActions, keyResult);

  const ttsSub = el('div', 'se-subsection');
  const ttsTitle = el('h4', 'se-subtitle', t('Speech synthesis (TTS)'));
  const ttsField = selectField(t('Speech model'));
  ttsField.select.className = 'se-select';
  const ttsSearch = field(t('Search synthesis models'), t('Filter by name or id'));
  const ttsManual = field(t('Or type a model id'), 'author/model');
  const ttsManualSave = el('div', 'se-actions');
  ttsManualSave.append();
  const ttsInfo = el('p', 'se-muted');
  const voiceField = selectField(t('Voice'));
  const voiceManual = field(t('Or type a voice id'), t('A voice id published by the model'));
  const voiceManualSave = el('div', 'se-actions');
  const questionField = selectField(t('Voice for questions'));
  ttsSub.append(ttsTitle, ttsSearch.wrap, ttsField.wrap, ttsManual.wrap, ttsManualSave, ttsInfo, voiceField.wrap, voiceManual.wrap, voiceManualSave, questionField.wrap);
  root.append(ttsSub);

  const sttSub = el('div', 'se-subsection');
  const sttTitle = el('h4', 'se-subtitle', t('Transcription (STT)'));
  const sttField = selectField(t('Transcription model'));
  const sttSearch = field(t('Search transcription models'), t('Filter by name or id'));
  const sttManual = field(t('Or type a model id'), 'author/model');
  const sttManualSave = el('div', 'se-actions');
  const sttInfo = el('p', 'se-muted');
  sttSub.append(sttTitle, sttSearch.wrap, sttField.wrap, sttManual.wrap, sttManualSave, sttInfo, el('p', 'se-muted', t('Some transcription models also report how sure they were of each word. When they do, the plugin marks uncertain words; Azure LLM Speech is one such model.')));
  root.append(sttSub);

  const feedbackSub = el('div', 'se-subsection');
  const feedbackTitle = el('h4', 'se-subtitle', t('Pronunciation analysis (AI, experimental)'));
  const feedbackNote = el('p', 'se-muted', t('The recording is sent to the multimodal model you choose; it estimates pronunciation, fluency and completeness and points out problems. Both shadowing and the read-aloud check use this model. These are the model\'s estimates, not calibrated scores, and every analysis costs credit.'));
  const feedbackField = selectField(t('Pronunciation analysis model'));
  const feedbackSearch = field(t('Search pronunciation-analysis models'), t('Filter by name or id'));
  const feedbackManual = field(t('Or type a model id'), 'author/model');
  const feedbackManualSave = el('div', 'se-actions');
  const feedbackInfo = el('p', 'se-muted');
  const feedbackAutoLabel = el('label', 'se-radio');
  const feedbackAutoInput = el('input');
  feedbackAutoInput.type = 'checkbox';
  feedbackAutoLabel.append(feedbackAutoInput, t('Analyse every submitted take automatically (AI, costs credit)'));
  feedbackAutoLabel.hidden = true;
  const feedbackAutoNote = el('p', 'se-muted', t('When this is on, every scored shadowing take is sent to the pronunciation-analysis model automatically, with no button click. Each analysis makes one paid request.'));
  feedbackAutoNote.hidden = true;
  feedbackSub.append(feedbackTitle, feedbackNote, feedbackSearch.wrap, feedbackField.wrap, feedbackManual.wrap, feedbackManualSave, feedbackInfo, feedbackAutoLabel, feedbackAutoNote);
  root.append(feedbackSub);

  const testsTitle = el('h4', 'se-subtitle', t('Tests'));
  const tests = el('div', 'se-actions');
  const testsResult = el('div', 'se-test-result');
  root.append(testsTitle, tests, testsResult);

  let catalog = null;
  let filterTts = '';
  let filterStt = '';
  let filterFeedback = '';
  let voices = null;
  let voiceUnknown = false;

  const save = async patch => {
    try { env.apply(await env.ctx.call('save-settings', patch)); env.error.clear(); return true; }
    catch (cause) { env.error.show(cause); return false; }
  };
  feedbackAutoInput.addEventListener('change', () => { void save({ autoFeedback: feedbackAutoInput.checked }); });
  const matchesFilter = (model, filter) => filter === '' || model.id.toLowerCase().includes(filter) || model.name.toLowerCase().includes(filter);
  const modelOptions = kind => {
    if (kind === 'feedback') return (catalog?.feedback ?? []).filter(model => matchesFilter(model, filterFeedback.trim().toLowerCase()));
    const items = kind === 'tts' ? (catalog?.tts ?? []).filter(model => model.playableFormats?.length > 0) : (catalog?.stt ?? []);
    return items.filter(model => matchesFilter(model, (kind === 'tts' ? filterTts : filterStt).trim().toLowerCase()));
  };
  const ttsLabel = model => `${model.name} — ${model.id}${model.formats?.length ? ` · ${model.formats.join('/')}` : ''}`;
  const sttLabel = model => `${model.name} — ${model.id}`;
  const feedbackLabel = model => `${model.name} — ${model.id}`;

  /** A voice belongs to one model: changing the model resets the voice to one the new model publishes. */
  async function selectTtsModel(modelId) {
    let nextVoice = '';
    try {
      const loaded = await env.ctx.call('get-tts-voices', { modelId });
      nextVoice = loaded.voices?.[0] ?? '';
    } catch { nextVoice = ''; }
    if (await save({ ttsModel: modelId, ttsVoice: nextVoice })) await loadVoices(modelId);
  }

  async function loadVoices(modelId, { keep = true } = {}) {
    voices = null;
    voiceUnknown = false;
    if (modelId === '') { renderVoices(keep); return; }
    try {
      const loaded = await env.ctx.call('get-tts-voices', { modelId });
      voices = loaded.voices;
      voiceUnknown = loaded.voiceUnknown;
    } catch {
      voices = [];
      voiceUnknown = false;
    }
    renderVoices(keep);
  }

  function renderVoices(keep) {
    const settings = env.state().settings;
    const model = catalog?.tts?.find(item => item.id === settings.ttsModel) ?? null;
    const voiceChange = async () => {
      const value = voiceField.select.value;
      voiceManual.input.value = value;
      await save({ ttsVoice: value });
    };
    if (voiceField.select.onChangeBound !== true) {
      voiceField.select.onChangeBound = true;
      voiceField.select.addEventListener('change', () => void voiceChange());
    }
    if (settings.ttsModel === '') {
      voiceField.wrap.hidden = true;
      voiceManual.wrap.hidden = true;
      questionField.wrap.hidden = true;
      ttsInfo.textContent = '';
      return;
    }
    voiceField.wrap.hidden = voiceUnknown || !(voices?.length > 0);
    voiceManual.wrap.hidden = !voiceUnknown;
    questionField.wrap.hidden = voiceUnknown || !(voices?.length > 0);
    if (voices?.length > 0) {
      fillSelect(voiceField.select, [
        { value: '', label: t('(default voice)') },
        ...voices.map(voice => ({ value: voice, label: voice })),
      ], voices.includes(settings.ttsVoice) ? settings.ttsVoice : '');
    }
    voiceManual.input.value = voiceUnknown ? settings.ttsVoice : '';
    if (voices?.length > 0) {
      fillSelect(questionField.select, [
        { value: VOICE_SAME, label: t('Same as the voice above') },
        ...voices.map(voice => ({ value: voice, label: voice })),
      ], settings.questionVoice);
      if (questionField.select.onChangeBound !== true) {
        questionField.select.onChangeBound = true;
        questionField.select.addEventListener('change', () => void save({ questionVoice: questionField.select.value }));
      }
    }
    const parts = [];
    if (model?.description) parts.push(model.description);
    if (model?.speed) parts.push(t('The model supports speed {min}–{max}×; the plugin slows playback itself and does not send a speed.', { min: model.speed.min, max: model.speed.max }));
    if (voices?.length > 0) parts.push(t('{count} voices are published; only this model\'s own voices can be used.', { count: voices.length }));
    if (voiceUnknown) parts.push(t('This model publishes no voice list; enter a voice id from the provider\'s documentation.'));
    if (model && model.formats?.length > 0 && !model.playableFormats?.length) parts.push(t('This model returns only PCM audio, which the plugin cannot store or play. Choose another model.'));
    ttsInfo.textContent = parts.join(' ');
  }

  function renderTts() {
    const settings = env.state().settings;
    if (catalog === null) {
      ttsField.wrap.hidden = true;
      ttsSearch.wrap.hidden = true;
      ttsManual.wrap.hidden = false;
      ttsManual.input.value = settings.ttsModel;
      fillSelect(ttsField.select, [], '');
      renderVoices();
      return;
    }
    ttsField.wrap.hidden = false;
    ttsSearch.wrap.hidden = false;
    ttsManual.wrap.hidden = false;
    ttsManual.input.value = settings.ttsModel;
    fillSelect(ttsField.select, optionsFor(modelOptions('tts'), settings.ttsModel, ttsLabel), settings.ttsModel);
    ttsField.select.onchange = async () => {
      const modelId = ttsField.select.value;
      if (modelId === settings.ttsModel) return;
      await selectTtsModel(modelId);
    };
    ttsSearch.input.oninput = () => { filterTts = ttsSearch.input.value; renderTts(); };
    renderVoices();
  }

  function renderStt() {
    const settings = env.state().settings;
    if (catalog === null) {
      sttField.wrap.hidden = true;
      sttSearch.wrap.hidden = true;
      sttManual.wrap.hidden = false;
    } else {
      sttField.wrap.hidden = false;
      sttSearch.wrap.hidden = false;
      sttManual.wrap.hidden = false;
      fillSelect(sttField.select, optionsFor(modelOptions('stt'), settings.sttModel, sttLabel), settings.sttModel);
      sttField.select.onchange = () => void save({ sttModel: sttField.select.value });
      sttSearch.input.oninput = () => { filterStt = sttSearch.input.value; renderStt(); };
    }
    sttManual.input.value = settings.sttModel;
    const model = catalog?.stt?.find(item => item.id === settings.sttModel) ?? null;
    sttInfo.textContent = model ? model.description : '';
  }

  function renderFeedback() {
    const settings = env.state().settings;
    if (catalog === null) {
      feedbackField.wrap.hidden = true;
      feedbackSearch.wrap.hidden = true;
      feedbackManual.wrap.hidden = false;
    } else {
      feedbackField.wrap.hidden = false;
      feedbackSearch.wrap.hidden = false;
      feedbackManual.wrap.hidden = false;
      fillSelect(feedbackField.select, optionsFor(modelOptions('feedback'), settings.feedbackModel, feedbackLabel), settings.feedbackModel);
      feedbackField.select.onchange = () => void save({ feedbackModel: feedbackField.select.value });
      feedbackSearch.input.oninput = () => { filterFeedback = feedbackSearch.input.value; renderFeedback(); };
    }
    feedbackManual.input.value = settings.feedbackModel;
    const model = catalog?.feedback?.find(item => item.id === settings.feedbackModel) ?? null;
    const parts = [];
    if (settings.feedbackModel === '') parts.push(t('Nothing is sent until a model is chosen.'));
    else if (model) {
      if (model.description) parts.push(model.description);
      parts.push(t('Model id: {id}', { id: model.id }));
    } else parts.push(t('This model is not in the current catalog; the hand-typed id is used as it is.'));
    feedbackInfo.textContent = parts.join(' ');
    const hasModel = settings.feedbackModel !== '';
    feedbackAutoLabel.hidden = !hasModel;
    feedbackAutoNote.hidden = !hasModel;
    feedbackAutoInput.disabled = !hasModel;
    feedbackAutoInput.checked = Boolean(settings.autoFeedback) && hasModel;
  }

  function renderCatalog() {
    if (catalog === null) return;
    const counts = t('Catalog: {tts} synthesis models, {stt} transcription models, {feedback} pronunciation-analysis models', { tts: catalog.tts.length, stt: catalog.stt.length, feedback: catalog.feedback?.length ?? 0 });
    const when = catalog.fetchedAt ? t(', updated {time}', { time: new Date(catalog.fetchedAt).toLocaleString() }) : '';
    catalogLine.textContent = `${counts}${when}${catalog.stale ? t(' (offline: showing the last cached catalog)') : ''}`;
  }

  async function loadCatalog(force) {
    catalogLine.textContent = t('Loading the model catalog…');
    try {
      catalog = await env.ctx.call('get-speech-catalog', { force });
      renderCatalog();
    } catch (cause) {
      catalog = null;
      catalogLine.textContent = t('The model catalog could not be loaded; you can enter a model id by hand.');
      env.error.show(cause);
    }
    renderTts();
    renderStt();
    renderFeedback();
  }

  // The catalogs are public: this section works before a key is saved.
  const refreshButton = env.ui.button(catalogActions, t('Refresh the model catalog'), () => void loadCatalog(true), env.signal);
  env.ui.button(keyActions, t('Check the key'), async () => {
    keyResult.classList.remove('se-error');
    keyResult.textContent = t('Checking the key…');
    try {
      const { key } = await env.ctx.call('test-connection');
      const label = key.label ? t('({label})', { label: key.label }) : '';
      const limit = key.limit === null ? t('Limit: account balance') : t('Limit: {limit} USD', { limit: key.limit });
      const used = key.usage === null ? '' : t(', used {usage} USD', { usage: key.usage });
      keyResult.textContent = t('The key is valid{label}. {limit}{used}.', { label, limit, used });
    } catch (cause) {
      keyResult.textContent = '';
      env.error.show(cause);
    }
  }, env.signal);

  const manualSave = (input, keyName) => async () => {
    const value = input.value.trim();
    if (keyName === 'feedbackModel') {
      if (await save({ feedbackModel: value })) renderFeedback();
      return;
    }
    if (keyName === 'ttsModel') {
      await selectTtsModel(value);
      renderTts();
      return;
    }
    if (!(await save({ [keyName]: value }))) return;
    if (keyName === 'sttModel') renderStt();
  };
  env.ui.button(ttsManualSave, t('Use this synthesis model id'), () => void manualSave(ttsManual.input, 'ttsModel')(), env.signal);
  env.ui.button(voiceManualSave, t('Use this voice id'), () => void manualSave(voiceManual.input, 'ttsVoice')(), env.signal);
  env.ui.button(sttManualSave, t('Use this transcription model id'), () => void manualSave(sttManual.input, 'sttModel')(), env.signal);
  env.ui.button(feedbackManualSave, t('Use this pronunciation-analysis model id'), () => void manualSave(feedbackManual.input, 'feedbackModel')(), env.signal);

  env.ui.confirmButton(tests, t('Generate a test phrase (costs credit)'), async () => {
    testsResult.replaceChildren(el('p', 'se-muted', t('Generating a test phrase…')));
    try {
      const audio = await env.ctx.call('test-voice');
      testsResult.replaceChildren(el('p', 'se-muted', t('Generated {seconds} s of test speech; playing it now.', { seconds: audio.seconds.toFixed(1) })));
      await playOnce(audio.base64, audio.mime, env.signal);
    } catch (cause) {
      testsResult.replaceChildren();
      env.error.show(cause);
    }
  }, env.signal);

  env.ui.button(tests, t('Test the microphone and transcription'), async () => {
    testsResult.replaceChildren(el('p', 'se-muted', t('Recording; read this aloud: {sentence}', { sentence: MIC_TEST_SENTENCE })));
    try {
      const { wav } = await recordWavFor(MIC_TEST_MS, env.signal);
      if (env.signal.aborted) return;
      testsResult.replaceChildren(el('p', 'se-muted', t('Recording finished; transcribing…')));
      const { comparison, recording } = await env.ctx.call('test-transcription', { wavBase64: toBase64(wav), referenceText: MIC_TEST_SENTENCE });
      if (env.signal.aborted) return;
      const result = el('div', 'se-result');
      renderComparison(result, comparison, 'en-US');
      const level = recording ? el('p', 'se-muted', t('Recorded {seconds} s, peak level {peak}%.', { seconds: recording.seconds, peak: recording.peakPercent })) : '';
      testsResult.replaceChildren(level, result);
    } catch (cause) {
      testsResult.replaceChildren();
      env.error.show(cause);
    }
  }, env.signal);

  const voicesLoaded = new Set();
  return {
    /** Called when the state changes: the selected model's voices may need loading first. */
    async update(state) {
      renderCatalog();
      renderTts();
      renderStt();
      renderFeedback();
      const model = state.settings.ttsModel;
      if (model !== '' && !voicesLoaded.has(model)) {
        voicesLoaded.add(model);
        await loadVoices(model);
      }
    },
    load: () => loadCatalog(false),
    refreshButton,
  };
}

/** The plugin's settings page. */
export function mountSettings(ctx, ui, container, hostSignal) {
  const scope = lifetime(hostSignal, ctx.signal);
  const root = el('div', 'se-root se-settings');
  container.append(root);
  let state = null;
  // `page` ends the previous build's widgets.
  let page = lifetime(scope.signal);
  let updaters = [];
  let speech = null;
  const env = {
    ctx, ui,
    get signal() { return page.signal; },
    state: () => state,
    apply(next) {
      if (scope.signal.aborted || !next) return;
      state = next;
      for (const update of updaters) update(state);
    },
    guarded: action => async () => { try { await action(); env.error.clear(); } catch (cause) { if (!scope.signal.aborted) env.error.show(cause); } },
  };

  function build() {
    page.abort();
    page = lifetime(scope.signal);
    updaters = [];
    root.replaceChildren();
    root.append(el('h3', 'se-subtitle', t('OpenRouter key')), el('p', 'se-muted', t('Speech synthesis and transcription both use this key, paid from your OpenRouter balance. The key is stored only in the plugin\'s data directory on this computer and is not shown again after saving.')));
    updaters.push(secretRow(env, root, 'openRouterKey', t('OpenRouter API key')));
    const speechSlot = el('div');
    root.append(el('h3', 'se-subtitle', t('Speech (OpenRouter)')), speechSlot);
    speech = speechSection(env, speechSlot);
    const rowsSlot = el('div');
    root.append(el('h3', 'se-subtitle', t('Practice')), rowsSlot);
    const rows = ui.widget(ctx.ui.mountSettingsRows(rowsSlot, { rows: settingsRows(env, state.settings) }, { signal: page.signal }), page.signal);
    updaters.push(next => rows.update({ rows: settingsRows(env, next.settings) }));
    const localSlot = el('div');
    root.append(el('h3', 'se-subtitle', t('Local pronunciation assessment')), localSlot);
    updaters.push(localSection(env, localSlot));
    updaters.push(modelSection(env, root));
    updaters.push(next => { void speech.update(next); });
    env.error = errorLine(root);
    env.apply(state);
    // Loaded after the page is in place, so a slow catalog does not hold up the fields.
    void speech.load().then(() => { if (!page.signal.aborted) speech.update(state); });
  }

  ctx.call('get-state').then(loaded => {
    if (scope.signal.aborted) return;
    state = loaded;
    build();
  }, cause => { if (!scope.signal.aborted) root.append(el('p', 'se-error', errorText(cause))); });

  return () => { scope.abort(); root.remove(); };
}
