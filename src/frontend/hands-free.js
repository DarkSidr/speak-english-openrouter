import { createVadDetector } from './vad.js';
import { encodeWav, resampleTo16k } from './wav.js';
import { t } from './i18n.js';

/** Kept after the last voiced frame, so a word's final consonant is not cut off. */
const TAIL_TRIM_MS = 250;
/** Extra listening time kept on top of the configured pre-roll. */
const RING_EXTRA_MS = 250;

export const HANDS_FREE_STATES = Object.freeze(['listening', 'recording', 'processing', 'speaking', 'paused', 'error']);

const contextClass = () => window.AudioContext ?? window.webkitAudioContext ?? null;

function microphoneError(error) {
  return new Error(error?.name === 'NotAllowedError'
    ? t('没有麦克风权限，请在系统设置里允许本应用使用麦克风。')
    : t('打不开麦克风：{reason}', { reason: error?.message ?? error }));
}

/** One utterance as 16 kHz mono WAV plus how long the voiced part was. */
function encodeTake(frames) {
  const length = frames.reduce((total, frame) => total + frame.samples.length, 0);
  const samples = new Float32Array(length);
  let offset = 0;
  for (const frame of frames) { samples.set(frame.samples, offset); offset += frame.samples.length; }
  return { wav: encodeWav(resampleTo16k(samples, frames[0]?.sampleRate ?? 16000)), seconds: length / (frames[0]?.sampleRate ?? 16000) };
}

/**
 * Hands-free recording: keeps the microphone open, listens with the adaptive
 * energy detector, and emits a WAV take after the speaker stops. The screen owns
 * the state machine: it pauses the capture while the plugin speaks or while a
 * take is being scored, and resumes it for the next exercise. The microphone is
 * closed by `stop()` or when the screen's signal aborts.
 *
 * `onUtterance({ blob, speakMs })` is called with the same shape the manual
 * recorder emits, so existing scoring code does not need to know the difference.
 */
export function createHandsFree({ signal, settings, onUtterance, onState, onError }) {
  const Context = contextClass();
  let closed = Boolean(signal?.aborted);
  let state = 'paused';
  let stream = null;
  let context = null;
  let source = null;
  let processor = null;
  let sink = null;
  let detector = null;
  let frameCounter = 0;
  let frameMs = 43;
  let ring = [];
  let ringMs = 0;
  let utterance = null;

  const report = next => {
    if (state === next) return;
    state = next;
    onState?.(state);
  };

  function trimRing() {
    while (ringMs > settings.vadPreRollMs + RING_EXTRA_MS && ring.length > 1) {
      const frame = ring.shift();
      ringMs -= frame.durationMs;
    }
  }

  function clearBuffers() {
    utterance = null;
    ring = [];
    ringMs = 0;
  }

  // Detector frame indexes and the capture's own counter must stay in step, so
  // between takes only the buffers are cleared; the detector keeps listening.
  function restartListening() {
    clearBuffers();
    detector?.pause();
    detector?.resume();
  }

  function finishTake(event, take) {
    if (event.type === 'discard') {
      clearBuffers();
      report('listening');
      return;
    }
    // Keep the configured pre-roll and a short tail after the last voiced frame.
    const tailFrames = Math.max(1, Math.ceil(TAIL_TRIM_MS / frameMs));
    const cutoff = event.lastVoiceIndex + tailFrames;
    const frames = take.filter(frame => frame.index <= cutoff);
    clearBuffers();
    if (frames.length === 0) { report('listening'); return; }
    const { wav } = encodeTake(frames);
    report('processing');
    try {
      onUtterance?.({ blob: new Blob([wav], { type: 'audio/wav' }), speakMs: event.speechMs });
    } catch (cause) {
      onError?.(cause);
      report('error');
    }
  }

  function handleAudio(event) {
    if (closed || state !== 'listening' && state !== 'recording') return;
    const input = event.inputBuffer.getChannelData(0);
    const samples = new Float32Array(input);
    let sum = 0;
    for (let index = 0; index < samples.length; index += 1) sum += samples[index] * samples[index];
    const rms = Math.sqrt(sum / Math.max(1, samples.length));
    const durationMs = (samples.length / context.sampleRate) * 1000;
    frameMs = durationMs;
    const frame = { index: frameCounter, samples, durationMs, sampleRate: context.sampleRate };
    const detection = detector.push({ rms, durationMs });
    if (state === 'listening') {
      ring.push(frame);
      ringMs += durationMs;
      trimRing();
    } else if (state === 'recording' && utterance) {
      utterance.push(frame);
    }
    frameCounter += 1;
    if (!detection) return;
    if (detection.type === 'start') {
      utterance = ring.slice();
      ring = [];
      ringMs = 0;
      report('recording');
      return;
    }
    if (utterance) {
      const take = utterance;
      utterance = null;
      finishTake(detection, take);
    }
  }

  async function open() {
    if (stream) return;
    if (!navigator.mediaDevices?.getUserMedia) throw new Error(t('这个环境不能使用麦克风。'));
    if (!Context) throw new Error(t('这个环境不支持免提录音。'));
    let media;
    try {
      media = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (error) {
      throw microphoneError(error);
    }
    stream = media;
    try {
      context = new Context();
      await context.resume?.();
      source = context.createMediaStreamSource(stream);
      processor = context.createScriptProcessor(2048, 1, 1);
      sink = context.createGain();
      sink.gain.value = 0;
      processor.addEventListener('audioprocess', handleAudio);
      source.connect(processor);
      processor.connect(sink);
      sink.connect(context.destination);
    } catch (error) {
      release();
      throw error;
    }
    detector = createVadDetector({
      silenceMs: settings.vadSilenceMs,
      minSpeechMs: settings.vadMinSpeechMs,
      maxMs: settings.vadMaxMs,
      sensitivity: settings.vadSensitivity,
    });
    frameCounter = 0;
    clearBuffers();
    report('listening');
  }

  function release() {
    if (processor) {
      processor.removeEventListener('audioprocess', handleAudio);
      processor.disconnect();
      processor = null;
    }
    source?.disconnect();
    source = null;
    sink?.disconnect();
    sink = null;
    stream?.getTracks().forEach(track => track.stop());
    stream = null;
    if (context) {
      const closing = context.close?.();
      closing?.catch?.(() => {});
      context = null;
    }
  }

  const stop = () => {
    if (closed) return;
    closed = true;
    release();
    report('paused');
  };
  signal?.addEventListener('abort', stop, { once: true });

  return {
    /** Opens the microphone and starts listening; throws a user-facing Error when that is impossible. */
    async start() {
      if (closed || signal?.aborted) { closed = true; return; }
      try { await open(); } catch (error) {
        report('error');
        throw error;
      }
    },
    /** Stops feeding the detector. `next` is what the status should say meanwhile ('speaking', 'processing', 'paused'). */
    pause(next = 'paused') {
      if (closed) return;
      clearBuffers();
      detector?.pause();
      report(next);
    },
    /** Listens again, clearing anything recorded while it was paused. */
    resume() {
      if (closed || !stream) return;
      clearBuffers();
      detector?.resume();
      report('listening');
    },
    /** Sends the take being recorded now, even if it is shorter than the minimum speech duration. */
    forceSend() {
      if (closed || state !== 'recording' || !utterance) return;
      const event = detector.forceEnd();
      if (event?.type === 'end') {
        const take = utterance;
        utterance = null;
        finishTake(event, take);
      }
    },
    /** Throws the take being recorded away and keeps listening. */
    cancel() {
      if (closed) return;
      restartListening();
      report('listening');
    },
    stop,
    state: () => state,
    isActive: () => !closed && Boolean(stream),
  };
}
