'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = name => import(pathToFileURL(path.join(__dirname, '..', 'src', 'frontend', name)).href);

const quiet = { rms: 0.001, durationMs: 50 };
const loud = { rms: 0.2, durationMs: 50 };

/** The detector calibrates on its first frames, as it does on a real microphone. */
const calibrate = (detector, rms = 0.001) => {
  for (let index = 0; index < 8; index += 1) assert.equal(detector.push({ rms, durationMs: 50 }), null);
};

test('the speech threshold follows the noise floor and the sensitivity', async () => {
  const { energyThreshold } = await load('vad.js');
  const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);
  near(energyThreshold(0.002, 'medium'), 0.0036);
  near(energyThreshold(0.02, 'medium'), 0.036);
  near(energyThreshold(0.02, 'low'), 0.05);
  near(energyThreshold(0.02, 'high'), 0.027);
  near(energyThreshold(0.02, 'unknown'), 0.036);
  near(energyThreshold(0.0005, 'medium'), 0.003, 'the absolute floor keeps digital silence from triggering');
});

test('the first frames calibrate the room instead of looking like speech', async () => {
  const { createVadDetector } = await load('vad.js');
  const detector = createVadDetector({ silenceMs: 500, minSpeechMs: 100, maxMs: 5000 });
  // A noisy room: the first frames must become the noise floor, not a take.
  for (let index = 0; index < 8; index += 1) assert.equal(detector.push({ rms: 0.02, durationMs: 50 }), null);
  assert.equal(detector.calibrating(), false);
  assert.ok(detector.noiseFloor() >= 0.02, `noise floor ${detector.noiseFloor()}`);
  assert.ok(detector.threshold() >= 0.036, `threshold ${detector.threshold()}`);
  // Speech well above the calibrated room still starts a take.
  assert.equal(detector.push({ rms: 0.1, durationMs: 50 }), null);
  assert.equal(detector.push({ rms: 0.1, durationMs: 50 }).type, 'start');
});

test('speech starts after a couple of loud frames and ends after enough silence', async () => {
  const { createVadDetector } = await load('vad.js');
  const detector = createVadDetector({ silenceMs: 500, minSpeechMs: 300, maxMs: 5000, sensitivity: 'medium' });
  calibrate(detector);
  assert.equal(detector.push(quiet), null);
  assert.equal(detector.push(quiet), null);
  assert.equal(detector.push(loud), null);
  const start = detector.push(loud);
  assert.equal(start.type, 'start');
  assert.equal(start.voiceStartIndex, 10);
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
  calibrate(detector);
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
  calibrate(detector);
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
  calibrate(detector);
  assert.equal(detector.state(), 'listening');
  detector.push(loud);
  assert.equal(detector.push(loud).type, 'start');
});

test('a forced end sends a short take', async () => {
  const { createVadDetector } = await load('vad.js');
  const detector = createVadDetector({ silenceMs: 5000, minSpeechMs: 300, maxMs: 5000 });
  calibrate(detector);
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
