/**
 * Adaptive energy-based voice activity detection for the hands-free recorder.
 * It is pure: it takes audio frames ({ rms, durationMs }) and reports where
 * speech starts and ends, so the logic can be tested in Node without a browser
 * or a microphone. The microphone capture itself lives in hands-free.js.
 *
 * The threshold follows the background noise: while nobody speaks, a slow
 * moving estimate of the quiet frames is kept and the speech threshold is a
 * multiple of it. A take starts after a couple of loud frames, ends after enough
 * quiet time, and is discarded when the voiced part is shorter than the minimum.
 */

export const VAD_SENSITIVITIES = Object.freeze(['low', 'medium', 'high']);

const SENSITIVITY_FACTORS = Object.freeze({ low: 2.5, medium: 1.8, high: 1.35 });
const ABSOLUTE_FLOOR = 0.003;
const INITIAL_NOISE_FLOOR = 0.002;
const NOISE_ALPHA = 0.05;
const MIN_NOISE_FLOOR = 0.0005;
const START_FRAMES = 2;
/** The first frames of a session are treated as room noise, even in a noisy room. */
const CALIBRATION_FRAMES = 8;

/** The RMS a frame must reach to count as speech for this noise floor and sensitivity. */
export function energyThreshold(noiseFloor, sensitivity = 'medium') {
  const factor = SENSITIVITY_FACTORS[sensitivity] ?? SENSITIVITY_FACTORS.medium;
  return Math.max(ABSOLUTE_FLOOR, noiseFloor * factor);
}

/** Returns a detector: `push(frame)` gives null or a start/end/discard event. */
export function createVadDetector({ silenceMs = 2000, minSpeechMs = 300, maxMs = 120000, sensitivity = 'medium', calibrationFrames = CALIBRATION_FRAMES } = {}) {
  const silenceLimit = Math.max(1, silenceMs);
  const minimumSpeech = Math.max(0, minSpeechMs);
  const maximumTake = Math.max(1, maxMs);
  let frameIndex = 0;
  let mode = 'listening';
  let paused = false;
  let noiseFloor = INITIAL_NOISE_FLOOR;
  let threshold = energyThreshold(noiseFloor, sensitivity);
  let calibration = [];
  let above = 0;
  let voiceStartIndex = -1;
  let lastVoiceIndex = -1;
  let quietMs = 0;
  let recordingMs = 0;
  let voiceMs = 0;

  function clearTake() {
    above = 0;
    voiceStartIndex = -1;
    lastVoiceIndex = -1;
    quietMs = 0;
    recordingMs = 0;
    voiceMs = 0;
  }

  function finish(force) {
    const event = voiceMs < minimumSpeech && !force
      ? { type: 'discard', voiceStartIndex, lastVoiceIndex, speechMs: voiceMs }
      : { type: 'end', voiceStartIndex, lastVoiceIndex, speechMs: voiceMs, forced: force };
    mode = 'listening';
    clearTake();
    return event;
  }

  return {
    push({ rms = 0, durationMs = 0 } = {}) {
      if (paused) return null;
      const duration = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0;
      const index = frameIndex;
      frameIndex += 1;
      const loud = rms >= threshold;
      if (mode === 'listening') {
        // Calibrate on the first frames: the median is the room, not a word
        // spoken immediately after the screen opens, and it also prevents a
        // noisy room from looking like one endless take.
        if (calibration.length < calibrationFrames) {
          calibration.push(rms);
          if (calibration.length === calibrationFrames) {
            const sorted = [...calibration].sort((left, right) => left - right);
            noiseFloor = Math.max(MIN_NOISE_FLOOR, sorted[Math.floor(sorted.length / 2)]);
            threshold = energyThreshold(noiseFloor, sensitivity);
          }
          return null;
        }
        if (!loud) {
          noiseFloor = Math.max(MIN_NOISE_FLOOR, noiseFloor * (1 - NOISE_ALPHA) + rms * NOISE_ALPHA);
          threshold = energyThreshold(noiseFloor, sensitivity);
        }
        above = loud ? above + 1 : 0;
        if (above >= START_FRAMES) {
          mode = 'speech';
          voiceStartIndex = frameIndex - START_FRAMES;
          lastVoiceIndex = index;
          voiceMs = START_FRAMES * duration;
          recordingMs = START_FRAMES * duration;
          quietMs = 0;
          return { type: 'start', voiceStartIndex };
        }
        return null;
      }
      recordingMs += duration;
      if (loud) {
        lastVoiceIndex = index;
        quietMs = 0;
        voiceMs += duration;
      } else {
        quietMs += duration;
      }
      if (recordingMs >= maximumTake) return finish(true);
      if (quietMs >= silenceLimit) return finish(false);
      return null;
    },
    /** Ends the take at once and sends it even if it is shorter than the minimum. */
    forceEnd() {
      if (paused || mode !== 'speech') return null;
      return finish(true);
    },
    pause() {
      paused = true;
      mode = 'listening';
      clearTake();
    },
    resume() {
      if (!paused) return;
      paused = false;
      mode = 'listening';
      clearTake();
    },
    reset() {
      pause();
      resume();
      frameIndex = 0;
      noiseFloor = INITIAL_NOISE_FLOOR;
      threshold = energyThreshold(noiseFloor, sensitivity);
      calibration = [];
    },
    calibrating: () => calibration.length < calibrationFrames,
    state: () => (paused ? 'paused' : mode),
    threshold: () => threshold,
    noiseFloor: () => noiseFloor,
  };
}
