import { el, errorLine, errorText, lifetime } from './dom.js';
import { recordWavFor } from './recorder.js';
import { toBase64 } from './wav.js';
import { renderComparison } from './assessment-view.js';
import { LANGUAGES as INTERFACE_LANGUAGES, mark, setLanguage, t } from './i18n.js';
import { LANGUAGES } from './languages.js';
import { languageRows } from './language-pair.js';

const MIC_TEST_SENTENCE = "I'll tell him about it.";
const MIC_TEST_MS = 4000;
// Shown in their own language whatever the interface language is.
const LANGUAGE_NAMES = { zh: 'Chinese', en: 'English' };
const VOICE_SAME = '';

/** One key: whether it is set, a field to paste a new one, save and clear. The stored value is never shown. */
function secretRow(env, parent, name, label, after) {
  const row = el('div', 'se-secret');
  const status = el('span', 'se-secret-status');
  const input = el('input', 'se-input');
  input.type = 'password';
  input.autocomplete = 'off';
  input.placeholder = t('粘贴密钥');
  input.setAttribute('aria-label', label);
  const heading = el('div', 'se-secret-heading');
  heading.append(el('span', 'se-label', label), status);
  const controls = el('div', 'se-actions');
  controls.append(input);
  // The stored value is never sent back to the page, so the field is empty even when a key is set.
  const hint = el('p', 'se-muted se-secret-hint', t('保存后输入框会清空，密钥不会回显；用下面的「检查密钥」验证它是否有效。'));
  row.append(heading, controls, hint);
  parent.append(row);
  env.ui.button(controls, t('保存'), env.guarded(async () => {
    env.apply(await env.ctx.call('set-secret', { name, value: input.value }));
    input.value = '';
  }), env.signal);
  env.ui.button(controls, t('清除'), env.guarded(async () => env.apply(await env.ctx.call('clear-secret', { name }))), env.signal, { variant: 'ghost' });
  if (after) after(controls, row);
  return state => {
    status.textContent = state.secrets[name] ? t('已设置') : t('未设置');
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
    row('language', t('界面语言'), settings.language, 'dropdown', { description: t('切换后，侧边栏入口和页面标题要重启应用才更新。'), options: INTERFACE_LANGUAGES.map(value => ({ value, label: LANGUAGE_NAMES[value] })) }),
    ...languageRows(settings, save),
    row('dailyReviewLimit', t('每日复习上限（次）'), settings.dailyReviewLimit, 'number', { min: 1, max: 500, step: 1 }, Number),
    row('retention', t('目标保持率（%）'), Math.round(settings.retention * 100), 'number', { min: 70, max: 99, step: 1 }, input => Number(input) / 100),
    row('readingSpeed', readsByChar ? t('读题速度（每秒几个字）') : t('读题速度（每秒几个词）'), settings.readingSpeed, 'number', {
      min: 1, max: 20, step: 1,
      description: readsByChar ? t('开始时限 = 母语的字数 ÷ 读题速度 + 思考时间。换母语时恢复默认值。') : t('开始时限 = 母语的词数 ÷ 读题速度 + 思考时间。换母语时恢复默认值。'),
    }, Number),
    row('startAllowanceSeconds', t('思考时间（秒）'), settings.startAllowanceSeconds, 'number', { min: 0, max: 30, step: 1 }, Number),
    row('speakingTimeFactor', t('说话时限（原声时长的几倍）'), settings.speakingTimeFactor, 'number', { min: 1, max: 5, step: 0.5 }, Number),
    row('cefrLevel', t('对话难度（CEFR）'), settings.cefrLevel, 'dropdown', { description: t('自由对话时模型使用的难度。'), options: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'].map(level => ({ value: level, label: level })) }),
    row('explainAfterFailures', t('几次没说出来后提示讲解'), settings.explainAfterFailures, 'number', { min: 1, max: 20, step: 1 }, Number),
    row('handsFree', t('免提模式'), settings.handsFree, 'toggle', { description: t('自动开始和结束录音：说完停顿后自动提交；目前用于分段跟读、试背和自由对话。') }),
    row('vadSilenceMs', t('静音多久后提交（毫秒）'), settings.vadSilenceMs, 'number', { min: 500, max: 5000, step: 100, description: t('免提模式下停顿这么久就当作说完了。') }, Number),
    row('vadMinSpeechMs', t('最短语音（毫秒）'), settings.vadMinSpeechMs, 'number', { min: 100, max: 2000, step: 50, description: t('比这更短的声音当作噪音忽略。') }, Number),
    row('vadSensitivity', t('语音检测灵敏度'), settings.vadSensitivity, 'dropdown', {
      options: [{ value: 'low', label: t('低（嘈杂环境）') }, { value: 'medium', label: t('中') }, { value: 'high', label: t('高（安静环境）') }],
    }),
    row('vadMaxMs', t('最长录音（毫秒）'), settings.vadMaxMs, 'number', { min: 10000, max: 300000, step: 5000, description: t('一段录音最多这么久，到时间会强制提交。') }, Number),
    row('vadPreRollMs', t('预录缓冲（毫秒）'), settings.vadPreRollMs, 'number', { min: 0, max: 2000, step: 50, description: t('保留说话开始之前的一小段，避免切掉开头。') }, Number),
  ];
}

/** Translation model: follow the app's cheap slot, or pick one for this plugin. */
function modelSection(env, parent) {
  const toggleSlot = el('div');
  const pickerSlot = el('div', 'se-model-picker');
  parent.append(toggleSlot, pickerSlot);
  const save = patch => env.guarded(async () => env.apply(await env.ctx.call('save-settings', patch)))();
  let choosing = false;
  const toggleRow = settings => ({
    key: 'followCheap', label: t('翻译和讲解用的模型'), description: t('跟随应用的 cheap 档'), type: 'toggle', value: !settings.modelOverride && !choosing,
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
  if (current === '' || items.every(item => item.id !== current)) options.push({ value: '', label: t('（未选择）') });
  for (const item of items) options.push({ value: item.id, label: labelOf(item) });
  if (current !== '' && items.every(item => item.id !== current)) options.push({ value: current, label: t('{id}（不在当前目录里）', { id: current }) });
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
  const catalogLine = el('p', 'se-muted', t('正在加载模型目录…'));
  const catalogActions = el('div', 'se-actions');
  const keyActions = el('div', 'se-actions se-key-test');
  const keyResult = el('p', 'se-muted se-key-result');
  root.append(catalogLine, catalogActions, keyActions, keyResult);

  const ttsSub = el('div', 'se-subsection');
  const ttsTitle = el('h4', 'se-subtitle', t('合成语音（TTS）'));
  const ttsField = selectField(t('语音模型'));
  ttsField.select.className = 'se-select';
  const ttsSearch = field(t('搜索合成模型'), t('按名称或 ID 过滤'));
  const ttsManual = field(t('或手动输入模型 ID'), 'author/model');
  const ttsManualSave = el('div', 'se-actions');
  ttsManualSave.append();
  const ttsInfo = el('p', 'se-muted');
  const voiceField = selectField(t('声音'));
  const voiceManual = field(t('或手动输入声音 ID'), t('模型提供的声音 ID'));
  const voiceManualSave = el('div', 'se-actions');
  const questionField = selectField(t('问句的声音'));
  ttsSub.append(ttsTitle, ttsSearch.wrap, ttsField.wrap, ttsManual.wrap, ttsManualSave, ttsInfo, voiceField.wrap, voiceManual.wrap, voiceManualSave, questionField.wrap);
  root.append(ttsSub);

  const sttSub = el('div', 'se-subsection');
  const sttTitle = el('h4', 'se-subtitle', t('录音转写（STT）'));
  const sttField = selectField(t('转写模型'));
  const sttSearch = field(t('搜索转写模型'), t('按名称或 ID 过滤'));
  const sttManual = field(t('或手动输入模型 ID'), 'author/model');
  const sttManualSave = el('div', 'se-actions');
  const sttInfo = el('p', 'se-muted');
  sttSub.append(sttTitle, sttSearch.wrap, sttField.wrap, sttManual.wrap, sttManualSave, sttInfo);
  root.append(sttSub);

  const feedbackSub = el('div', 'se-subsection');
  const feedbackTitle = el('h4', 'se-subtitle', t('发音分析（AI，实验）'));
  const feedbackNote = el('p', 'se-muted', t('把录音发给你选的多模态模型，让它估计发音、流利度和完整度并指出问题。这些是模型的估计，不是校准过的评分；每次分析都会产生费用。'));
  const feedbackField = selectField(t('发音分析模型'));
  const feedbackSearch = field(t('搜索发音分析模型'), t('按名称或 ID 过滤'));
  const feedbackManual = field(t('或手动输入模型 ID'), 'author/model');
  const feedbackManualSave = el('div', 'se-actions');
  const feedbackInfo = el('p', 'se-muted');
  const feedbackAutoLabel = el('label', 'se-radio');
  const feedbackAutoInput = el('input');
  feedbackAutoInput.type = 'checkbox';
  feedbackAutoLabel.append(feedbackAutoInput, t('每次提交录音后自动分析（AI，会产生费用）'));
  feedbackAutoLabel.hidden = true;
  const feedbackAutoNote = el('p', 'se-muted', t('开启后，分段跟读每提交一段录音就自动发送一次分析请求，不用再点按钮；每次分析都会产生费用。'));
  feedbackAutoNote.hidden = true;
  feedbackSub.append(feedbackTitle, feedbackNote, feedbackSearch.wrap, feedbackField.wrap, feedbackManual.wrap, feedbackManualSave, feedbackInfo, feedbackAutoLabel, feedbackAutoNote);
  root.append(feedbackSub);

  const testsTitle = el('h4', 'se-subtitle', t('测试'));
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
        { value: '', label: t('（默认声音）') },
        ...voices.map(voice => ({ value: voice, label: voice })),
      ], voices.includes(settings.ttsVoice) ? settings.ttsVoice : '');
    }
    voiceManual.input.value = voiceUnknown ? settings.ttsVoice : '';
    if (voices?.length > 0) {
      fillSelect(questionField.select, [
        { value: VOICE_SAME, label: t('与上面的声音相同') },
        ...voices.map(voice => ({ value: voice, label: voice })),
      ], settings.questionVoice);
      if (questionField.select.onChangeBound !== true) {
        questionField.select.onChangeBound = true;
        questionField.select.addEventListener('change', () => void save({ questionVoice: questionField.select.value }));
      }
    }
    const parts = [];
    if (model?.description) parts.push(model.description);
    if (model?.speed) parts.push(t('该模型支持语速 {min}–{max} 倍；插件用播放器放慢，不额外发送语速。', { min: model.speed.min, max: model.speed.max }));
    if (voices?.length > 0) parts.push(t('共 {count} 个声音，只能选这个模型自己的声音。', { count: voices.length }));
    if (voiceUnknown) parts.push(t('这个模型不公开声音列表，请按提供方文档填写声音 ID。'));
    if (model && model.formats?.length > 0 && !model.playableFormats?.length) parts.push(t('这个模型只返回 PCM 音频，插件无法保存和播放，请换一个模型。'));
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
    if (settings.feedbackModel === '') parts.push(t('没有选择模型时，这个功能关闭。'));
    else if (model) {
      if (model.description) parts.push(model.description);
      parts.push(t('模型 ID：{id}', { id: model.id }));
    } else parts.push(t('这个模型不在当前目录里，将按手填的 ID 使用。'));
    feedbackInfo.textContent = parts.join(' ');
    const hasModel = settings.feedbackModel !== '';
    feedbackAutoLabel.hidden = !hasModel;
    feedbackAutoNote.hidden = !hasModel;
    feedbackAutoInput.disabled = !hasModel;
    feedbackAutoInput.checked = Boolean(settings.autoFeedback) && hasModel;
  }

  function renderCatalog() {
    if (catalog === null) return;
    const counts = t('目录：{tts} 个合成模型、{stt} 个转写模型、{feedback} 个发音分析模型', { tts: catalog.tts.length, stt: catalog.stt.length, feedback: catalog.feedback?.length ?? 0 });
    const when = catalog.fetchedAt ? t('，更新于 {time}', { time: new Date(catalog.fetchedAt).toLocaleString() }) : '';
    catalogLine.textContent = `${counts}${when}${catalog.stale ? t('（网络不可用，显示的是上次缓存的目录）') : ''}`;
  }

  async function loadCatalog(force) {
    catalogLine.textContent = t('正在加载模型目录…');
    try {
      catalog = await env.ctx.call('get-speech-catalog', { force });
      renderCatalog();
    } catch (cause) {
      catalog = null;
      catalogLine.textContent = t('模型目录加载失败，可以按目录里的模型 ID 手动填写。');
      env.error.show(cause);
    }
    renderTts();
    renderStt();
    renderFeedback();
  }

  // The catalogs are public: this section works before a key is saved.
  const refreshButton = env.ui.button(catalogActions, t('刷新模型目录'), () => void loadCatalog(true), env.signal);
  env.ui.button(keyActions, t('检查密钥'), async () => {
    keyResult.classList.remove('se-error');
    keyResult.textContent = t('正在检查密钥…');
    try {
      const { key } = await env.ctx.call('test-connection');
      const label = key.label ? t('（{label}）', { label: key.label }) : '';
      const limit = key.limit === null ? t('额度：按账户余额') : t('额度：{limit} 美元', { limit: key.limit });
      const used = key.usage === null ? '' : t('，已用 {usage} 美元', { usage: key.usage });
      keyResult.textContent = t('密钥有效{label}。{limit}{used}。', { label, limit, used });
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
  env.ui.button(ttsManualSave, t('使用这个合成模型 ID'), () => void manualSave(ttsManual.input, 'ttsModel')(), env.signal);
  env.ui.button(voiceManualSave, t('使用这个声音 ID'), () => void manualSave(voiceManual.input, 'ttsVoice')(), env.signal);
  env.ui.button(sttManualSave, t('使用这个转写模型 ID'), () => void manualSave(sttManual.input, 'sttModel')(), env.signal);
  env.ui.button(feedbackManualSave, t('使用这个发音分析模型 ID'), () => void manualSave(feedbackManual.input, 'feedbackModel')(), env.signal);

  env.ui.confirmButton(tests, t('生成测试语音（会产生费用）'), async () => {
    testsResult.replaceChildren(el('p', 'se-muted', t('正在生成测试语音…')));
    try {
      const audio = await env.ctx.call('test-voice');
      testsResult.replaceChildren(el('p', 'se-muted', t('已生成 {seconds} 秒测试语音，正在播放。', { seconds: audio.seconds.toFixed(1) })));
      await playOnce(audio.base64, audio.mime, env.signal);
    } catch (cause) {
      testsResult.replaceChildren();
      env.error.show(cause);
    }
  }, env.signal);

  env.ui.button(tests, t('测试麦克风和转写'), async () => {
    testsResult.replaceChildren(el('p', 'se-muted', t('正在录音，请读出：{sentence}', { sentence: MIC_TEST_SENTENCE })));
    try {
      const { wav } = await recordWavFor(MIC_TEST_MS, env.signal);
      if (env.signal.aborted) return;
      testsResult.replaceChildren(el('p', 'se-muted', t('录音完成，正在转写…')));
      const { comparison, recording } = await env.ctx.call('test-transcription', { wavBase64: toBase64(wav), referenceText: MIC_TEST_SENTENCE });
      if (env.signal.aborted) return;
      const result = el('div', 'se-result');
      renderComparison(result, comparison, 'en-US');
      const level = recording ? el('p', 'se-muted', t('已录音 {seconds} 秒，峰值 {peak}%。', { seconds: recording.seconds, peak: recording.peakPercent })) : '';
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
  // The page is built again when the interface language changes; `page` ends the previous build's widgets.
  let page = lifetime(scope.signal);
  let updaters = [];
  let speech = null;
  const env = {
    ctx, ui,
    get signal() { return page.signal; },
    state: () => state,
    apply(next) {
      if (scope.signal.aborted || !next) return;
      const languageChanged = next.settings.language !== state.settings.language;
      state = next;
      for (const update of updaters) update(state);
      // Not from inside the host widget that reported the change: it is about to be replaced.
      if (languageChanged) setTimeout(() => { if (!scope.signal.aborted) build(); }, 0);
    },
    guarded: action => async () => { try { await action(); env.error.clear(); } catch (cause) { if (!scope.signal.aborted) env.error.show(cause); } },
  };

  function build() {
    page.abort();
    page = lifetime(scope.signal);
    updaters = [];
    setLanguage(state.settings.language);
    root.replaceChildren();
    root.append(el('h3', 'se-subtitle', t('OpenRouter 密钥')), el('p', 'se-muted', t('语音合成和录音转写都用这一把密钥，费用从 OpenRouter 余额里扣。密钥只保存在这台电脑上的插件数据目录里，保存后不再显示。')));
    updaters.push(secretRow(env, root, 'openRouterKey', t('OpenRouter API 密钥')));
    const speechSlot = el('div');
    root.append(el('h3', 'se-subtitle', t('语音（OpenRouter）')), speechSlot);
    speech = speechSection(env, speechSlot);
    const rowsSlot = el('div');
    root.append(el('h3', 'se-subtitle', t('练习')), rowsSlot);
    const rows = ui.widget(ctx.ui.mountSettingsRows(rowsSlot, { rows: settingsRows(env, state.settings) }, { signal: page.signal }), page.signal);
    updaters.push(next => rows.update({ rows: settingsRows(env, next.settings) }));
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
