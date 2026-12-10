'use strict';

const PCM_FORMAT = 1;
const RECORDING_SAMPLE_RATE = 16_000;
const RECORDING_MAX_SECONDS = 30;

function tagAt(bytes, offset) {
  return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
}

function readFormatChunk(view, offset) {
  return {
    audioFormat: view.getUint16(offset, true),
    channels: view.getUint16(offset + 2, true),
    sampleRate: view.getUint32(offset + 4, true),
    bitsPerSample: view.getUint16(offset + 14, true),
  };
}

/**
 * Reads the header of a RIFF/WAVE file by walking its chunks (headers are not
 * always 44 bytes). Returns null when the bytes are not a readable WAV file.
 */
function describeWav(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 12) return null;
  if (tagAt(bytes, 0) !== 'RIFF' || tagAt(bytes, 8) !== 'WAVE') return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let format = null;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const id = tagAt(bytes, offset);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === 'fmt ' && size >= 16 && body + 16 <= bytes.length) format = readFormatChunk(view, body);
    if (id === 'data') return format ? withDuration(format, Math.min(size, bytes.length - body)) : null;
    offset = body + size + (size % 2);
  }
  return null;
}

function withDuration(format, dataBytes) {
  const bytesPerSecond = format.sampleRate * format.channels * (format.bitsPerSample / 8);
  return { ...format, dataBytes, seconds: bytesPerSecond > 0 ? dataBytes / bytesPerSecond : 0 };
}

/**
 * The loudness of a recorded WAV, 0..1: `peak` is the loudest sample and `rms`
 * the root-mean-square of all samples. Used to tell a silent take (muted or
 * wrong microphone) from real speech before a billed transcription request.
 */
function recordingLevel(bytes) {
  const wav = describeWav(bytes);
  if (!wav || wav.audioFormat !== PCM_FORMAT || wav.bitsPerSample !== 16) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let dataOffset = -1;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const size = view.getUint32(offset + 4, true);
    if (tagAt(bytes, offset) === 'data') { dataOffset = offset + 8; break; }
    offset += 8 + size + (size % 2);
  }
  if (dataOffset < 0) return null;
  const samples = Math.min(wav.dataBytes, bytes.length - dataOffset) / 2;
  if (samples < 1) return null;
  let peak = 0;
  let sumSquares = 0;
  for (let index = 0; index < samples; index += 1) {
    const value = view.getInt16(dataOffset + index * 2, true) / 32768;
    const magnitude = Math.abs(value);
    if (magnitude > peak) peak = magnitude;
    sumSquares += value * value;
  }
  return { seconds: wav.seconds, peak, rms: Math.sqrt(sumSquares / samples) };
}

/**
 * Says why a recording cannot be sent for transcription, or returns null when
 * it can. The plugin's recorder writes this format; the check keeps unusable
 * bytes from becoming a billed request.
 */
function recordedWavProblem(bytes, { maxSeconds = RECORDING_MAX_SECONDS } = {}) {
  const wav = describeWav(bytes);
  if (!wav) return 'not a WAV file';
  if (wav.audioFormat !== PCM_FORMAT) return `not PCM (format ${wav.audioFormat})`;
  if (wav.channels !== 1) return `${wav.channels} channels, expected mono`;
  if (wav.sampleRate !== RECORDING_SAMPLE_RATE) return `${wav.sampleRate} Hz, expected ${RECORDING_SAMPLE_RATE} Hz`;
  if (wav.bitsPerSample !== 16) return `${wav.bitsPerSample}-bit, expected 16-bit`;
  if (wav.dataBytes === 0) return 'the recording is empty';
  if (wav.seconds > maxSeconds) return `${wav.seconds.toFixed(1)} s long, the limit is ${maxSeconds} s`;
  return null;
}

module.exports = { describeWav, recordingLevel, recordedWavProblem, RECORDING_SAMPLE_RATE, RECORDING_MAX_SECONDS };
