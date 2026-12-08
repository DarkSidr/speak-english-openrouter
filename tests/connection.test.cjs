'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkKey, normalizeKeyInfo } = require('../src/backend/speech/connection.cjs');
const { fixtureJson, fakeFetchRoutes } = require('./helpers.cjs');
const { SpeechError } = require('../src/backend/speech/errors.cjs');

const KEY = 'sk-or-v1-test-key-0123456789';

test('a valid key is checked against GET /key and its metadata is returned', async () => {
  const { fetchImpl, calls } = fakeFetchRoutes([['/key', { body: fixtureJson('openrouter', 'key.json'), contentType: 'application/json' }]]);
  const info = await checkKey({ key: KEY, fetchImpl });
  assert.deepEqual(info, { label: 'test key', isFreeTier: false, usage: 1.25, limit: 10, rateLimit: { requests: 60 } });
  assert.equal(calls[0].url, 'https://openrouter.ai/api/v1/key');
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${KEY}`);
});

test('a refused key is an invalid-key error', async () => {
  const { fetchImpl } = fakeFetchRoutes([['/key', { status: 401, body: { error: { message: 'No auth', code: 401 } }, contentType: 'application/json' }]]);
  const error = await checkKey({ key: KEY, fetchImpl }).then(() => null, caught => caught);
  assert.ok(error instanceof SpeechError);
  assert.equal(error.code, 'invalid-key');
  assert.equal(error.httpStatus, 401);
});

test('a missing key never reaches the network', async () => {
  const { fetchImpl, calls } = fakeFetchRoutes([['/key', { body: fixtureJson('openrouter', 'key.json'), contentType: 'application/json' }]]);
  const error = await checkKey({ key: '', fetchImpl }).then(() => null, caught => caught);
  assert.equal(error.code, 'missing-key');
  assert.equal(calls.length, 0);
});

test('missing key metadata fields stay null instead of being invented', () => {
  assert.deepEqual(normalizeKeyInfo({ data: {} }), { label: null, isFreeTier: null, usage: null, limit: null, rateLimit: null });
  assert.deepEqual(normalizeKeyInfo({}), { label: null, isFreeTier: null, usage: null, limit: null, rateLimit: null });
});
