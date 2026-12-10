'use strict';

// The interface is English-only. The English text in the code is also the key of the
// plurals in en.js, so these tests read the source files to check the tables are complete.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { t } = require('../src/backend/messages.cjs');
const { applySettingsPatch, defaultSettings } = require('../src/backend/settings.cjs');

const SRC = path.join(__dirname, '..', 'src');
const load = name => import(pathToFileURL(path.join(SRC, 'frontend', name)).href);
const CJK = /[一-鿿]/;

function sourceFiles(directory, extension) {
  return fs.readdirSync(path.join(SRC, directory), { recursive: true })
    .filter(name => name.endsWith(extension))
    .map(name => ({ name, text: fs.readFileSync(path.join(SRC, directory, name), 'utf8') }));
}
const FRONTEND = sourceFiles('frontend', '.js');
const BACKEND = sourceFiles('backend', '.cjs');

const isComment = line => /^\s*(\*|\/\*\*|\/\/)/.test(line);
const codeLines = text => text.split('\n').filter(line => !isComment(line)).map(line => line.replace(/\s\/\/ .*$/, ''));
const CALL = /(?<![\w.])(?:t|mark)\('((?:[^'\\]|\\.)*)'/g;
const unescapeLiteral = raw => raw.replace(/\\(['\\])/g, '$1');
const sourcesOf = files => new Set(files.flatMap(file => [...file.text.matchAll(CALL)].map(match => unescapeLiteral(match[1]))));
const placeholders = text => new Set([...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]));

/** Sample values for the placeholders of `source`: `number` for all of them. */
const sample = (source, number) => Object.fromEntries([...placeholders(source)].map(name => [name, number]));

/** English wording that changes with a number lives in en.js; check it is used, bounded and returns text. */
function checkEnglishOverrides(sources, table) {
  assert.deepEqual(Object.keys(table).filter(source => !sources.has(source)), [], 'English overrides that the code no longer uses');
  for (const [source, entry] of Object.entries(table)) {
    assert.equal(typeof entry, 'function', `the English override for ${source} should be a function`);
    for (const number of [1, 2]) {
      const text = entry(sample(source, number));
      assert.ok(typeof text === 'string' && text !== '' && !CJK.test(text) && !/undefined|NaN/.test(text), `bad English text for: ${source} → ${text}`);
    }
  }
}

/** Lines whose Chinese text is neither inside t()/mark() nor a comment: the project has none. */
function rawChinese(files) {
  return files.flatMap(file => codeLines(file.text)
    .filter(line => CJK.test(line.replace(CALL, '')))
    .map(line => `${file.name}: ${line.trim()}`));
}

/** Module-level constants that call t(): they would keep the language the plugin started with. */
function earlyTranslations(files) {
  return files.flatMap(file => file.text.split('\n')
    .filter(line => /^(export )?const /.test(line) && /(?<![\w.])t\('/.test(line) && !line.includes('=>'))
    .map(line => `${file.name}: ${line.trim()}`));
}

test('no Chinese text is left in the interface or the prompts', () => {
  assert.deepEqual(rawChinese([...FRONTEND, ...BACKEND]), []);
});

test('the English plurals are used and produce clean text', async () => {
  const { EN } = await load('en.js');
  checkEnglishOverrides(sourcesOf(FRONTEND), EN);
});

test('text is translated nowhere before the language is known', () => {
  assert.deepEqual(earlyTranslations([...FRONTEND, ...BACKEND]), []);
});

test('the interface text is used as written, with placeholders filled', async () => {
  const i18n = await load('i18n.js');
  assert.equal(i18n.t('Read-aloud check'), 'Read-aloud check');
  assert.equal(i18n.t('{count} sentences are due now.', { count: 1 }), '1 sentence is due now.');
  assert.equal(i18n.t('{count} sentences are due now.', { count: 3 }), '3 sentences are due now.');
  assert.equal(i18n.t('{note} · next on {month} {day}', { note: 'In review', month: 11, day: 15 }), 'In review · next on Nov 15');
  assert.equal(i18n.t('A text without a translation {n}', { n: 2 }), 'A text without a translation 2');
  assert.equal(i18n.locale(), 'en-US');
  assert.equal(i18n.mark('Space'), 'Space');
});

test('backend messages are used as written, with placeholders filled', () => {
  assert.equal(t('This language is not supported.'), 'This language is not supported.');
  assert.equal(t('Unsupported setting: {key}.', { key: 'language' }), 'Unsupported setting: language.');
});

test('settings have no interface language, and the old field is refused', () => {
  assert.equal(Object.hasOwn(defaultSettings(), 'language'), false);
  assert.equal(applySettingsPatch(defaultSettings(), { nativeLanguage: 'ru-RU' }).nativeLanguage, 'ru-RU');
  assert.throws(() => applySettingsPatch(defaultSettings(), { language: 'en' }), /Unsupported setting: language/);
});

test('keys stand for the same role on every screen', async () => {
  const { roleForKey } = await load('shortcut-keys.js');
  const press = (code, extra = {}) => roleForKey({ code, metaKey: false, ctrlKey: false, altKey: false, isComposing: false, keyCode: 0, ...extra });
  assert.deepEqual(['Space', 'KeyR', 'KeyM', 'KeyS', 'KeyA', 'KeyE', 'Digit1', 'Numpad2'].map(code => press(code)), ['record', 'reference', 'mine', 'slow', 'answer', 'explain', 'no', 'yes']);
  assert.deepEqual(['ArrowDown', 'ArrowRight', 'Enter'].map(code => press(code)), ['next', 'next', 'next']);
  assert.deepEqual(['ArrowUp', 'ArrowLeft'].map(code => press(code)), ['previous', 'previous']);
  assert.equal(press('KeyQ'), null);
  assert.equal(press('KeyR', { metaKey: true }), null);
  assert.equal(press('KeyR', { ctrlKey: true }), null);
  assert.equal(press('Digit1', { altKey: true }), null);
  assert.equal(press('KeyR', { isComposing: true }), null);
  assert.equal(press('KeyR', { keyCode: 229 }), null);
});

test('the hint line lists the working keys in a fixed order', async () => {
  const { plainLabel, shortcutHint } = await load('shortcut-keys.js');
  assert.deepEqual(['▶ Reference', 'Next →', '← Previous', '● Record', 'Explain'].map(plainLabel), ['Reference', 'Next', 'Previous', 'Record', 'Explain']);
  const labels = new Map([['next', 'Next'], ['record', 'Record'], ['reference', 'Reference']]);
  assert.equal(shortcutHint(labels), 'Space Record · R Reference · ↓ Next');
  assert.equal(shortcutHint(new Map()), '');
});
