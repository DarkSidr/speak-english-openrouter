'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = name => import(pathToFileURL(path.join(__dirname, '..', 'src', 'frontend', name)).href);

const quiet = { rms: 0.001, durationMs: 50 };
const loud = { rms: 0.2, durationMs: 50 };

test('the speech threshold follows the noise floor and the sensitivity', async () => {
  const { energyThreshold } = await load('vad.js');
  const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);
  near(energyThreshold(0.002, 'medium'), 0.006);
  near(energyThreshold(0.02, 'medium'), 0.036);
  near(energyThreshold(0.02, 'low'), 0.05);
  near(energyThreshold(0.02, 'high'), 0.027);
  near(energyThreshold(0.02, 'unknown'), 0.036);
});

test('speech starts after a couple of loud frames and ends after enough silence', async () => {
  const { createVadDetector } = await load('vad.js');
  const detector = createVadDetector({ silenceMs: 500, minSpeechMs: 300, maxMs: 5000, sensitivity: 'medium' });
  assert.equal(detector.push(quiet), null);
  assert.equal(detector.push(quiet), null);
  assert.equal(detector.push(loud), null);
  const start = detector.push(loud);
  assert.equal(start.type, 'start');
  assert.equal(start.voiceStartIndex, 2);
  for (let index = 0; index < 4; index += 1) assert.equal(detector.push(loud), null);
  let end = null;
  for (let index = 0; index < 12 && end === null; index += 1) end = detector.push(quiet);
  assert.equal(end.type, 'end');
  assert.equal(end.speechMs, 300, 'the two start frames and the four following loud frames');
  assert.equal(end.forced, false);
});

test('a sound shorter than the minimum is discarded, not sent', async () => {
  const { createVadDetector } = await load('vad.js');
  const detector = createVadDetector({ silenceMs: 200, minSpeechMs: 300, maxMs: 5000, sensitivity: 'medium' });
  detector.push(loud);
  assert.equal(detector.push(loud).type, 'start');
  let event = null;
  for (let index = 0; index < 10 && event === null; index += 1) event = detector.push(quiet);
  assert.equal(event.type, 'discard');
  assert.equal(detector.state(), 'listening');
});

test('a take that runs too long is ended by the maximum duration', async () => {
  const { createVadDetector } = await load('vad.js');
  const detector = createVadDetector({ silenceMs: 5000, minSpeechMs: 100, maxMs: 500, sensitivity: 'medium' });
  detector.push(loud);
  assert.equal(detector.push(loud).type, 'start');
  let event = null;
  for (let index = 0; index < 20 && event === null; index += 1) event = detector.push(loud);
  assert.equal(event.type, 'end');
  assert.equal(event.forced, true);
});

test('a paused detector ignores the microphone and resumes cleanly', async () => {
  const { createVadDetector } = await load('vad.js');
  const detector = createVadDetector({ silenceMs: 500, minSpeechMs: 100, maxMs: 5000 });
  detector.pause();
  for (let index = 0; index < 10; index += 1) assert.equal(detector.push(loud), null);
  assert.equal(detector.state(), 'paused');
  detector.resume();
  assert.equal(detector.state(), 'listening');
  detector.push(loud);
  assert.equal(detector.push(loud).type, 'start');
});

test('a forced end sends a short take', async () => {
  const { createVadDetector } = await load('vad.js');
  const detector = createVadDetector({ silenceMs: 5000, minSpeechMs: 300, maxMs: 5000 });
  detector.push(loud);
  detector.push(loud);
  const event = detector.forceEnd();
  assert.equal(event.type, 'end');
  assert.equal(event.forced, true);
  assert.equal(detector.state(), 'listening');
  assert.equal(detector.forceEnd(), null, 'nothing is recorded when not in a take');
});

test('a 16 kHz resampler keeps 16 kHz audio and shortens 48 kHz audio threefold', async () => {
  const { resampleTo16k } = await load('wav.js');
  const source = Float32Array.from({ length: 4800 }, (_, index) => Math.sin(index / 20));
  assert.equal(resampleTo16k(source, 16000), source);
  const resampled = resampleTo16k(source, 48000);
  assert.equal(resampled.length, 1600);
  assert.ok(Math.abs(resampled[10] - source[30]) < 0.15);
  assert.equal(resampleTo16k(new Float32Array(0), 48000).length, 0);
});
