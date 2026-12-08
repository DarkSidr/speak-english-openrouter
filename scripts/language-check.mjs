// Dev tool: for each locale, synthesize one sentence in that language with the chosen OpenRouter TTS
// model and voice, then transcribe it back with the chosen STT model and compare the words.
// It answers two practical questions: does the voice speak this language at all, and does the
// transcription service accept it? The comparison is transcript word matching, never pronunciation.
// Uses credit; not part of `npm test`.
// Usage: node scripts/language-check.mjs <out-dir> [locale ...]
//   With no locale, every supported one is checked. Set OPENROUTER_API_KEY, and optionally
//   TTS_MODEL, TTS_VOICE, STT_MODEL (the catalog's suggestion is used when they are not set).
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { speechEnv } from "./speech-setup.mjs";

const require = createRequire(import.meta.url);
const { LANGUAGES, LANGUAGE_CODES } = require("../src/backend/languages.cjs");
const { loadAudioCatalog, findTtsModel, findSttModel, formatForModel, suggestedSetup } = require("../src/backend/speech/catalog.cjs");
const { synthesizeSpeech } = require("../src/backend/speech/tts.cjs");
const { transcribeAudio } = require("../src/backend/speech/stt.cjs");
const { compareTranscript } = require("../src/backend/speech/compare.cjs");

const SENTENCES = {
  ar: "الطقس جميل اليوم، فلنذهب للتنزه في الحديقة.",
  ca: "Avui fa bon temps, anem a passejar pel parc.",
  yue: "今日天氣好好，我哋去公園散步啦。",
  "zh-CN": "今天天气很好，我们去公园散步吧。",
  "zh-TW": "今天天氣很好，我們去公園散步吧。",
  da: "Vejret er dejligt i dag, så lad os gå en tur i parken.",
  nl: "Het is mooi weer vandaag, dus laten we in het park gaan wandelen.",
  en: "The weather is nice today, so let's go for a walk in the park.",
  fi: "Tänään on kaunis ilma, joten mennään kävelylle puistoon.",
  fr: "Il fait beau aujourd'hui, allons nous promener dans le parc.",
  de: "Heute ist schönes Wetter, lass uns im Park spazieren gehen.",
  hi: "आज मौसम अच्छा है, चलो पार्क में टहलने चलते हैं।",
  it: "Oggi c'è bel tempo, andiamo a fare una passeggiata nel parco.",
  ja: "今日は天気がいいので、公園を散歩しましょう。",
  ko: "오늘 날씨가 좋으니까 공원에서 산책합시다.",
  ms: "Cuaca hari ini baik, jom kita berjalan-jalan di taman.",
  no: "Det er fint vær i dag, så la oss gå en tur i parken.",
  pl: "Dzisiaj jest ładna pogoda, więc chodźmy na spacer do parku.",
  pt: "O tempo está bom hoje, vamos dar um passeio no parque.",
  ru: "Сегодня хорошая погода, давайте погуляем в парке.",
  es: "Hoy hace buen tiempo, vamos a dar un paseo por el parque.",
  sv: "Det är fint väder i dag, så låt oss ta en promenad i parken.",
  ta: "இன்று வானிலை நன்றாக இருக்கிறது, பூங்காவில் நடக்கலாம்.",
  th: "วันนี้อากาศดี ไปเดินเล่นที่สวนสาธารณะกันเถอะ",
  vi: "Hôm nay trời đẹp, chúng ta đi dạo trong công viên nhé.",
};

const [outDir, ...requested] = process.argv.slice(2);
if (!outDir) {
  console.error("Usage: node scripts/language-check.mjs <out-dir> [locale ...]");
  process.exit(1);
}
mkdirSync(outDir, { recursive: true });
const env = speechEnv();
const catalog = await loadAudioCatalog({ dataDirectory: path.join(outDir, "catalog") });
const suggested = suggestedSetup(catalog);
const ttsModel = findTtsModel(catalog, env.ttsModel || suggested.ttsModel);
const sttModel = process.env.STT_MODEL
  ? findSttModel(catalog, process.env.STT_MODEL)
  : (suggested.sttModel ? findSttModel(catalog, suggested.sttModel) : null);
if (!ttsModel) throw new Error(`The catalog does not know ${env.ttsModel || suggested.ttsModel}.`);
const voice = env.ttsVoice || suggested.ttsVoice || '';
const format = formatForModel(ttsModel);
if (!format) throw new Error(`${ttsModel.id} returns only headerless PCM and cannot be checked here.`);
console.log(`TTS ${ttsModel.id} · voice ${voice || '(default)'} · ${format}${sttModel ? ` · STT ${sttModel.id}` : ' · no STT model'}`);

let failures = 0;
for (const locale of requested.length > 0 ? requested : LANGUAGE_CODES) {
  const text = SENTENCES[locale] ?? SENTENCES[LANGUAGES[locale]?.tts];
  try {
    if (!text) throw new Error("no sample sentence for this locale");
    const audio = await synthesizeSpeech({ text, modelId: ttsModel.id, voice, responseFormat: format, key: env.key });
    writeFileSync(path.join(outDir, `${locale}.${audio.format === 'wav' ? 'wav' : 'mp3'}`), audio.bytes);
    const line = [`${locale}  ${audio.seconds.toFixed(2)}s  ${audio.mime}`];
    if (sttModel) {
      const transcript = await transcribeAudio({
        audioBase64: Buffer.from(audio.bytes).toString('base64'), format: audio.format === 'wav' ? 'wav' : 'mp3',
        language: LANGUAGES[locale]?.tts, modelId: sttModel.id, key: env.key,
      });
      const comparison = compareTranscript(text, transcript.text, { spaced: LANGUAGES[locale]?.spaced ?? true });
      line.push(`transcript word match ${Math.round(comparison.matchRate * 100)}% (${comparison.counts.same}/${comparison.wordCount})`);
      line.push(`"${transcript.text.slice(0, 60)}"`);
      if (comparison.wordCount > 0 && comparison.matchRate < 0.5) line.push("LOW: the voice may not speak this language");
    }
    console.log(line.join("  "));
  } catch (error) {
    failures += 1;
    console.log(`${locale}  FAILED ${error.message}`);
  }
}
if (failures > 0) process.exitCode = 1;
