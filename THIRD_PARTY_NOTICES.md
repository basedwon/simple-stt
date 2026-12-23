<!-- THIRD_PARTY_NOTICES.md -->

# Third-party notices

The Simple STT SDK and CLI use the [MIT license](LICENSE). The [Simple STT Application License](LICENSE-APPLICATION) covers the application-specific code and official application builds. Neither license overrides the terms of third-party components.

Components vary by distribution and installed options. Keep the applicable notices and license texts with redistributed copies. The [license manifest](licenses/manifest.json) records package versions, source references and file identities. The final section identifies components installed separately for the local service.

## Cactus Whistle speech model and Needle runtime

- **Cactus Whistle**, by Cactus Compute: `whistle.cact`, revision `741118687e1f008f06d1351a402a731274789790`. [Pinned model repository](https://huggingface.co/Cactus-Compute/whistle/tree/741118687e1f008f06d1351a402a731274789790) · [original license](https://huggingface.co/Cactus-Compute/whistle/blob/741118687e1f008f06d1351a402a731274789790/LICENSE).
- **Cactus Needle runtime**, by Cactus Compute: `wasm/needle.js` and `wasm/needle.wasm` from `Cactus-Compute/needle3`, revision `d6c7d6a2e9655505e0f8e23339356dd1705900eb`. [Pinned runtime repository](https://huggingface.co/Cactus-Compute/needle3/tree/d6c7d6a2e9655505e0f8e23339356dd1705900eb) · [original license](https://huggingface.co/Cactus-Compute/needle3/blob/d6c7d6a2e9655505e0f8e23339356dd1705900eb/LICENSE).

Both pinned repositories provide [Apache License 2.0](licenses/Apache-2.0.txt). Their full license texts are byte-identical; one unchanged copy is included. No separate `NOTICE` file was present in either pinned repository inventory.

Simple STT packages the pinned model and WebAssembly bytes without alteration. The upstream `needle.js` glue is stored as `needle.cjs`. For the extension, Simple STT compiles that glue into its worker with an added module wrapper so it can run under the extension script policy. The portable HTML embeds the original resources as encoded data. No Needle language-model weights are included.

## Emlet

Where included, **Emlet 0.1.4** by **basedwon** provides local semantic embeddings for History search. [Official repository](https://github.com/basedwon/emlet). The Chrome Web Store build uses lexical search and excludes the Emlet runtime.

The [Emlet License v1.0](licenses/Emlet-LICENSE.txt) incorporates [Apache License 2.0](licenses/Apache-2.0.txt) with additional terms. Preserve the Emlet name and basedwon attribution. Rebranding or repackaging Emlet under another name requires prior written permission. The license permits internal commercial use and requires explicit authorization for resale, charging for access or inclusion in paid products or services. It also restricts inspection, reverse engineering and modification of the internals. See the full terms and contact details in the license.

## Material Design Icons

**Material Design Icons / Pictogrammers**, `@mdi/font` 7.4.47, by Austin Andrews and contributors. [Official repository](https://github.com/Templarian/MaterialDesign-Webfont). The portable HTML includes the WOFF2 font; the extension also includes the package's other emitted font formats.

The original [Pictogrammers Free License](licenses/Pictogrammers-LICENSE.txt) identifies Apache 2.0 for fonts and applicable icons, and MIT for non-font/non-icon code. The complete [Apache License 2.0](licenses/Apache-2.0.txt) is included.

## JavaScript runtime and package notices

The app includes Vue, Pinia and Vuetify, the events compatibility module, and Levelplane with its browser storage dependencies. Vue runtime packages share an unchanged license text; Vuetify and its v0 package also share an unchanged text. Vite contributes the generated module-preload helper. Its original combined license file is preserved intact and also describes tooling components that are not themselves browser runtime dependencies.

| Component | Selected version | Package license declaration | Complete license |
| --- | --- | --- | --- |
| `emlet` | 0.1.4 | SEE LICENSE IN LICENSE | [Emlet-LICENSE.txt](licenses/Emlet-LICENSE.txt) |
| `@mdi/font` | 7.4.47 | Apache-2.0 | [Pictogrammers-LICENSE.txt](licenses/Pictogrammers-LICENSE.txt) |
| `vue` | 3.5.43 | MIT | [Vue-LICENSE.txt](licenses/Vue-LICENSE.txt) |
| `@vue/shared` | 3.5.43 | MIT | [Vue-LICENSE.txt](licenses/Vue-LICENSE.txt) |
| `@vue/reactivity` | 3.5.43 | MIT | [Vue-LICENSE.txt](licenses/Vue-LICENSE.txt) |
| `@vue/runtime-core` | 3.5.43 | MIT | [Vue-LICENSE.txt](licenses/Vue-LICENSE.txt) |
| `@vue/runtime-dom` | 3.5.43 | MIT | [Vue-LICENSE.txt](licenses/Vue-LICENSE.txt) |
| `pinia` | 3.0.4 | MIT | [Pinia-LICENSE.txt](licenses/Pinia-LICENSE.txt) |
| `vuetify` | 4.2.1 | MIT | [Vuetify-LICENSE.txt](licenses/Vuetify-LICENSE.txt) |
| `@vuetify/v0` | 1.4.0 | MIT | [Vuetify-LICENSE.txt](licenses/Vuetify-LICENSE.txt) |
| `events` | 3.3.0 | MIT | [events-LICENSE.txt](licenses/events-LICENSE.txt) |
| `@noble/ciphers` | 1.3.0 | MIT | [Noble-Ciphers-LICENSE.txt](licenses/Noble-Ciphers-LICENSE.txt) |
| `levelplane` | 0.1.1 | MIT | [Levelplane-LICENSE.txt](licenses/Levelplane-LICENSE.txt) |
| `level` | 8.0.1 | MIT | [level-LICENSE.txt](licenses/level-LICENSE.txt) |
| `abstract-level` | 1.0.4 | MIT | [abstract-level-LICENSE.txt](licenses/abstract-level-LICENSE.txt) |
| `browser-level` | 1.0.1 | MIT | [browser-level-LICENSE.txt](licenses/browser-level-LICENSE.txt) |
| `buffer` | 6.0.3 | MIT | [buffer-LICENSE.txt](licenses/buffer-LICENSE.txt) |
| `base64-js` | 1.5.1 | MIT | [base64-js-LICENSE.txt](licenses/base64-js-LICENSE.txt) |
| `ieee754` | 1.2.1 | BSD-3-Clause | [ieee754-LICENSE.txt](licenses/ieee754-LICENSE.txt) |
| `catering` | 2.1.1 | MIT | [catering-LICENSE.txt](licenses/catering-LICENSE.txt) |
| `is-buffer` | 2.0.5 | MIT | [is-buffer-LICENSE.txt](licenses/is-buffer-LICENSE.txt) |
| `level-supports` | 4.0.1 | MIT | [level-supports-LICENSE.txt](licenses/level-supports-LICENSE.txt) |
| `level-transcoder` | 1.0.1 | MIT | [level-transcoder-LICENSE.txt](licenses/level-transcoder-LICENSE.txt) |
| `module-error` | 1.0.2 | MIT | [module-error-LICENSE.txt](licenses/module-error-LICENSE.txt) |
| `queue-microtask` | 1.2.3 | MIT | [queue-microtask-LICENSE.txt](licenses/queue-microtask-LICENSE.txt) |
| `run-parallel-limit` | 1.1.0 | MIT | [run-parallel-limit-LICENSE.txt](licenses/run-parallel-limit-LICENSE.txt) |
| `notepack.io` | 3.0.1 | MIT | [notepack.io-LICENSE.txt](licenses/notepack.io-LICENSE.txt) |
| `vite` | 5.4.21 | MIT | [Vite-LICENSE.md](licenses/Vite-LICENSE.md) |

Package versions and license bytes in this notice were read from the dependencies used by the local browser distributions. The npm SDK/CLI package also declares its runtime dependencies; installed dependency packages carry their own license files. This notice does not replace or amend any component's license.

## Optional neural voice activity detection

Simple STT uses only `silero_vad_v5.onnx` from `@ricky0123/vad-web` 0.0.31.
The Silero V5 browser model and ONNX Runtime Web 1.22.0 are installed
from fixed npm package versions and verified against SHA-512 package and
SHA-256 individual asset hashes. They are staged only when installed.
See the [Silero VAD MIT license](licenses/Silero-VAD-LICENSE.txt),
[ONNX Runtime MIT license](licenses/ONNX-Runtime-LICENSE.txt), and
[ONNX Runtime third-party notices](licenses/ONNX-Runtime-ThirdPartyNotices.txt).
Source: https://github.com/snakers4/silero-vad and
https://github.com/microsoft/onnxruntime/tree/v1.22.0.

## Optional Kokoro browser speech synthesis

**Kokoro-82M-v1.0-ONNX** (ONNX Community / hexgrad), revision
`1939ad2a8e416c0acfeecc08a694d14ef25f2231`, provides unchanged quantized
weights, tokenizer and four English voice embeddings (`af_heart`, `af_bella`,
`am_adam` and `bf_emma`). The pinned
[model card](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/tree/1939ad2a8e416c0acfeecc08a694d14ef25f2231)
declares Apache 2.0; see [license](licenses/Apache-2.0.txt).

**Misaki JS 0.2.0** (Crealika, based on hexgrad's Misaki), revision
`77b3faf88db8938089e4860adf46f9dad413541c`, supplies pronunciation
without eSpeak. Its unchanged English JavaScript and data files are
packaged from the pinned npm tarball and verified against the corresponding
[Git source](https://github.com/CrealikaCom/misaki-js/tree/77b3faf88db8938089e4860adf46f9dad413541c).
The package is Apache 2.0, with MIT-licensed spaCy tokenizer material and
Apache-licensed lexicons and BART models. See the original
[license](licenses/Misaki-JS-LICENSE.txt),
[NOTICE](licenses/Misaki-JS-NOTICE.txt),
[third-party notices](licenses/Misaki-JS-ThirdPartyNotices.md), and
[spaCy MIT license](licenses/Misaki-JS-spaCy-LICENSE.txt).
The upstream notices also describe optional Spanish files that Simple STT
does not distribute. We use the English modules and assets only. The browser reader
does not ship the previous phonemizer.js/eSpeak NG engine.
ONNX Runtime Web is shared with Silero and retains the notices above.

## Piper LJSpeech medium (optional browser speech model)

[Bryce Beattie](https://brycebeattie.com/files/tts/) designates his **LJSpeech (medium)** voice as public domain. The [upstream model card](https://huggingface.co/rhasspy/piper-voices/blob/bae641dcb5a608cff81ccaf7ff018baaca1a33e1/en/en_US/ljspeech/medium/MODEL_CARD) credits the public-domain [LJ Speech Dataset](https://keithito.com/LJ-Speech-Dataset/). A [copy of the model card](licenses/Piper-LJSpeech-MODEL_CARD.txt) is included. These statements concern the voice and dataset separately from the MIT metadata of the [Piper voices repository](https://huggingface.co/rhasspy/piper-voices).

The browser distribution takes only `en_US-ljspeech-medium.onnx` and `tokens.txt` from the [Sherpa-ONNX model archive](https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-en_US-ljspeech-medium.tar.bz2) (SHA-256 `3dfb4b759d8be032a4903a9538d128b0fda2a06ab1de6cbc2d93a97e2dd83dba`). [Sherpa-ONNX](https://github.com/k2-fsa/sherpa-onnx) provides the export tooling under [Apache License 2.0](licenses/Apache-2.0.txt). Browser synthesis uses Misaki JS and ONNX Runtime Web as described above. The browser reader excludes the Piper phonemizer, eSpeak runtime and data, and the Lessac voice.

Model licenses do not grant rights to third-party text, imply endorsement by a speaker or settle all rights in generated audio.

## Separately installed local service components

The local service installers obtain additional files directly from their distributors. Review the terms for each selected component before redistributing an installed service or its dependencies.

- Speech recognition uses [Sherpa-ONNX](https://github.com/k2-fsa/sherpa-onnx). Options include [X-ASR](https://github.com/Gilgamesh-J/X-ASR) via the [Sherpa export](https://k2-fsa.github.io/sherpa/onnx/x-asr/index.html) and the [compact English Zipformer](https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-en-20M-2023-02-17).
- Kokoro uses the model and English pronunciation resources described above with a separate [ONNX Runtime for Node.js](https://github.com/microsoft/onnxruntime) installation.
- Piper uses LJSpeech medium and a separate [piper-phonemize 1.5.9](https://github.com/csukuangfj/piper-phonemize/releases/tag/v1.5.9) installation with [eSpeak NG](https://github.com/espeak-ng/espeak-ng). The installed Linux x86-64 wheel includes [GNU GPL v3](licenses/Piper-Phonemize-GPL-3.0.txt). The local Python helper imports this phonemizer directly. Check the actual wheel, its bundled components and the [GPL version 3](https://www.gnu.org/licenses/gpl-3.0.html) source and licensing requirements before distributing a combined work.
