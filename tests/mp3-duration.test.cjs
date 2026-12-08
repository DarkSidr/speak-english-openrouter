'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mp3DurationSeconds } = require('../src/backend/speech/mp3-duration.cjs');
const { fixtureBytes } = require('./helpers.cjs');

// Expected values are what ffprobe reports for the same files.
const FFPROBE_SECONDS = [
  [['audio', 'sell-him.mp3'], 1.300317],
];

test('mp3DurationSeconds matches ffprobe on real MP3 output', () => {
  for (const [parts, expected] of FFPROBE_SECONDS) {
    const seconds = mp3DurationSeconds(fixtureBytes(...parts));
    assert.ok(Math.abs(seconds - expected) < 0.0005, `${parts.join('/')}: ${seconds} vs ${expected}`);
  }
});

test('mp3DurationSeconds returns null when there is no MP3 frame', () => {
  for (const bytes of [new Uint8Array(0), new TextEncoder().encode('{"detail":"not audio"}'), new TextEncoder().encode('ID3'), null]) {
    assert.equal(mp3DurationSeconds(bytes), null);
  }
});

test('mp3DurationSeconds ignores a WAV payload', () => {
  const wav = new Uint8Array(64);
  wav.set([0x52, 0x49, 0x46, 0x46]); // RIFF
  assert.equal(mp3DurationSeconds(wav), null);
});
