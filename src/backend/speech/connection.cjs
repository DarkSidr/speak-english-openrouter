'use strict';

const { SpeechError } = require('./errors.cjs');
const { request, readJson } = require('./openrouter.cjs');

const SERVICE = 'openrouter';
const KEY_INFO_MAX_CHARS = 80;

function textOrNull(value) {
  return typeof value === 'string' && value !== '' ? value.slice(0, KEY_INFO_MAX_CHARS) : null;
}

function numberOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** The key metadata the API returned, without echoing the key itself. */
function normalizeKeyInfo(body) {
  const data = body?.data ?? body ?? {};
  return {
    label: textOrNull(data.label),
    isFreeTier: typeof data.is_free_tier === 'boolean' ? data.is_free_tier : null,
    usage: numberOrNull(data.usage),
    limit: numberOrNull(data.limit),
    rateLimit: data.rate_limit && typeof data.rate_limit === 'object' ? data.rate_limit : null,
  };
}

/**
 * Checks the OpenRouter key against GET /key (the documented key-information
 * endpoint). A valid key proves authentication only: a working model, voice or
 * balance is checked by the separate test actions.
 * Resolves to the key metadata; rejects with a SpeechError (401/403 → invalid-key).
 */
async function checkKey({ key, fetchImpl, signal, timeoutMs }) {
  const body = await request({ path: '/key', key, fetchImpl, signal, timeoutMs, read: readJson });
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new SpeechError(SERVICE, 'service-error', 'OpenRouter returned no key information');
  }
  return normalizeKeyInfo(body);
}

module.exports = { checkKey, normalizeKeyInfo };
