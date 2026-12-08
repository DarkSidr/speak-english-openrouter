'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'frontend', 'feedback-policy.js')).href);
const settings = overrides => ({ feedbackModel: 'google/gemini-3.8-flash', autoFeedback: true, ...overrides });

test('the analysis runs by itself only when it is switched on and a model is chosen', async () => {
  const { shouldAnalyseAutomatically } = await load();
  assert.equal(shouldAnalyseAutomatically(settings({}), 'AAAA'), true);
  assert.equal(shouldAnalyseAutomatically(settings({ autoFeedback: false }), 'AAAA'), false);
  assert.equal(shouldAnalyseAutomatically(settings({ feedbackModel: '' }), 'AAAA'), false);
  assert.equal(shouldAnalyseAutomatically(settings({}), ''), false);
  assert.equal(shouldAnalyseAutomatically(settings({}), null), false);
  assert.equal(shouldAnalyseAutomatically(settings({}), undefined), false);
});
