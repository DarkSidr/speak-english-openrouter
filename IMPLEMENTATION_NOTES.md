# Speak English — OpenRouter Edition: implementation notes

This edition of the Speak English plugin uses a single OpenRouter API key for
all speech instead of separate Azure Speech and ElevenLabs keys. Text operations
keep using the LearnHarness model configuration (cheap slot or a plugin
override); no LearnHarness credentials are read, copied or re-entered.

This file records what was verified, the decisions taken and what remains
unverified. API claims below were checked against the live OpenRouter
documentation and public catalogs on 2026-12-08 (date of the working session).

## Baseline and provenance

This edition started from version 0.2.0 of the original Speak English plugin.
Its learning method, screens, data model and approved prompt wording are kept;
the speech layer, settings, storage upgrades, tests and documentation were
rewritten here. See [`CREDITS.md`](./CREDITS.md) for attribution and licences.

- Plugin manifest: `apiVersion: 1`, `minAppVersion: 0.7.0`.
- Runtime: no npm dependencies; esbuild is the only dev dependency. Kept.
- Baseline: `npm ci`, `npm test` (203 tests), `npm run check` and
  `npm run build` all passed before this edition's changes.
- Plugin id `speak-english-openrouter` and its own data directory, so an
  installed `speak-english` plugin and its `data/` are never touched.

## Verified LearnHarness facts

(target: installed LearnHarness 0.7.0)

- Plugin layout: `<learning data>/plugins/<plugin-id>/dist/{manifest.json,main.js,backend.cjs,styles.css}`;
  writable data is the sibling `<plugin-id>/data/`, reached through
  `ctx.dataDirectory`. `ctx.handle(name, fn)` registers backend operations,
  `ctx.call(name, input)` invokes them from the frontend.
- Manifest fields used: `apiVersion`, `id`, `name`, `version`,
  `minAppVersion`, `description`, `main`, `backend`, `styles`.
- Frontend API kept: `ctx.registerView`, `ctx.registerAction`,
  `ctx.placeAction`, `ctx.registerSettings`, `ctx.call`, `ctx.ui.mountButton`,
  `ctx.ui.mountSettingsRows`, `ctx.ui.mountModelPicker`, `ctx.app.openView`,
  `ctx.app.openSettings`, `ctx.cleanup`, `ctx.signal`.
- Backend model access: `ctx.inference.catalog()` and
  `ctx.inference.complete({model, purpose, context, options, signal})`.
  Text translation/explanation/questions are unchanged.
- Lesson hand-off still uses the two documented-as-unstable host mechanisms
  (`POST /api/chats` + a `sessionStorage` opening prompt). This dependency is
  unchanged, remains optional, and is documented as fragile.
- Plugin settings are rendered by the plugin itself inside
  `ctx.registerSettings`; the host offers row/widget primitives. No host
  secrets API exists, so the OpenRouter key stays in the plugin's own
  `data/secrets.json` written with mode 0600 through `atomicWrite`.

## Verified OpenRouter facts (2026-12-08)

Base URL `https://openrouter.ai/api/v1`; auth `Authorization: Bearer <key>`.
The key is only used in the backend; it is never put in a URL, log or error.

### Speech synthesis

- `POST /audio/speech`, JSON body:
  `{ model, input, voice, response_format: "mp3" | "wav" | "pcm", speed?, ... }`.
  Default response is raw audio bytes; a non-200 response is a JSON error body.
  `X-Generation-Id` identifies a generation. No per-request price is returned.
- Voice identifiers are model-specific. `GET /audio/speech/models` (public, no
  key needed) lists models with
  `output_modalities[].type = "speech"` and
  `output_modalities[].supported_parameters = { voice: {type:"enum",values:[...]}
  | {type:"unknown"} | absent, response_format:{type:"enum",values:[...]},
  speed:{type:"range",min,max}, instructions, ... }`.
  `GET /audio/speech/models/{author}/{slug}` returns one model.
- Formats observed in the catalog: most models support `mp3`; six support only
  `pcm`/`wav` (Gemini TTS family). `pcm` is headerless, so this edition requires
  `mp3` or `wav` from the selected model and reports unsupported formats.
- The request has no language field: the model infers the language from the
  text/voice. Language codes from the plugin are not sent to TTS.

### Transcription

- `POST /audio/transcriptions`, JSON body:
  `{ model, input_audio: { data: <base64>, format: "wav" }, language?: "en", response_format?: "json" | "verbose_json" }`.
  Empty/whitespace `text` is treated as "no speech", not as a success.
  Responses: `{ text, usage: { seconds, total_tokens, input_tokens,
  output_tokens, cost } }` (usage fields can be absent).
  Provider timeout is documented as 60 s; the plugin keeps its 30 s client
  timeout and 30 s recording limit for sentence takes.
- `GET /audio/transcriptions/models` (public) lists STT models with
  `response_format`, `timestamp_granularities`, `diarize`, `keyterms`.
- The reference sentence is never sent as `prompt` (that would bias recognition
  towards the reference and inflate the match).

### Connection test

- `GET /key` with the bearer key returns key metadata; without/with a bad key
  it returns 401. This is the documented place to validate the key, so
  "Test connection" checks the key, while separate actions test synthesis and
  transcription (a valid key does not prove a model or voice works).

## Design decisions

1. **Honest feedback model.** Azure pronunciation assessment (phoneme accuracy,
   fluency, prosody, IPA "sounds like") is not available through OpenRouter.
   This edition does not fabricate scores. Instead a recording is transcribed by the
   chosen STT model and compared with the reference sentence word by word; the
   learner still makes the Said it / Missed it verdict and FSRS scheduling is
   untouched.
2. **Comparison module.** Deterministic word alignment (Levenshtein with
   backtracking) in `src/backend/speech/compare.cjs`. Statuses per reference
   word: `same`, `replaced` ("heard differently"), `missing` ("not in the
   transcript"), plus `extra` words that appear only in the transcript.
   WER = (subs + dels + ins) / reference words, may exceed 100%, and is labelled
   as a transcript match metric, not a pronunciation score. When the reference
   is empty the metric is absent.
3. **Normalisation rules** (documented in code and README): Unicode NFKC,
   lower-case, apostrophes removed (`I'll` == `ill`), punctuation/symbols
   stripped, whitespace collapsed. Numbers and abbreviations are compared
   literally: `3` does not equal `three`, `Mr.` == `mr`. A hyphen inside a word
   is stripped with the rest of the punctuation, so `well-known` is compared as
   one word (`wellknown`) and a transcript that splits it into two words shows a
   difference. These limits are documented. Spaced languages (English, Russian,
   …) are tokenised on whitespace; languages written without spaces (Chinese,
   Cantonese, Japanese, Thai) are tokenised per letter/number character instead
   of applying English word tokenisation.
4. **Result types.** Old attempts keep their Azure `scores` as historical data
   and are excluded from new metrics. New attempts store
   `attempt.comparison` and `attempt.problems` (words heard differently or
   missing). The UI never presents the transcript match as pronunciation.
5. **Audio storage.** Existing `<sentence-id>.mp3` files keep working. New
   audio records store `mime`; `.mp3` and `.wav` are supported, chosen from the
   model's published `response_format` list (mp3 preferred). `pcm` is refused.
   The cache key is the sentence id plus the recorded synthesis parameters
   (model, voice) kept in `sentence.audio`; changing the model in settings does
   not re-bill existing audio, and re-synthesis stays an explicit per-sentence
   or per-passage action.
6. **Settings.** Required speech fields become: OpenRouter API key (secret),
   TTS model, reference voice, question voice (defaults to the reference voice),
   STT model. Everything else (interface language, language pair,
   review limit/retention, limits, model override) is kept. New profile default
   pair is Russian → English (US), as required; existing passages keep their
   recorded pair.
7. **Catalog.** Public catalogs are fetched on demand, cached in memory and in
   `data/catalog.json` for 24 h; an explicit Refresh bypasses the cache.
   TTS/STT/text model lists are never mixed. Voices come from the selected TTS
   model's `supported_parameters.voice`; a model with an unpublished voice list
   shows a free-form voice field instead. No model or price is hard-coded.
8. **Data migration.** This edition has its own id and data directory. A
   separate script (`scripts/import-old-data.mjs`) imports a
   `speak-english/data/` copy (passages, attempts, FSRS state, audio files) from
   an earlier installation after a backup, never copying secrets and resetting
   speech model settings. In-place replacement of the original id is not done by
   default.
9. **Old Azure fields** (`settings.azureRegion`, secret names) are dropped from
   new data; the store loader merges defaults and a version 2→3 upgrade strips
   the obsolete fields after keeping a backup of the store.

## Verification results (release 0.3.0)

Verified in this working session, on the build that is in `release/`:

- `npm ci` (with a workspace-local npm cache), `npm test`, `npm run check`,
  `npm run build` and `npm run package` all pass. Test count: **248 passing**
  (`node:test`, no network, no paid calls). `npm test` also covers: OpenRouter
  request shapes and error mapping, catalog fetching/caching/failure fallback,
  word comparison, WAV validation, settings validation, store v1→v3 and v2→v3
  upgrades with backups, secrets file permissions, audio file naming by mime,
  and every backend operation through a fake host context and fake fetch.
- `release/speak-english-openrouter-0.4.2.zip` contains only
  `speak-english-openrouter/dist/{manifest.json,main.js,backend.cjs,styles.css,LICENSE,FSRS-LICENSE.txt}`;
  the `.sha256` verifies (`44316d27…42f1af` for the local build). The package
  script is manifest-driven and uses `zip -X`. GitHub Actions rebuilds the
  archive on the runner and attaches its own `.sha256` to the GitHub Release;
  ZIP entries store file timestamps, so the bytes of a CI build can differ from
  a local build, but each `.sha256` always matches its own ZIP.
- **LearnHarness 0.7.0 standalone smoke test** (the installed 0.7.0 app, not the
  0.8.0 checkout): installed the built `dist/` with `scripts/install.mjs` into a
  throwaway `LH_DATA_DIR` (the real user data directory was never touched),
  started the server on a spare port, refreshed/enabled the plugin, and checked:
  - plugin is discovered and enabled with `apiVersion 1`, `minAppVersion 0.7.0`;
  - `get-state` returns the new-profile defaults (Russian → English (US),
    languages unconfirmed, all speech fields empty, `secrets.openRouterKey:
    false`, `lessonAvailable: true` on 0.7.0);
  - `get-speech-catalog` fetched the public OpenRouter catalogs with no key:
    **46 TTS and 36 STT models**, with per-model formats/voices and 24 h caching
    (`cached: false` then `true`);
  - without a key, `test-connection` (and synthesis/transcription) fail with the
    clear Chinese message instead of a network error;
  - a bad key typed in the UI produced the invalid-key message through
    `GET /key` (401 mapped to `invalid-key`);
  - in headless Chrome via CDP the practice view rendered (Chinese UI, Russian →
    English default, the missing-model notices and the settings link), the settings
    page rendered (key row, live catalog counts 46/36, TTS/STT selects), clicking
    the confirm button confirmed the language pair, and selecting a TTS model saved the model
    and auto-selected one of its published voices; selecting an STT model saved
    it; `localStorage` and `sessionStorage` stayed empty (no key, no audio);
  - plugin assets were served by the host (`/api/plugins/<id>/assets/main.js`
    and `styles.css`, 200).
- `scripts/import-old-data.mjs` was tested with a synthetic earlier-version v2
  data directory: dry-run writes nothing, a real run copies `store.json`,
  `audio/`, `readings/` and writes `IMPORTED.txt`, and a second run backs up the
  existing target store before overwriting it.
- No real OpenRouter key was available and no paid TTS/STT call was made. The
  paid paths (synthesis request/response, transcription round-trip, voice test,
  microphone test, real error codes 402/429/timeout) are covered only by the
  fake-fetch unit/integration tests and by unauthenticated live checks of the
  key endpoint and public catalogs. They still need a live run with the user's
  key and explicit permission; `scripts/live-check.mjs` is ready for that.
- Not verified in this environment: a real microphone recording, browser audio
  playback, `test-voice`/`test-transcription`/microphone test UI with a valid
  key, and switching the interface to English in the real app (the i18n unit
  tests pass and the English tables are complete).

## Deviations from the specification / not implemented

- No pronunciation scoring of any kind (by design, not an omission). The UI
  says explicitly that phonetic accuracy and prosody are not measured.
- Cost display: STT `usage.cost` is stored with the attempt when the provider
  returns it; TTS requests do not return a cost, so no cost is shown for
  listening. Pricing is not hard-coded in the UI.
- P1 items (audio-multimodal comment model) are not implemented; the design
  leaves room for it without changing the data model.
- Live paid OpenRouter calls were not run: no key was supplied and no explicit
  permission for paid calls was given. The free checks (public catalogs, key
  validation with a bad key) were run. No real key is committed, logged or
  included in the package.
- Catalog model counts (46 TTS / 36 STT) are what the public API returned on the
  session date; they are not hard-coded anywhere in the plugin.

## 0.4.0: pronunciation hint, AI feedback, free conversation

Three features were added on top of the 0.3.0 edition without changing the
stored-data model (store version stays 3; new settings get their defaults when
an older file is opened).

1. **Pronunciation hint.** `pronunciation-hint` sends one sentence to the
   LearnHarness text model with an English prompt (prompt lives in
   `src/backend/pronunciation-hint.cjs`) and asks for JSON `{ipa, stress, tip}`.
   The reply is parsed with the same `extractJson`/`badReply` helpers as the
   other text operations, length-capped, and stored as
   `sentence.pronunciationHint`, so it is generated once and survives restarts.
   The shadowing screen shows it under the reference sentence; `force: true`
   regenerates it. Tests cover parsing, caching and regeneration.
2. **AI pronunciation feedback.** The public catalog gained a third list,
   `feedback`, fetched from `/api/v1/models?input_modalities=audio` and filtered
   to models that accept audio and answer with text (batch variants, routers and
   non-audio models are excluded). It is cached together with the speech catalog
   (cache version 2). New setting `feedbackModel` (default empty = off, validated
   as a model id). `pronunciation-feedback` checks the recording locally first
   (silent takes are rejected with their peak level and no paid request), then
   calls OpenRouter `POST /api/v1/chat/completions` with an `input_audio` content
   part and `response_format: {type: "json_object"}`. The prompt asks for
   accuracy/fluency/completeness estimates, at most five word issues and a short
   summary; numbers are clamped, strings capped. The UI labels the result as an
   experimental estimate, not a calibrated score. The request builder and parser
   are in `src/backend/speech/feedback.cjs`.
3. **Free conversation.** `conversation-reply` does the whole turn in one
   operation: validates and transcribes the recording (silent/no-speech checks
   shared with shadowing), maps at most the last ten turns into model messages,
   asks the LearnHarness text model for JSON `{reply, corrections, tip}` (a plain
   text reply still works and simply has no corrections), synthesizes the reply
   with the configured TTS voice and returns text, corrections and audio. The
   prompt and parser are in `src/backend/conversation.cjs`; the screen is
   `src/frontend/conversation-screen.js` and the level comes from the new
   `cefrLevel` setting (A1–C2, default B1).

Both paid speech features reuse the existing error mapping: `SpeechError` now
carries interpolation parameters, so the silent-recording message shows the
measured peak. The settings page shows the analysis-model picker with search,
manual id entry, description and an explicit "off" state; the catalog line
counts all three model lists.

Continuous integration runs the suite on Node 22 (`.github/workflows/ci.yml`).
That exposed an `AbortSignal.timeout` difference: its timer is unref'd on Node 22,
so a hung fetch could be cancelled by the test runner before the timeout fired.
`callService` now uses an explicit ref'd `setTimeout` plus `AbortSignal.any`, and
the suite passes on both Node 22 and Node 26.

Verification: `npm test` (240 tests), `npm run check`, `npm run build`,
`npm run package`, plus a headless-browser smoke test against the standalone
server with a seeded passage: home, passage, shadowing (hint button), settings
(all three catalogs and the analysis picker) and the conversation screen all
render with no console errors. No paid API call was made during development; the
new OpenRouter paths are covered by mocked responses only.

### CI and release verification (0.4.0)

- `CI` runs on `main` and `dev` for every push and pull request with Node 22:
  `npm ci`, `npm test`, `npm run check`, `npm run build`. The first runs
  exposed an `AbortSignal.timeout` difference on Node 22 (its timer is unref'd,
  so a hung fetch could be cancelled before the timeout fired); `callService`
  now uses a ref'd timer plus `AbortSignal.any`, and the suite passes on Node 22
  and Node 26.
- `Release` runs from a pushed `v*` tag or from the Actions tab. The v0.4.0 tag
  built the plugin, re-ran the tests, packaged the ZIP and published the GitHub
  Release https://github.com/DarkSidr/speak-english-openrouter/releases/tag/v0.4.0
  with `speak-english-openrouter-0.4.0.zip` and its `.sha256`.

## 0.4.1: free conversation after the first turn

The 0.4.0 screen worked for the first turn and then failed on the next one with
`Cannot read properties of undefined (reading 'totalTokens')`. The conversation
history was sent to the host inference API as real assistant messages
(`{role: 'assistant', content, timestamp}`), but the host normalizes context
against its own `AssistantMessage` shape (api/provider/model/content/usage/
stopReason) and read `usage.totalTokens` of an object that had none. The fix
keeps the same dialogue in the prompt but sends it as plain text inside the one
user message (`conversationUserPrompt` in `src/backend/conversation.cjs`);
the host now sees exactly the same shape as translation and explanation do.
The backend test asserts one user message containing "Conversation so far".
`npm test` is 241 on Node 22 and Node 26; released as v0.4.1 through the
tag-driven workflow.

## 0.4.2: hands-free mode (voice activity detection)

Scope: Shadowing, Recall and Free conversation. The manual recorder is
unchanged; hands-free is an optional layer that produces the same
`{ blob, speakMs }` take the manual recorder produces, so the existing
`blobToWav` -> `score-attempt` / `conversation-reply` pipeline is reused.

- **Detector (`src/frontend/vad.js`).** Pure adaptive energy VAD: RMS per audio
  frame, a slow noise-floor estimate updated only while quiet, an absolute floor,
  a sensitivity multiplier (low 2.5 / medium 1.8 / high 1.35), two loud frames
  to start, and silence/minimum/maximum timers. It returns `start`, `end` and
  `discard` events with frame indexes and the voiced duration; it has no DOM
  dependencies and is covered by `tests/vad.test.cjs`.
- **Capture (`src/frontend/hands-free.js`).** `getUserMedia` with echo
  cancellation/noise suppression/auto gain, `AudioContext` + `ScriptProcessor`
  frames (2048 samples), a short pre-roll ring, and WAV encoding through the
  existing `encodeWav` after resampling to 16 kHz with a new pure
  `resampleTo16k` helper. A take is emitted when the detector ends; the trailing
  silence is trimmed to the last voiced frame plus 250 ms, and the pre-roll keeps
  the first words. `pause('speaking')` is used around every plugin playback, so
  reference audio and model answers are never captured. `stop()`/screen abort
  disconnect the nodes and stop the microphone track.
- **States and controls.** `listening`, `recording`, `processing`, `speaking`,
  `paused`, `error` are rendered as text above the controls; the screens pause
  the capture while a take is scored or the plugin speaks. Buttons: pause/resume,
  send now (`forceSend`), discard (`cancel`). The manual recorder also pauses the
  capture first, so two recorders never open the microphone at once. If the
  microphone or the detector fails to start, the screens fall back to the manual
  controls.
- **Settings.** `handsFree` (default false), `vadSilenceMs` (500–5000),
  `vadMinSpeechMs` (100–2000), `vadSensitivity` (low/medium/high), `vadMaxMs`
  (10000–300000) and `vadPreRollMs` (0–2000), with validation messages and
  English translations. Older stores get the defaults when opened.
- **Tests and checks.** `tests/vad.test.cjs` covers thresholds, start/end,
  too-short discard, maximum duration, pause, forced send and resampling; the
  settings defaults and rules are covered in `tests/storage.test.cjs`; the i18n
  tables stay exact. A headless Chrome smoke test with
  `--use-fake-device-for-media-stream` and a WAV file of silence + a tone proved
  the full sequence in Shadowing (listening -> recording -> submitted take ->
  error for the fake key), Recall (automatic take -> self-check -> verdict) and
  Free conversation (listening -> recording -> processing -> listening again),
  and that the manual Record button still works with hands-free off. No paid
  call is needed by the feature itself; the smoke test used an invalid key and
  only a rejected request (the microphone and detector are local).

## 0.4.3: free conversation no longer hears its own answer

The hands-free conversation could produce a second, unrelated answer. The cause
was the conversation screen's old `playAudio` helper: it returned
`audio.play()`, which resolves when playback *starts*. `playReply` therefore
resumed the hands-free detector while the answer was still coming out of the
speakers; with speakers (or imperfect echo cancellation) the detector heard that
answer, sent it to STT, and the model answered the transcribed plugin audio —
often while the first answer was still playing, so two different phrases were
audible.

- New `src/frontend/answer-player.js`: plays one answer at a time and resolves
  only on `ended`/`error`/stop/abort. Starting a second answer stops the first
  and resolves its promise; aborting the screen stops and resolves it as well.
- The conversation screen uses it for both the automatic answer and the
  "Play again" button, so listening resumes only after the plugin has stopped
  speaking, and two answers can never overlap. The screen stays `busy` for the
  whole answer now, so the manual recorder is disabled while the model speaks.
- `tests/answer-player.test.cjs` covers: the promise waits for the end, a new
  answer stops the old one, abort stops and resolves, and a refused autoplay
  resolves so the screen does not stay busy (252 tests on Node 22 and Node 26).
- Released as v0.4.3 through the tag workflow; the fix is a patch because the
  API, settings and data format are unchanged.

## 0.4.4: hands-free no longer looks stuck in free conversation

Two behaviours made hands-free appear frozen after it was enabled:

1. `open()` in `hands-free.js` did `await context.resume()` before creating the
   audio graph. Outside a user gesture (and depending on the platform's autoplay
   policy) that promise can stay pending, so the microphone stream was open but
   no processor existed: the screen showed no useful state and the model never
   received a take. The graph is now created first and the context is resumed in
   the background; any pointer down resumes it too, and a watchdog reports a
   clear error if no audio frames arrive within 1.5 s.
2. The detector used an initial noise floor of 0.002 with an absolute floor of
   0.006. In a room whose background noise is above that absolute floor, the
   first noisy frame could start a "take" that never ended (the floor was only
   updated while quiet), so the plugin stayed in Recording until the 120 s
   maximum instead of sending anything. The detector now calibrates on the
   median of its first eight frames (about 0.3 s), sets the threshold from that
   room estimate, and the absolute floor is 0.003. Speech is still detected above
   a noisy room, and a quiet room does not trigger on digital silence.

The conversation screen also makes the state visible: a coloured dot (green
listening, red recording, spinner processing/speaking, grey paused), a live
level meter fed by the detector, the text state, and a line saying that the take
is sent after the configured silence. The indicator sits above the message list
so it stays visible as the conversation grows, and the watchdog error tells the
learner to press "Resume hands-free" and allow the microphone. Shadowing and
Recall show the same dot and level.

Tests: 253 on Node 22 and Node 26 (VAD calibration and floor tests added); CI
green; headless Chrome with a fake microphone confirmed the level meter moves,
the states change, and the manual path still works. Released as v0.4.4.

## 0.4.5: the microphone error no longer appears while the plugin is speaking

The 1.5 s no-audio watchdog was armed when the hands-free microphone opened,
but Shadowing pauses the detector to play the reference audio. No frames are
processed while paused, so the watchdog counted that pause as a dead microphone
and showed "The microphone is not sending audio yet" immediately after opening
the exercise, even when the learner had done nothing.

- The watchdog now runs only while the state is `listening`. It is cleared on
  `pause()` (playing, processing) and re-armed on `resume()` (after the reference
  audio, after an answer), so playback time is never counted as silence.
- `resume()` also ignores the first 300 ms of frames; a speaker tail or a click
  cannot start a take, and the audio context gets time to run.
- The error carries `code: 'silent-microphone'`; the screens clear it once real
  audio frames arrive, so a transient problem does not leave a stale red line.
- Verified with headless Chrome: opening Shadowing with a playing reference
  shows `playing -> listening` and no error; with `audioprocess` disabled the
  watchdog still reports the dead microphone; `npm test` is 253 on Node 22 and
  Node 26. Released as v0.4.5.

## 0.4.6: optional automatic pronunciation analysis

The AI pronunciation feedback used to need a double click on every shadowing
take. The settings section for pronunciation analysis now has an opt-in switch,
*Analyse every submitted take automatically (AI, costs credit)*:

- New setting `autoFeedback` (default `false`), validated as a boolean; old
  stores get it through the usual defaults merge.
- The switch appears only after an audio-input model is selected. Its
  description states that each analysed take is one paid request, and the
  manual double-click button remains when the switch is off.
- `src/frontend/feedback-policy.js` (`shouldAnalyseAutomatically`) decides
  whether a take may be sent by itself; it requires the setting, a selected
  model and a non-empty WAV. It is unit-tested so a paid request cannot happen
  just because a model is selected or because the setting was not saved.
- Shadowing calls the existing `pronunciation-feedback` operation right after a
  successful score, shows "Analysing pronunciation…", and guards the result
  against a sentence change while the request is in flight.
- Settings UI smoke test: the switch is hidden until a model is picked and the
  checkbox saves `autoFeedback`; `npm test` is 254 on Node 22 and Node 26;
  released as v0.4.6.

## Unreleased: read-aloud check with a saved history

A new home card, *Read-aloud check*, sits under Free conversation. It reads a
fragment (pasted from a textbook, or filled from an existing passage), sends the
take through the existing transcription and comparison pipeline, and asks the
selected audio-input model for whole-fragment feedback.

- New operation `score-read-check` (`{ text, language, wavBase64 }`): validates
  1–3000 characters and a recording of at most 120 s (a separate 5.2 MB base64
  ceiling), refuses a silent take before any paid request, transcribes with the
  chosen STT model, compares word by word, then calls
  `requestReadingFeedback` in `speech/feedback.cjs`.
- `requestReadingFeedback` uses a whole-text prompt variant (up to 8 words to
  work on, 2–3 sentence summary) and a 90 s timeout; `parseFeedback` now takes
  an optional `maxWords`, so the per-sentence limits are unchanged.
- The result is stored in `state.readChecks` (newest first, last 20 kept) and
  sent to the frontend as part of `clientView`. `store.json` keeps its version
  3: `readState` adds an empty list for stores written before this release, and
  `addReadCheck` tolerates a missing list.
- New screen `readcheck` (`src/frontend/read-check-screen.js`): text field, a
  passage picker, a two-minute recorder, the transcript comparison, the model's
  estimates and weak words, a collapsible history, *Clear check history* and
  *Take the weak spots to the teacher*. The last button uses the new
  `openTeacherChat` in `lesson-start.js`, which opens a teacher session without
  binding it to a passage.
- The home card is enabled only with the OpenRouter key, an STT model and an
  analysis model; otherwise it says what is missing. Both calls are paid and the
  screen says so.
- Tests: `read-checks.test.cjs` (validation, newest-first, 20-item cap),
  feedback prompt/body and the 8-word limit, backend end-to-end (stored record,
  no `referenceText` duplication, missing model/text, silent take costs nothing,
  clearing history). `npm test` is 260 on Node 26.

## Unreleased: English-only interface and prompts

The interface was bilingual (Chinese and English) and its strings were keyed by
Chinese. The interface is now English-only:

- The `language` setting is gone: no interface-language row, no validation rule,
  and `readState` deletes the field from older stores. `messages.cjs` and
  `frontend/i18n.js` return the English source; `en.js` keeps only the 29
  entries whose wording changes with a number.
- `src/frontend/zh.js` and `src/backend/messages-zh.cjs` are deleted.
- The remaining Chinese model prompts were translated to English. The separate
  "approved" prompts for the legacy Chinese → English pair were removed:
  explanations and questions now use the same English prompt for every pair,
  with `replyKeys` still naming that pair's JSON fields `zh` and `en`.
- No Chinese text remains in `src/`. The Chinese language itself stays in the
  language catalog as a practice language, like the other 32.
- Tests were updated for the English messages and prompts; the fixtures for the
  legacy Chinese → English pair stay as data.

`npm test` is 260 on Node 26.

## Unreleased: word confidence and stricter feedback through OpenRouter

OpenRouter has no pronunciation-assessment endpoint, so this is the useful
maximum without a second provider:

- `transcribeAudio` takes `detailed`. When the public STT catalog says the model
  supports `verbose_json` and word timestamps, the request asks for both and
  reads `words[]` with `start`, `end` and `confidence`. Otherwise the request
  stays the old `json` one, so an unknown or unsupported model does not start
  failing.
- `compareTranscript` accepts the provider's words. When at least one word has a
  confidence, the transcript is tokenised from that list and every matched word
  carries `confidence`; a `same` word below `LOW_CONFIDENCE` (0.6) also carries
  `unsure: true`. Counts, WER and match rate are unchanged: an unsure word is
  still a match.
- The comparison also says `confidenceAvailable`. The UI shows a dotted
  underline for unsure words and explains it; when the chosen model reports no
  confidence, it says so and names `microsoft/azure-llm-speech` as an example.
- The pronunciation-feedback request now carries the automatic transcript and
  the unsure words (from the latest comparison for that sentence). The reading
  check passes the same data directly. Both prompts now require the model to
  prefer replaced/missing/uncertain words and to name a sound only when it can
  say what it expected and what it heard.
- Settings mention that word confidence depends on the transcription model.

This remains an estimate, not a phoneme measurement. Tests: detailed STT
request and word parsing, confidence marking without changing the match, the
unsure mark in the frontend, and transcript/unsure words in the feedback
request. `npm test` is 264 on Node 26.

## Unreleased: read-aloud recordings longer than 30 seconds

`recordedWavProblem` had a hard 30-second cap, inherited from the short takes
that shadowing and recall score. The read-aloud check allows two minutes, so a
34-second reading was refused before transcription with "the limit is 30 s".

- `recordedWavProblem` and `transcribeAudio` take an optional `maxSeconds`; the
  default stays 30 seconds, so every sentence-sized take is unchanged.
- `score-read-check` passes `READ_CHECK_MAX_SECONDS` (120), matching the
  recorder and the separate 5.2 MB base64 ceiling.
- Tests: a 45 s WAV is refused by default and accepted with `maxSeconds: 120`,
  and a 35 s read-aloud check records its comparison. `npm test` is 267 on
  Node 26.

## Unreleased: a spoken number and its digit compare as one word

A read-aloud check showed `at seven` in the reference and `at 7` in the
transcript: the STT service had applied inverse text normalisation, and the
literal comparison counted it as a replaced word (71/72). Nothing was wrong with
the pronunciation.

- `normalizePiece` now maps English number words and digits to one canonical
  form (`#7`), so `seven` = `7` and `twenty-one` = `21` compare as the same word.
  The displayed word keeps the reference spelling.
- The canonical form is only used for alignment; word count, WER and match rate
  are unaffected for numbers that really differ (`seven` vs `nine` is still a
  replacement).
- English number words only; other languages keep the literal comparison.
- Tests cover digit/word equality, compounds and a genuine mismatch. `npm test`
  is 267 on Node 26.

## Unreleased: a spoken example in the read-aloud check

The read-aloud check only had the learner's own recording; there was no model to
listen to first.

- New operation `read-check-example` takes the text, validates it with the same
  3000-character rule, and speaks it with the current TTS model and voice. It
  stores nothing and returns base64 audio like `test-voice`.
- The screen has **Example (AI voice)** next to the recorder. The first click is
  a paid synthesis call; the result stays in memory and the button replays it
  until the text, model or voice changes. The example stops when recording
  starts, and recording is disabled while it plays.
- Without a speech model the button is disabled and the card says to choose one;
  the note also says that generating an example costs credit.
- Tests: the operation synthesizes the cleaned text with the configured voice,
  stores no check, and is refused for empty text or no model. `npm test` is 268
  on Node 26.

## Unreleased: feedback language and no invented problems

A read-aloud result at 100% transcript match came back with a Spanish summary and
English tips, and some `heardAs` values simply repeated the word ("with · heard
as with"). The feedback model had ignored the target language and filled the
list with invented issues.

- Both pronunciation prompts now say explicitly: write the summary and every tip
  in English, whatever the target language is, and do not answer in another
  language.
- They also say not to invent problems to fill the list; a transcript that
  matches the reference is not a problem by itself, and a clear recording gets an
  empty `words` array.
- `parseWords` drops `heardAs` when it normalises to the same word, so the UI no
  longer prints "heard as with" for an unchanged word.
- Tests cover the redundant `heardAs` and the English instruction in the prompt.
  `npm test` is 269 on Node 26.

## Unreleased: local pronunciation assessment through OpenPronounce

OpenPronounce (AGPL-3.0, Python) scores a recording on CPU with Wav2Vec2 and
gives word and phone errors. It is a separate local service, not an OpenRouter
model, so the plugin can offer a measured pronunciation check without another
account.

- `tools/openpronounce-server.py` is a small standard-library HTTP service:
  `GET /health` returns the version and languages; `POST /assess` takes
  `{audio_base64, text, language}` and returns a compact result (scores,
  reliability, transcription, word/phone errors). It loads the models once,
  serialises inference with a lock, and calls `assess(acoustic=False,
  prosody=False)` so the service stays offline and fast after the first request.
- Settings: `localAssessment` (off by default) and `localAssessmentUrl`
  (`http://127.0.0.1:8765`). The URL is validated to loopback only, so audio
  cannot be posted to another host. The settings page has a toggle, the URL
  field and **Test the local service**.
- Backend operations: `test-local-assessment` and
  `local-pronunciation-assessment`. The latter validates the text and WAV (up to
  the 120 s read-aloud limit), refuses a silent take before any request, maps the
  plugin locale to an OpenPronounce language, and returns the assessment without
  storing it.
- UI: a shared `local-assessment-view.js`; Shadowing and Read-aloud check show
  **Assess locally (free)** after a take, with overall/accuracy/fluency/prosody,
  the unreliable warning, the local transcription and word/phone errors.
- On this machine: Python 3.13 venv in `~/.local/share/openpronounce`, models in
  the HuggingFace cache (about 4.8 GB), user unit `openpronounce.service` on
  port 8765. English works without `espeak-ng`; other languages need it.
- Tests: backend operations with fake local routes (health, payload, disabled,
  unsupported language, silent take), settings validation, and the full path
  against the running service was checked manually. `npm test` is 271 on
  Node 26.

## Unreleased: a read-aloud check that is local only

The local scorer was an extra button after the paid OpenRouter check, which made
the learner pay for an analysis they did not want.

- New setting `readCheckSource`: `'ai'`, `'both'` (the old behaviour: AI check,
  local on demand) or `'local'`. Default `'ai'`.
- In `'local'` mode, the home card and the screen no longer require the
  OpenRouter key, an STT model or an analysis model; the recording goes only to
  `POST /assess` on the local service.
- New backend operation `local-read-check` runs the same local assessment and
  stores a history record with `source: 'local'` and the compact OpenPronounce
  result. The history, its summary and the teacher prompt understand local
  records (score plus expected/heard phones) as well as AI records.
- The local button in `'both'` mode is hidden in `'ai'` mode.
- The settings page gets a *Read-aloud check assessment* dropdown.
- Tests: local-only check stores the record and makes exactly one local request,
  settings validation. `npm test` is 272 on Node 26.

## Unreleased: structured local results

The local service returned only scores and flagged errors; the OpenPronounce web
UI showed much more. The plugin result now carries the same useful structure:

- `POST /assess` also returns every word (`word`, expected/heard phones,
  `mispronounced`/`missing`, recogniser confidence) and a `flagged` count.
- `local-assessment-view.js` shows *N of M words need work*, the whole text with
  flagged words highlighted, *Sounds to work on* (repeated phone substitutions
  such as `ð → s`, counted across words), and each flagged word with
  expected/heard phones and confidence.
- Local records keep this in the history; the teacher prompt already reads the
  local errors, so *Take the weak spots to the teacher* now works from the same
  structured data without another AI call.
- A unit test covers the phone-pattern grouping. `npm test` is 273 on Node 26.

## Unreleased: local scores on every speaking step, and service control

- New setting `autoLocalAssessment` (default off): with it on, Shadowing, Recall
  and Review score every take with OpenPronounce without a button. Shadowing
  keeps the old **Assess locally (free)** button when it is off; the shared card
  back used by Recall and Review gets the same button.
- Free conversation, when automatic local scoring is on, scores every learner
  turn after the reply has played and shows a one-line local result in the
  bubble. **Finish conversation** averages the scores and shows one
  `renderLocalAssessment` block with every flagged word and repeated phone
  pattern (`aggregateLocal`).
- The settings page has **Start OpenPronounce**, **Stop OpenPronounce**, a
  running/stopped line and the existing connection test. Backend operations
  `local-service-status` and `local-service-control` run
  `systemctl --user <start|stop|restart> openpronounce.service`; the action is
  restricted to that unit and those verbs.
- Tests: aggregate/summary helpers and the invalid service action. `npm test` is
  274 on Node 26.

## Unreleased: local scores for Respond and free conversation

- New operation `local-free-assessment`: the same local service with an empty
  reference text, so OpenPronounce scores an answer as free speech. The service
  already supported this; the compact result is score, dimensions, transcription
  and unclear words.
- Respond calls it after an answer when automatic local scoring is on (or shows
  **Assess locally (free)** when it is off); the local block appears under the
  answer. Free conversation scores each learner turn and aggregates at the end,
  as described above.
- Free-speech local results have their own view: score chips, reliability, local
  transcription and unclear words (no word grid or reference phones).
- Tests: the free-speech operation sends `text: ""` and returns the assessment.
  `npm test` is 275 on Node 26.

## Unreleased: free conversation is scored as free speech

The conversation screen passed each turn's ASR transcript to the local service as
the reference text. A transcript is only what the recogniser heard, not what the
learner meant, so OpenPronounce compared the audio with a possibly wrong text:
words appeared as "not said", it invented phones worth working on, and the turn
was marked unreliable ("the recording did not match the text"). The finish screen
then merged errors from different turns into one list.

- Conversation turns now call `local-free-assessment` (empty reference text),
  which is the mode OpenPronounce provides for spontaneous speech.
- The per-turn line is `Local {score}% · N unclear words`; the finish summary is
  a free-speech aggregate with average scores and deduplicated unclear words.
  There are no expected/heard phone errors without a reference, and no
  "did not match the text" warning for a normal take.
- Read-aloud, Shadowing, Recall, Review and Respond still use read mode with the
  sentence as reference where one exists; Respond uses free speech.
- Tests cover the free aggregate and summary line. `npm test` is 275 on Node 26.

## Unreleased: short conversation turns no longer poison the summary

A conversation summary showed a score and "too little clear speech to score this
take" at the same time: one short turn had `reliable: false`, the aggregate set
its own flag to false, and the average still included that turn.

- `aggregateLocal` now averages only turns with `reliable !== false` when at
  least one is usable; if none is, it keeps all and reports a hint. It carries
  `turns`, `reliableTurns` and `unreliableTurns`.
- The free-speech summary says "{unreliable} of {total} turns were too short to
  score; the average uses the other {reliable}." or asks for longer sentences
  when none were scored. The per-turn line says "too short to score".
- Tests cover the exclusion and the message. `npm test` is 275 on Node 26.

## Unreleased: conversation analysis on the whole session

Scoring each turn separately made short conversational replies look like a
problem ("too short to score") and produced many tiny, unreliable results. The
conversation now keeps each learner WAV and runs one free-speech analysis when
the conversation finishes:

- `mergeWavs` joins the 16 kHz mono takes with a 0.35 s gap, so words from
  different turns do not run together. The result is one local
  `POST /assess` with an empty reference text.
- The finish screen runs it automatically when `autoLocalAssessment` is on, or
  offers **Assess the conversation locally (free)**. The result is a normal
  free-speech block: scores, transcription, unclear words. There are no per-turn
  "too short" lines and no per-turn aggregation.
- Shadowing, Recall, Review, Respond and Read-aloud still score their own takes.
- Tests: WAV merging with a gap. `npm test` is 276 on Node 26.

## Unreleased: a richer whole-session result

The whole-session free result was only a score and a list of unclear words. The
service now returns the free transcript's words with timestamps, an `unclear`
flag and the recogniser's confidence; the view adds audio/speech duration,
speaking rate, an "N of M words unclear" line, a word grid with unclear words
highlighted, and the confidence for each unclear word.

The conversation summary also lists the learner's turns as transcribed by the
conversation model (more readable than the local Wav2Vec2 transcript) and hides
the local transcription there; other free-speech screens keep it. `npm test` is
276 on Node 26.
