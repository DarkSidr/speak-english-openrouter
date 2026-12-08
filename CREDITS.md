# Credits and third-party notices

This project is a continuation of the **Speak English** plugin for LearnHarness
by [`wangdepin`](https://github.com/wangdepin/speak-english-plugin), which is
distributed under AGPL-3.0-only. The learning method, the passages/sentences
data model, the review scheduling and the approved prompt wording come from that
project. This edition replaces the speech layer (Azure Speech and ElevenLabs)
with a single OpenRouter key, changes the default language pair to Russian →
English (US), and replaces pronunciation scoring with transcript comparison. The
runtime code, settings, tests and documentation in this repository are the ones
changed here.

- The learning method follows Li Xiaolai's *1000 Hours*.
- FSRS-6 scheduler code is MIT-licensed; see [`FSRS-LICENSE.txt`](./FSRS-LICENSE.txt).
- This project is distributed under AGPL-3.0-only; see [`LICENSE`](./LICENSE).
