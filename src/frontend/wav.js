export const WAV_SAMPLE_RATE = 16000;

/** Encodes mono samples in [-1, 1] as a 16 kHz 16-bit PCM WAV file, the format the scoring service accepts. */
export function encodeWav(samples) {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const ascii = (offset, text) => { for (let index = 0; index < text.length; index += 1) view.setUint8(offset + index, text.charCodeAt(index)); };
  ascii(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); ascii(8, 'WAVE');
  ascii(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, WAV_SAMPLE_RATE, true); view.setUint32(28, WAV_SAMPLE_RATE * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  ascii(36, 'data'); view.setUint32(40, samples.length * 2, true);
  for (let index = 0; index < samples.length; index += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[index]));
    view.setInt16(44 + index * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  }
  return new Uint8Array(view.buffer);
}

/** The samples of one 16 kHz mono 16-bit PCM WAV, or null when the bytes are not that format. */
function wavSamples(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 44) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = offset => String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
  let format = null;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const id = tag(offset);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === 'fmt ' && size >= 16 && body + 16 <= bytes.length) {
      format = { audioFormat: view.getUint16(body, true), channels: view.getUint16(body + 2, true), sampleRate: view.getUint32(body + 4, true), bitsPerSample: view.getUint16(body + 14, true) };
    }
    if (id === 'data') {
      if (!format || format.audioFormat !== 1 || format.channels !== 1 || format.sampleRate !== WAV_SAMPLE_RATE || format.bitsPerSample !== 16) return null;
      const length = Math.min(size, bytes.length - body) / 2;
      const samples = new Float32Array(length);
      for (let index = 0; index < length; index += 1) samples[index] = view.getInt16(body + index * 2, true) / 0x8000;
      return samples;
    }
    offset = body + size + (size % 2);
  }
  return null;
}

/** Joins several 16 kHz mono WAV takes with a short gap, for one analysis of a whole conversation. */
export function mergeWavs(wavs, gapSeconds = 0.35) {
  const chunks = wavs.map(wavSamples).filter(Boolean);
  if (chunks.length === 0) return new Uint8Array();
  const gap = Math.max(0, Math.round(WAV_SAMPLE_RATE * gapSeconds));
  const total = chunks.reduce((length, chunk) => length + chunk.length, 0) + gap * (chunks.length - 1);
  const merged = new Float32Array(total);
  let at = 0;
  for (const chunk of chunks) {
    merged.set(chunk, at);
    at += chunk.length + gap;
  }
  return encodeWav(merged);
}

/** Resamples mono samples from any rate to 16 kHz (linear interpolation); 16 kHz input is returned as is. */
export function resampleTo16k(samples, sampleRate) {
  if (!(sampleRate > 0) || sampleRate === WAV_SAMPLE_RATE || samples.length === 0) return samples;
  const length = Math.max(1, Math.round(samples.length * WAV_SAMPLE_RATE / sampleRate));
  const output = new Float32Array(length);
  const step = sampleRate / WAV_SAMPLE_RATE;
  for (let index = 0; index < length; index += 1) {
    const position = index * step;
    const left = Math.min(samples.length - 1, Math.floor(position));
    const right = Math.min(samples.length - 1, left + 1);
    const fraction = position - left;
    output[index] = samples[left] * (1 - fraction) + samples[right] * fraction;
  }
  return output;
}

/** Base64 without building one giant argument list. */
export function toBase64(bytes) {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return btoa(binary);
}

export function fromBase64(base64) {
  return Uint8Array.from(atob(base64), character => character.charCodeAt(0));
}
