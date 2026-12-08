// Dev tools share this: the OpenRouter speech settings come from the environment, never from a file in the repo.
// Set OPENROUTER_API_KEY, and optionally TTS_MODEL, TTS_VOICE, STT_MODEL. Real calls cost a little credit.

export function speechEnv() {
  const key = process.env.OPENROUTER_API_KEY ?? "";
  if (!key) throw new Error("Set OPENROUTER_API_KEY (and optionally TTS_MODEL, TTS_VOICE, STT_MODEL) before running this dev tool.");
  return {
    key,
    ttsModel: process.env.TTS_MODEL ?? "openai/gpt-4o-mini-tts",
    ttsVoice: process.env.TTS_VOICE ?? "alloy",
    sttModel: process.env.STT_MODEL ?? "openai/whisper-1",
  };
}

/** Saves the one OpenRouter key and the chosen speech model/voice, plus any other settings the walkthrough wants. */
export async function saveSpeechSettings(call, extra = {}) {
  const speech = speechEnv();
  await call("set-secret", { name: "openRouterKey", value: speech.key });
  await call("save-settings", { ttsModel: speech.ttsModel, ttsVoice: speech.ttsVoice, sttModel: speech.sttModel, ...extra });
  return speech;
}
