'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { atomicWrite } = require('./atomic-write.cjs');
const { defaultSettings } = require('./settings.cjs');
const { upgradeFromVersion1, upgradeFromVersion2 } = require('./store-upgrade.cjs');
const { t } = require('./messages.cjs');

const STORE_VERSION = 3;
const BACKUPS = Object.freeze({ 1: 'store.v1.json', 2: 'store.v2.json' });
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

const emptyState = () => ({ version: STORE_VERSION, revision: 0, settings: defaultSettings(), passages: {}, sentences: {}, attempts: [], readChecks: [] });

const hasStoreShape = state => isRecord(state) && Number.isSafeInteger(state.revision)
  && isRecord(state.settings) && isRecord(state.passages) && isRecord(state.sentences) && Array.isArray(state.attempts);

/** Keeps a copy of an older store beside it before it is upgraded, once. The upgraded state is written on the next change. */
function keepBackup(file, version, text) {
  const backup = path.join(path.dirname(file), BACKUPS[version]);
  if (!fs.existsSync(backup)) atomicWrite(backup, text);
}

function readState(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return emptyState();
    throw new Error(t('The practice data could not be read: {reason}', { reason: error.message }));
  }
  let state;
  try { state = JSON.parse(text); } catch { state = null; }
  if (hasStoreShape(state) && state.version >= 1 && state.version < STORE_VERSION) {
    keepBackup(file, state.version, text);
    if (state.version === 1) upgradeFromVersion1(state);
    if (state.version === 2) upgradeFromVersion2(state);
  }
  if (!isRecord(state) || !hasStoreShape(state) || state.version !== STORE_VERSION) throw new Error(t('The practice data file is damaged or of an unsupported version. Nothing was changed.'));
  // Settings and the reading-check history added in a later release get their
  // default without rewriting the file.
  state.settings = { ...defaultSettings(), ...state.settings };
  // The interface is English-only now; a store from an older release may still name a language.
  delete state.settings.language;
  if (!Array.isArray(state.readChecks)) state.readChecks = [];
  return state;
}

/**
 * Opens the plugin's single JSON store in `directory`.
 * `get()` returns the current state (do not mutate it); `change(update)` applies
 * `update` to a copy, writes it atomically, and returns what `update` returned.
 * A throwing `update` changes nothing.
 */
function openStore(directory) {
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, 'store.json');
  let state = readState(file);
  return {
    get: () => state,
    change(update) {
      const next = structuredClone(state);
      const result = update(next);
      next.revision += 1;
      atomicWrite(file, JSON.stringify(next));
      state = next;
      return result;
    },
  };
}

module.exports = { openStore, STORE_VERSION, BACKUPS };
