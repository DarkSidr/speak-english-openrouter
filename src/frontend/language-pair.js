import { el } from './dom.js';
import { t } from './i18n.js';
import { languageLabel, languageOptions } from './languages.js';

/** The two practice languages as settings rows. `save(patch)` stores a change and rejects when it is refused. */
export function languageRows(settings, save) {
  const row = (key, label, description) => ({ key, label, description, type: 'dropdown', value: settings[key], options: languageOptions(), onChange: value => save({ [key]: value }) });
  return [
    row('nativeLanguage', t('Your language'), t('You write what you want to say in it, and explanations are given in it. Choosing the language you practise swaps the two.')),
    row('targetLanguage', t('Language to practise'), t('New passages are translated into it. Passages you already have keep their language.')),
  ];
}

/** The pair in one line: Chinese (Mandarin, Simplified) → English (United States). */
export const pairLine = settings => t('{native} → {target}', { native: languageLabel(settings.nativeLanguage), target: languageLabel(settings.targetLanguage) });

/**
 * Mounts the two dropdowns in `parent`. Each choice is saved at once; `error` is
 * the screen's error line. The dropdowns live until `signal` aborts.
 */
export function mountLanguageRows(app, parent, signal, error) {
  const slot = el('div', 'se-language-rows');
  parent.append(slot);
  const rows = () => languageRows(app.state.settings, save);
  const widget = app.ui.widget(app.ctx.ui.mountSettingsRows(slot, { rows: rows() }, { signal }), signal);
  async function save(patch) {
    try {
      app.setState(await app.call('save-settings', patch));
      error.clear();
      // Choosing the other side's language swaps the two, so both rows may have changed.
      if (!signal.aborted) widget.update({ rows: rows() });
    } catch (cause) {
      if (!signal.aborted) error.show(cause);
      throw cause;
    }
  }
}
