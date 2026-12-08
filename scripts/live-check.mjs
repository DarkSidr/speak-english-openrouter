// Dev tool: exercise the real OpenRouter endpoints once with the supplied key. Uses credit; not part of `npm test`.
// Usage: node scripts/live-check.mjs [out.mp3] [recording.wav]
//   Every step needs OPENROUTER_API_KEY; speech steps also use TTS_MODEL / TTS_VOICE / STT_MODEL
//   (or the catalog's suggestion). The optional recording.wav is transcribed with the STT model.
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { speechEnv } from "./speech-setup.mjs";

const require = createRequire(import.meta.url);
const { checkKey } = require("../src/backend/speech/connection.cjs");
const { loadAudioCatalog, findTtsModel, findSttModel, formatForModel, suggestedSetup } = require("../src/backend/speech/catalog.cjs");
const { synthesizeSpeech } = require("../src/backend/speech/tts.cjs");
const { transcribeAudio } = require("../src/backend/speech/stt.cjs");
const { compareTranscript } = require("../src/backend/speech/compare.cjs");

const [outFile = "live-check.mp3", recording] = process.argv.slice(2);
const env = speechEnv();
const dataDirectory = path.join(os.tmpdir(), `speak-english-live-${createHash("sha256").update(env.key).digest("hex").slice(0, 8)}`);
let failures = 0;
const timed = async (name, action, report = value => value) => {
  const started = Date.now();
  try {
    const value = await action();
    console.log(`ok   ${name} (${Date.now() - started} ms)  ${report(value)}`);
    return value;
  } catch (error) {
    failures += 1;
    console.log(`FAIL ${name} (${Date.now() - started} ms)  ${error.code ? `${error.code}: ` : ""}${error.message}`);
    return null;
  }
};

const info = await timed("key", () => checkKey({ key: env.key }), key => `label ${key.label ?? "—"} limit ${key.limit ?? "—"} usage ${key.usage ?? "—"}`);
const catalog = await timed("catalog", () => loadAudioCatalog({ dataDirectory }), loaded => `${loaded.tts.length} TTS, ${loaded.stt.length} STT models`);
await timed("wrong key is refused", async () => {
  try {
    await checkKey({ key: "0".repeat(40) });
  } catch (error) {
    if (error.code !== "invalid-key") throw new Error(`expected invalid-key, got ${error.code}: ${error.message}`);
    return true;
  }
  throw new Error("the wrong key was accepted");
}, () => "invalid-key");
if (info && catalog) {
  const suggested = suggestedSetup(catalog);
  const ttsModel = findTtsModel(catalog, env.ttsModel || suggested.ttsModel);
  const sttModel = findSttModel(catalog, env.sttModel || suggested.sttModel);
  const format = ttsModel ? formatForModel(ttsModel) : null;
  const sentence = "I'll tell him about it.";
  if (!ttsModel || !format) {
    console.log("FAIL tts  no usable TTS model in the catalog");
    failures += 1;
  } else {
    const audio = await timed("tts", () => synthesizeSpeech({ text: sentence, modelId: ttsModel.id, voice: env.ttsVoice || suggested.ttsVoice, responseFormat: format, key: env.key }),
      value => `${value.seconds.toFixed(2)}s ${value.mime} ${value.bytes.length} bytes`);
    if (audio) {
      mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
      writeFileSync(outFile, audio.bytes);
    }
  }
  if (!sttModel) {
    console.log("FAIL stt  no transcription model in the catalog");
    failures += 1;
  } else {
    const transcriptOf = async (bytes, inputFormat) => transcribeAudio({ audioBase64: Buffer.from(bytes).toString("base64"), format: inputFormat, language: "en", modelId: sttModel.id, key: env.key });
    if (recording) {
      const bytes = readFileSync(recording);
      const format = bytes.subarray(0, 4).toString() === "RIFF" ? "wav" : "mp3";
      const transcript = await timed("stt recording", () => transcriptOf(bytes, format), value => `"${value.text}" (${value.usage?.seconds ?? "—"} s)`);
      if (transcript) console.log("     transcript word match", `${Math.round(compareTranscript(sentence, transcript.text, { spaced: true }).matchRate * 100)}%`);
    } else {
      console.log("skip stt recording: pass a WAV/MP3 file as the second argument to transcribe a recording");
    }
  }
}
if (failures > 0) {
  console.log(`\n${failures} step(s) failed.`);
  process.exitCode = 1;
} else {
  console.log("\nall steps passed.");
}
