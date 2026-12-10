# Speak English — OpenRouter Edition

[![CI](https://github.com/DarkSidr/speak-english-openrouter/actions/workflows/ci.yml/badge.svg)](https://github.com/DarkSidr/speak-english-openrouter/actions/workflows/ci.yml)
[![Release](https://github.com/DarkSidr/speak-english-openrouter/actions/workflows/release.yml/badge.svg)](https://github.com/DarkSidr/speak-english-openrouter/releases)
[![License: AGPL-3.0-only](https://img.shields.io/badge/license-AGPL--3.0--only-blue)](./LICENSE)

Turn what you want to say, written in your own language, into the language you
are learning, and drill it until you can say it out loud without thinking. Paste
a short passage; the plugin translates it, synthesizes reference audio, and takes
you through listening, shadowing, reading along and recall. Sentences you can
say enter spaced review, where each card shows only the meaning in your own
language and you have a few seconds to start speaking.

One OpenRouter key powers both kinds of speech:

| What | Service | Where it is set |
| --- | --- | --- |
| Reference audio and question audio | OpenRouter text-to-speech | This plugin's settings |
| Understanding a recording | OpenRouter transcription | This plugin's settings |
| Translation, explanations, questions, lessons | The model configured in LearnHarness (the cheap slot by default) | LearnHarness settings, or this plugin's settings |

Azure, ElevenLabs and OpenAI accounts are not needed. LearnHarness credentials
are never read or copied: text operations use the model configuration that is
already there.

- LearnHarness plugin `apiVersion: 1`, `minAppVersion: 0.7.0`
- English interface, 33 practice languages
- New profiles start with Russian → English (US)
- Licence: AGPL-3.0-only; the FSRS-6 scheduler is MIT (see
  [`FSRS-LICENSE.txt`](./FSRS-LICENSE.txt))

## The method

The plugin follows the routine in Li Xiaolai's *1000 Hours*: write what you want
to say in your own language, have it turned into the language you are learning
and into speech, shadow it, recite it, review it. It changes two things in that
routine and adds a time limit:

1. **Your own sentences.** Nothing comes from a textbook. You practise what you
   actually need to say in a group meeting or in small talk, in the register you
   choose (formal or casual).
2. **The cue is the meaning, not the previous sentence.** Reciting a passage
   trains "sentence 3 follows sentence 2". A card here shows the meaning in
   your own language and asks for the sentence. Only this direction is scheduled.
3. **Each sentence is scheduled by how well you remember it.** Review uses
   FSRS-6 with a 95% target retention and a daily cap.
4. **Speaking has a deadline.** A review card gives you time to read the cue
   plus a few seconds to think; not starting in time counts as a miss. A missed
   card comes back after 10 minutes.
5. **You judge, the transcript informs.** Two buttons: *Said it* or *Missed it*.
   The recording is transcribed and compared with the sentence in the background;
   it never decides the schedule.
6. **A sentence you keep missing gets sorted before it gets explained.** First
   you try once more with no time limit. If you can say it, only speed is
   missing and nothing is explained. If not, the model explains where the
   sentence is hard and proposes a simpler wording or a split into two
   sentences, which you can adopt in its place.

## What you need

- LearnHarness **0.7.0 or newer**.
- An [OpenRouter](https://openrouter.ai/) account with credit.
- For building from source only: Node.js 22+ and npm (the released ZIP needs
  neither).

Speech calls cost money on your OpenRouter balance: synthesis is billed by the
model (usually per character), transcription usually per second of audio. The
plugin does **not** hard-code prices or show invented cost estimates: check the
model page in the OpenRouter catalog and your OpenRouter usage page. Choosing a
model in the plugin is free; the two "test" buttons and any real synthesis or
transcription are paid calls.

## Install

### From the release ZIP

1. Download `speak-english-openrouter-<version>.zip` and check it against the
   `.sha256` file (optional):

   ```sh
   shasum -a 256 -c speak-english-openrouter-0.4.6.zip.sha256
   ```

2. Unzip it into the LearnHarness plugin folder. The ZIP contains
   `speak-english-openrouter/dist/...`, so unzip it directly into
   `<LearnHarness data>/plugins/`. On Linux that is usually
   `~/.config/LearnHarness/data/plugins/`; the LearnHarness plugins/settings
   page shows the data folder it is using. The layout after unzipping:

   ```
   <data>/plugins/speak-english-openrouter/dist/manifest.json
   <data>/plugins/speak-english-openrouter/dist/main.js
   <data>/plugins/speak-english-openrouter/dist/backend.cjs
   <data>/plugins/speak-english-openrouter/dist/styles.css
   ```

3. In LearnHarness, refresh the plugins list, enable the plugin's entry and
   restart the app once so the sidebar entry and the page title appear.

### From source

```sh
npm ci
npm run build
node scripts/install.mjs ~/.config/LearnHarness/data
# or, passing the same path through npm:
npm run install:local -- ~/.config/LearnHarness/data
```

`install.mjs` reads the id from `manifest.json` and copies `dist/` to
`plugins/speak-english-openrouter/dist`; it never touches a `data/` folder.

## First run: three settings

Open the plugin's settings page:

1. **OpenRouter API key.** Paste it and press Save. The key is stored only in the
   plugin's own data folder (`data/secrets.json`, owner-only `0600`), never in
   the browser's `localStorage`, and it is only read by the plugin backend. The
   field clears after saving and the key is never shown again; the status next
   to the label says "Set". Use **Check the key** to verify it.
2. **Speech synthesis (TTS).** Wait for the public model catalog to load (46 TTS
   models at the time of writing), pick a model that can return `mp3` or `wav`,
   then pick one of that model's own voices. Models that only return headerless
   `pcm` are shown but cannot be saved as the active model. A model that does
   not publish a voice list asks you to type the voice ID from the provider's
   documentation. The **question voice** is optional and defaults to the same
   voice.
3. **Transcription (STT).** Pick one of the public transcription models. Most
   support English and a wide set of other languages.
4. **Pronunciation analysis (optional).** Pick one of the audio-input models in
   the "Pronunciation analysis (AI, experimental)" section to enable the paid
   AI feedback in shadowing. Leave it empty to switch the feature off; nothing
   is sent until a model is chosen.

Then:

- **Check the key** validates the key with `GET /key` (free).
- **Generate a test phrase** synthesizes a short sentence with the chosen model
  and voice (paid) and plays it. Paid and destructive actions ask for a second
  click: the button says "Click again to confirm" for a few seconds.
- **Test the microphone and transcription** records about 4 seconds, transcribes
  it, shows the recording's peak level and the same word comparison used in
  practice (paid).

The interface is English-only.

## Using it

1. **New passage**: write one to four sentences in your own language, choose
   formal or casual, press Translate.
2. **Confirm** the translations (edit any sentence, switch between the
   "sentences" and "brief/elaborate" versions), then **Confirm and synthesize
   audio**. Reference audio for each sentence is generated with the chosen TTS
   model and voice.
3. **Passage screen**: play each sentence, listen once, shadow it, record
   yourself. Recordings are transcribed and compared word by word.
4. **Recall**: see the sentence in your language and say it. The first
   successful recall schedules the sentence for the next study day; a miss means
   "try again tomorrow".
5. **Daily practice** and **Review** take over from there: listening, shadowing,
   recall and timed review cards.
6. **Optional exercises**: questions about the passage, listen-once reading,
   respond-in-your-own-words, whole-passage readings and speed runs.
7. **Explanations**: a sentence you keep missing can be explained by the
   LearnHarness model, optionally simplified or split.

### Pronunciation hint (IPA)

On the shadowing screen, under each sentence, **Show pronunciation hint (IPA)**
asks the LearnHarness text model for two things and stores them with the
sentence (so they are generated once):

- a broad IPA transcription of the whole sentence, with stress marks;
- the same sentence with stressed syllables in capitals (`I'm RUNning LATE...`);
- optionally one short tip about linking or a hard sound.

It is a reading aid generated by a model, not a measurement of the learner's
speech. **Regenerate hint (AI)** asks again if the hint looks wrong.

### AI pronunciation feedback (experimental)

After a shadowing take, if an analysis model is selected in the settings,
**Analyse pronunciation (AI, costs credit)** sends the recording to that
audio-input model together with the reference sentence. The model returns:

- estimated **accuracy**, **fluency** and **completeness** (0–100);
- up to five words worth working on, with what it heard instead and one tip;
- one short summary. The summary and tips are always written in English.

These are the model's estimates from listening, not a calibrated pronunciation
score, and they are labelled that way in the UI. The request also carries the
automatic transcript and the words the transcription model was unsure about, so
the analysis can prefer those words instead of guessing. The recording leaves
the computer for the chosen provider (through OpenRouter); the model is chosen
by the learner, not hard-coded. The same model can be changed at any time from
the catalog (which is public and filtered to models that accept audio input).

**Word confidence.** Some transcription models report how sure they were of each
word. When the chosen model does, a word the recognizer was unsure about gets a
dotted underline in the comparison; it is a hint about where to listen, not a
pronunciation score. `microsoft/azure-llm-speech` (through OpenRouter) is one
model that reports it. The plugin asks for `verbose_json` and word timestamps
only when the public catalog says the model supports them.

**Automatic analysis (off by default).** In the same settings section, once an
analysis model is selected, *Analyse every submitted take automatically (AI,
costs credit)* removes the per-take click: every scored shadowing take is sent
to the model right away and the result is shown below the comparison. It is one
paid request per take; the switch is off until the learner turns it on, and the
manual double-click button stays available when it is off.

### Local pronunciation assessment (OpenPronounce)

OpenPronounce is an optional local scorer: it runs on this computer, needs no
API key, and the recording never leaves the machine. It gives an overall score
with accuracy, fluency and prosody, and names the words and phones it heard
differently. English has a trained scorer; French, Spanish, German, Italian,
Portuguese and Dutch are available too.

It is not bundled with the plugin and is not installed by the ZIP. On this
computer it lives in `~/.local/share/openpronounce` with its own Python 3.13
virtual environment, and runs as the user service `openpronounce.service` on
`http://127.0.0.1:8765`. The source of the service is
`tools/openpronounce-server.py` in this repository.

**Install it once** (the first run downloads two Wav2Vec2 checkpoints, about
2.4 GB):

```sh
uv venv --python 3.13 ~/.local/share/openpronounce/venv
uv pip install --python ~/.local/share/openpronounce/venv/bin/python \
  torch --index-url https://download.pytorch.org/whl/cpu
uv pip install --python ~/.local/share/openpronounce/venv/bin/python openpronounce
```

`ffmpeg` is needed; languages other than English also need `espeak-ng` (install
it with your package manager). Start the service:

```sh
~/.local/share/openpronounce/venv/bin/python tools/openpronounce-server.py
```

A systemd user unit keeps it warm; the plugin only needs the URL. In the plugin
settings, **Local pronunciation assessment** turns it on, **Local service URL**
is `http://127.0.0.1:8765`, and **Test the local service** shows the version and
languages. The URL must be loopback: the audio is never sent to another host.

Once enabled, the local result shows the overall, accuracy, fluency and prosody
scores, an unreliable-recording warning when the take does not match the text,
the local transcription, how many words need work, the whole text with flagged
words, the phone substitutions that repeat (**Sounds to work on**), and each
flagged word with expected/heard phones and the recogniser's confidence. It
costs no OpenRouter credit. The scores are a model estimate, not a calibrated
human rating.

**Where it runs.** With *Assess every speaking take locally* on, Shadowing,
Recall, Review and Respond score each take automatically; without it they offer
**Assess locally (free)**. Respond has no reference sentence, so its answer is
scored as free speech: score, accuracy/fluency/prosody and unclear words. A free
conversation keeps the learner's turns and scores the whole session once at the
end, with a short gap between turns. Short replies are fine: the local model
gets all the speech together as free speech. The finish screen shows the score,
dimensions, audio and speech time, speaking rate, the session's words with
unclear ones highlighted (and how unsure the recogniser was), and the learner's
turns as transcribed by the conversation model. With automatic local scoring off,
the finish screen offers **Assess the conversation locally (free)**. In `local` read-aloud mode the
result is stored in the history, and **Take the weak spots to the teacher**
sends the local word/phone errors. The settings also **Start OpenPronounce** /
**Stop OpenPronounce** the user service and show whether it is running.

The first request loads the models (a few seconds); a warm short sentence takes
well under a second on CPU, and a long read-aloud takes longer.

### Free conversation

**Start a free conversation** (on the daily-practice home) opens a push-to-talk
chat with no passage and no schedule: say a sentence, the plugin transcribes it,
the LearnHarness model answers in character, and the answer is spoken back with
the plugin's TTS voice. Real mistakes in the learner's last message are
returned as at most two gentle corrections with a short reason in the learner's
own language. The CEFR level in the settings (A1–C2, default B1) is passed to
the model.

Each turn costs three calls: transcription (OpenRouter), the text model
(LearnHarness), and synthesis (OpenRouter). **Finish conversation** shows the
collected corrections; the conversation itself is not saved.

### Read-aloud check

**Start a read-aloud check** (under Free conversation on the daily-practice
home) turns any fragment into a reading exercise without a passage or a
schedule. Paste a dialogue or a short text from a textbook — or pick one of your
passages to fill the field — and read it aloud. The take is capped at two
minutes. The plugin then:

- transcribes the recording and compares the transcript with the text word by
  word (the same comparison as shadowing, so it describes the **transcript**,
  not pronunciation);
- sends the recording and the whole text to the chosen pronunciation-analysis
  model, which estimates accuracy, fluency and completeness and names up to
  eight words or phrases worth working on, with one tip each; the summary and
  tips are in English;
- keeps the text, the comparison, the model's feedback and the recording
  details in a history of the last 20 checks.

The history is on the same screen: open a past check to see its marked words and
tips, **Clear check history** removes it, and **Take the weak spots to the
teacher** opens a new LearnHarness lesson whose first message lists the latest
checks and their problem words, so the teacher can drill them with you. The
teacher button appears when the app supports lessons and a strong model is
configured.

**Example voice.** **▶ Example (AI voice)** reads the whole fragment with the
speech model and voice from the settings, so there is a reference to listen to
before recording. It is one paid synthesis call; the audio is kept only in the
screen's memory, so the button replays it until the text changes. A better TTS
model or voice in the settings gives a better example; nothing about the
comparison or the analysis changes.

By default the check needs the OpenRouter key, a transcription model and a
pronunciation-analysis model; the home card stays disabled and says which one is
missing. Every AI check is two paid calls: transcription and analysis.

**Local-only check.** In the settings, *Read-aloud check assessment* can be set
to *Local OpenPronounce only*. Then a check needs no OpenRouter key, spends no
credit and sends the recording nowhere: OpenPronounce on this computer returns
the overall/accuracy/fluency/prosody scores and the words and phones it heard
differently. The result is stored in the same history, and *Take the weak spots
to the teacher* uses those word/phone errors instead of an AI summary. The other
options are *OpenRouter AI only* and *OpenRouter AI, with local on demand*.

Old audio is **not** re-generated when you change the model or voice: existing
recordings stay until you ask for new ones. On a passage screen,
**Re-synthesize all audio with the current settings** regenerates every sentence
of that passage with the current TTS model and voice (paid); a per-sentence
action exists too.

### Hands-free mode (voice activity detection)

Hands-free is **off by default** and is enabled in the plugin settings. It works
entirely inside the plugin: the microphone is analysed on the device with an
adaptive energy detector (Web Audio API), so there is no ONNX model to download,
no Python/Docker/CUDA, no extra server, and **listening costs no OpenRouter
credit**.

- **Shadowing and Recall:** the plugin starts listening when the exercise
  appears, and again after the reference audio finishes or the next exercise
  opens. Say the sentence and pause: after the configured silence the take is
  encoded to the same 16 kHz mono WAV the manual recorder produces and sent
  through the existing transcription pipeline. Sounds shorter than the minimum
  speech duration are ignored as noise.
- **Free conversation:** listens when the screen opens and after the model's
  spoken answer ends; while the answer plays the detector is paused, so the
  plugin never records its own voice.
- **States** are shown above the controls with a live dot, a level meter and
  the text: Listening, Recording, Processing, Speaking, Paused, Error. If the
  microphone sends no audio at all (permission or suspended audio context), the
  screen says so instead of waiting silently; that warning only appears while
  the plugin is actually listening, never while it plays its own audio. The
  first frames calibrate the room noise, so a fan or an air conditioner is not
  mistaken for one endless take.
- **Controls:** *Pause/Resume hands-free*, *Send now* (submit the take being
  recorded), *Discard this recording*. The manual Record button (or Space in
  Recall) keeps working; it pauses the hands-free listener while recording.
- **No clipped words:** a pre-roll buffer from before the detected speech start
  is kept, and the trailing silence is trimmed only after the last voiced frame
  plus a short tail.
- **Settings:** enable/disable, silence duration (500–5000 ms, default 2000),
  minimum speech (default 300 ms), sensitivity (low/medium/high), maximum take
  (default 120 s) and pre-roll (default 300 ms).
- **Fallback:** if the microphone or the detector cannot start, the error is
  shown and the manual recorder stays available.

MVP scope: Shadowing, Recall and Free conversation; the other exercises still
use the manual recorder. The detector is energy-based, so a very noisy room can
still trigger a take — sensitivity and minimum speech duration are the controls
for that. A Silero/ONNX detector may follow if the plugin asset pipeline can
serve its model.

## What "scores" mean here (and what they do not)

OpenRouter does not provide Azure-style pronunciation assessment: no phoneme
accuracy, no fluency/prosody scores, no IPA "sounds like". This plugin never
invents them. Instead:

- Your recording is transcribed by the STT model.
- The transcript is compared with the reference sentence word by word:
  **same**, **heard as another word**, **not in the transcript**, plus words the
  transcript added.
- The UI shows a **transcript word match** percentage and **WER** (word error
  rate). Both describe the *transcript*, not your pronunciation.
- The plugin says explicitly: a transcript difference can be a recognition
  error, and a perfect transcript does not prove correct pronunciation. Use it
  to find words worth repeating, not as a phonetic score.
- A dotted underline marks a word the transcriber itself was unsure about. It
  says nothing about which sound was wrong; it only points at a word worth
  repeating.
- Attempts made before a speech-provider change keep their old scores as
  historical data, but those scores are not mixed into the new average and are
  not shown as pronunciation feedback for new attempts.

Comparison rules: Unicode NFKC, lower case, apostrophes removed (`I'll` = `ill`),
punctuation and symbols ignored, whitespace collapsed. Numbers are compared by value
(`7` = `seven`, `21` = `twenty-one`, English number words); abbreviations are
literal (`Mr.` = `mr`). Languages written without spaces
(Chinese, Cantonese, Japanese, Thai, …) are compared letter by letter instead of
with English word tokenisation. A hyphenated compound such as `well-known` is one
word; if the transcript writes it as two words, it shows as a difference. These
limits are documented in the code and are visible in the UI wording.

## Languages

The default profile is **Russian → English (US)**. Either side can be changed to
any of 33 languages in the settings; the plugin swaps the two if you pick the
language the other side already has, and the reading-speed default follows the
native language. Existing passages keep the language pair they were created
with, even after the settings change.

## Data, privacy and migration

- Everything lives in `<data>/plugins/speak-english-openrouter/data/`:
  `store.json` (passages, sentences, attempts, reading checks, settings),
  `secrets.json` (the OpenRouter key, `0600`), `audio/` (synthesized sentence
  and question audio), `readings/` (whole-passage recordings) and
  `catalog.json` (the 24-hour model catalog cache).
- A read-aloud check stores the text you read, the transcript comparison and the
  model's feedback, but not the recording itself; the last 20 checks are kept.
- Each stored sentence audio record keeps the synthesis model, voice and mime
  type it was made with, so a model change never silently re-bills old audio.
- Browser storage: the plugin does not keep audio or the key in
  `localStorage`/`sessionStorage`; a key typed in settings is sent to the
  plugin backend and is never rendered back into the page.
- Sent to OpenRouter: the sentence text and chosen voice for synthesis; the
  recording for transcription; for a read-aloud check, the recording and the
  text you read go to the analysis model you chose. Text
  translation/explanations go through your LearnHarness model configuration,
  not OpenRouter. Taking weak spots to the teacher sends their summary to your
  LearnHarness teacher session.
- No telemetry; no other network calls.

### Importing practice data from an earlier installation

Passages, FSRS state, attempts and cached audio from an earlier installation of
this plugin (the version that used Azure and ElevenLabs) can be imported:

```sh
node scripts/import-old-data.mjs \
  ~/.config/LearnHarness/data/plugins/speak-english/data \
  ~/.config/LearnHarness/data/plugins/speak-english-openrouter/data
```

The script backs up an existing target `store.json` first, copies `audio/` and
`readings/`, and never copies secrets. On first open the plugin upgrades the
store: it removes the obsolete Azure region and ElevenLabs voice settings, keeps
all passages/sentences/attempts, and keeps historical Azure scores only as
history. It does not synthesize any new audio during the import; use the
per-passage "re-synthesize" action when you want OpenRouter audio. Add
`--dry-run` to see what would happen without writing anything.

## Development

```sh
npm ci
npm test          # 276 tests, node:test, no network and no paid calls
npm run check     # syntax check of every source, test and script file
npm run build     # dist/ (esbuild: main.js for the browser, backend.cjs for Node)
npm run package   # release/speak-english-openrouter-<version>.zip + .sha256
```

The package script is manifest-driven: the ZIP contains `<id>/dist/...` and
unzipping it into `<data>/plugins/` installs the plugin.

Interface text is written in English and passed through `t()`.
`src/frontend/en.js` holds just the English plurals that depend on a number;
every other string is used as written. Add a new string with `t('English text')`.

### Branches, CI and releases

- `main` — stable, released code; `dev` — integration branch; short-lived
  `feat/...` / `fix/...` branches are cut from `dev` and merged back into it by
  pull request.
- **CI** (`.github/workflows/ci.yml`) runs on every push and pull request to
  `main` and `dev`: `npm ci`, `npm test`, `npm run check`, `npm run build`.
- **Release** (`.github/workflows/release.yml`) runs on a pushed tag `v*` or
  manually from the Actions tab: it bumps or reads the version, rebuilds and
  re-tests, packages the ZIP and attaches the ZIP + `.sha256` to the GitHub
  Release. See [`CONTRIBUTING.md`](./CONTRIBUTING.md) for the exact flow.

Manual/dev tools (they use the real OpenRouter API and cost credit; they read
`OPENROUTER_API_KEY`, and optionally `TTS_MODEL`, `TTS_VOICE`, `STT_MODEL` from
the environment):

- `node scripts/live-check.mjs [out.mp3] [recording.wav]` — validates the key,
  loads the public catalogs, checks that a wrong key is refused, synthesizes one
  sentence, and optionally transcribes a recording.
- `node scripts/language-check.mjs <out-dir> [locale ...]` — synthesizes one
  sentence per language with the chosen voice and transcribes it back, printing
  a transcript word match (a rough check that a voice speaks that language).
- `node scripts/import-old-data.mjs ...` — see above.

Source layout: `src/frontend/` (views and UI, bundled to `dist/main.js`),
`src/backend/` (operations, storage, scheduling, prompts; `src/backend/speech/`
holds the OpenRouter client, catalogs, TTS, STT and the word comparison),
`tests/` (node:test; fixtures in `tests/fixtures/`).

## Limitations

- No pronunciation, phoneme, fluency or prosody measurement — by design (see
  above). Transcript comparison cannot replace it.
- TTS/STT quality, language coverage, available voices and supported formats
  depend on the OpenRouter model you pick. Prompt-driven TTS models may need a
  voice identifier from the provider's docs and may not publish a voice list.
- Headerless-PCM-only TTS models cannot be stored or played back by the plugin
  and are rejected with a clear message.
- The catalog is cached for 24 hours; use Refresh to see new models.
- The model pricing units differ per provider and are not turned into cost
  estimates by the plugin. Check OpenRouter for current prices.
- The optional lesson hand-off still uses two host mechanisms that LearnHarness
  does not document as stable.
- Windows paths in the examples above assume a POSIX shell; the scripts are
  plain Node and work cross-platform.

## Credits and licence

See [`CREDITS.md`](./CREDITS.md) for the project's origins and third-party
notices. This plugin is distributed under **AGPL-3.0-only** (see
[`LICENSE`](./LICENSE)); the FSRS-6 scheduler is MIT-licensed and distributed
with [`FSRS-LICENSE.txt`](./FSRS-LICENSE.txt).
