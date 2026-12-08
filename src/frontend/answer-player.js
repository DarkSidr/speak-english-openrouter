/**
 * Plays one base64 audio answer at a time. `play()` resolves when the sound has
 * actually finished (or failed, or was replaced/stopped), never when it merely
 * starts: the hands-free recorder awaits this promise before it listens again,
 * otherwise the microphone could hear the plugin's own answer and send it back
 * as the next turn.
 */
export function createAnswerPlayer(signal, { AudioClass = globalThis.Audio } = {}) {
  let node = null;
  let settle = null;

  function finish() {
    const current = node;
    node = null;
    if (current) {
      current.pause?.();
      current.removeAttribute?.('src');
    }
    settle?.();
    settle = null;
  }

  signal?.addEventListener('abort', finish, { once: true });

  return {
    stop: finish,
    /** Starts one answer and resolves when playback is over. A previous answer is stopped first. */
    play(base64, mime) {
      finish();
      const audio = new AudioClass(`data:${mime};base64,${base64}`);
      node = audio;
      return new Promise(resolve => {
        settle = resolve;
        const ended = () => { if (node === audio) finish(); };
        audio.addEventListener?.('ended', ended, { once: true });
        audio.addEventListener?.('error', ended, { once: true });
        const started = audio.play();
        if (started?.catch) started.catch(ended);
        else if (started === undefined) ended();
      });
    },
  };
}
