'use strict';

const { SpeechError } = require('./errors.cjs');
const { callService, requireKey, REQUEST_TIMEOUT_MS } = require('./http.cjs');

const SERVICE = 'openrouter';
const BASE_URL = 'https://openrouter.ai/api/v1';
const DETAIL_MAX_CHARS = 200;

/**
 * The key is sent only in the Authorization header of backend requests. It is
 * one visible token, so a value with a line break cannot inject a header or a
 * new URL.
 */
function requireApiKey(key) {
  const value = requireKey(SERVICE, key);
  if (!/^[\x21-\x7e]+$/.test(value)) throw new SpeechError(SERVICE, 'invalid-key', 'the OpenRouter key contains spaces or control characters');
  return value;
}

/** OpenRouter errors arrive as { error: { message, code } }; older endpoints send { error: "text" }. */
async function errorDetail(response) {
  let body;
  try { body = JSON.parse(await response.text()); } catch { return ''; }
  const error = body?.error;
  const message = typeof error === 'string' ? error : String(error?.message ?? '');
  return message.slice(0, DETAIL_MAX_CHARS);
}

/** The stable code for a failed HTTP response. 401/403 mean the key; 402 means no credit. */
function codeFor(status) {
  if (status === 401 || status === 403) return 'invalid-key';
  if (status === 402) return 'quota-exceeded';
  if (status === 429) return 'rate-limited';
  if (status >= 400 && status < 500) return 'rejected';
  return 'service-error';
}

async function failureFor(response) {
  const detail = await errorDetail(response);
  const reason = detail === '' ? '' : `: ${detail}`;
  return new SpeechError(SERVICE, codeFor(response.status), `OpenRouter failed (${response.status})${reason}`, response.status);
}

/** Resolves to the parsed body of a 2xx JSON response; rejects with a SpeechError otherwise. */
async function readJson(response) {
  if (!response.ok) throw await failureFor(response);
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new SpeechError(SERVICE, 'service-error', `OpenRouter returned no JSON (${response.status})`, response.status);
  }
}

/** Resolves to the bytes and media type of a 2xx audio response; rejects with a SpeechError otherwise. */
async function readAudio(response) {
  if (!response.ok) throw await failureFor(response);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const contentType = String(response.headers?.get?.('content-type') ?? '');
  return { bytes, contentType };
}

/**
 * Sends one request to the OpenRouter API. `path` is appended to the base URL
 * and never carries the key. `read` turns the successful Response into a value.
 * Network failures and timeouts become SpeechErrors through `callService`.
 */
async function request({ path, method = 'GET', body, key, fetchImpl, signal, timeoutMs = REQUEST_TIMEOUT_MS, read, authenticated = true }) {
  const headers = { Accept: 'application/json' };
  if (authenticated) headers.Authorization = `Bearer ${requireApiKey(key)}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const init = { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) };
  return callService(SERVICE, `${BASE_URL}${path}`, init, read, { fetchImpl, signal, timeoutMs });
}

module.exports = { request, requireApiKey, readJson, readAudio, failureFor, codeFor, SERVICE, BASE_URL, DETAIL_MAX_CHARS };
