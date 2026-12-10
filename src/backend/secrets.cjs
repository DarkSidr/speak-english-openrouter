'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { atomicWrite } = require('./atomic-write.cjs');
const { t } = require('./messages.cjs');

const SECRET_NAMES = Object.freeze(['openRouterKey']);
// OpenRouter keys are long (sk-or-v1-…); 300 leaves room without allowing files of text.
const SECRET_MAX_CHARS = 300;

function requireName(name) {
  if (!SECRET_NAMES.includes(name)) throw new Error(t('Unknown key name.'));
  return name;
}

function requireValue(value) {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (trimmed === '') throw new Error(t('The key may not be empty.'));
  if (trimmed.length > SECRET_MAX_CHARS || !/^[\x21-\x7e]+$/.test(trimmed)) throw new Error(t('The key contains spaces or characters that do not belong in it. Paste it again.'));
  return trimmed;
}

function readSecrets(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw new Error(t('The key file could not be read. Enter the keys again in settings.'));
  }
}

/**
 * The OpenRouter API key, kept in its own owner-only file (mode 0600, written
 * atomically) in the plugin's data directory. The value is read by the backend
 * only; `status()` is all the frontend ever sees.
 */
function openSecrets(directory) {
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, 'secrets.json');
  const write = secrets => atomicWrite(file, JSON.stringify(secrets));
  return {
    get(name) {
      const value = readSecrets(file)[requireName(name)];
      return typeof value === 'string' ? value : '';
    },
    set(name, value) { write({ ...readSecrets(file), [requireName(name)]: requireValue(value) }); },
    clear(name) {
      const secrets = readSecrets(file);
      delete secrets[requireName(name)];
      write(secrets);
    },
    status() {
      const secrets = readSecrets(file);
      return Object.fromEntries(SECRET_NAMES.map(name => [name, typeof secrets[name] === 'string' && secrets[name] !== '']));
    },
  };
}

module.exports = { openSecrets, SECRET_NAMES };
