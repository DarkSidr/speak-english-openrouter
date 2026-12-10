'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { describeWav, recordingLevel, recordedWavProblem, RECORDING_MAX_SECONDS } = require('../src/backend/speech/wav.cjs');
const { fixtureBytes, makeWav } = require('./helpers.cjs');

const accepted = bytes => assert.equal(recordedWavProblem(bytes), null);

test('describeWav reads a real 16 kHz mono recording', () => {
  const wav = describeWav(fixtureBytes('audio', 'tell-him-16k.wav'));
  assert.equal(wav.sampleRate, 16000);
  assert.equal(wav.channels, 1);
  assert.equal(wav.bitsPerSample, 16);
  assert.ok(wav.seconds > 0);
});

test('describeWav reads the plain 44-byte header', () => {
  for (const seconds of [0.5, 1, 3]) {
    const wav = describeWav(makeWav({ seconds }));
    assert.equal(wav.seconds, seconds);
    assert.equal(wav.dataBytes, 16000 * 2 * seconds);
  }
});

test('describeWav returns null for anything that is not a readable WAV', () => {
  for (const bytes of [null, new Uint8Array(0), new TextEncoder().encode('RIFF'), new TextEncoder().encode('not a wave file at all')]) {
    assert.equal(describeWav(bytes), null);
  }
});

test('recordingLevel tells a silent take from a spoken one', () => {
  assert.deepEqual(recordingLevel(makeWav({ seconds: 1 })), { seconds: 1, peak: 0, rms: 0 });
  const tone = recordingLevel(makeWav({ seconds: 2, amplitude: 0.5 }));
  assert.equal(tone.seconds, 2);
  assert.ok(Math.abs(tone.peak - 0.5) < 0.001, `peak ${tone.peak}`);
  assert.ok(Math.abs(tone.rms - 0.3536) < 0.001, `rms ${tone.rms}`);
  assert.equal(recordingLevel(new TextEncoder().encode('not a wav')), null);
});

test('recordedWavProblem accepts 16 kHz mono 16-bit PCM up to the limit', () => {
  accepted(makeWav({ seconds: 1 }));
  accepted(makeWav({ seconds: RECORDING_MAX_SECONDS }));
});

test('a caller can raise the length limit for a long take, while the default stays 30 seconds', () => {
  const long = makeWav({ seconds: 45 });
  assert.match(recordedWavProblem(long), new RegExp(`limit is ${RECORDING_MAX_SECONDS} s`));
  assert.equal(recordedWavProblem(long, { maxSeconds: 120 }), null);
  assert.match(recordedWavProblem(makeWav({ seconds: 121 }), { maxSeconds: 120 }), /limit is 120 s/);
});

test('recordedWavProblem names what is wrong', () => {
  const cases = [
    [new Uint8Array(0), 'not a WAV file'],
    [new TextEncoder().encode('nope'), 'not a WAV file'],
    [makeWav({ audioFormat: 3 }), 'not PCM'],
    [makeWav({ channels: 2 }), 'channels'],
    [makeWav({ sampleRate: 44100 }), 'Hz'],
    [makeWav({ bitsPerSample: 8 }), 'bit'],
    [makeWav({ seconds: 0 }), 'empty'],
    [makeWav({ seconds: RECORDING_MAX_SECONDS + 1 }), 'limit'],
  ];
  for (const [bytes, expected] of cases) {
    assert.match(recordedWavProblem(bytes), new RegExp(expected));
  }
});
