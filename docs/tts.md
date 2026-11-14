<!-- docs/tts.md -->

# Text-to-speech settings

Open **Settings → TTS** to choose **Browser** or device voices, **Kokoro (browser)**, a running managed **Kokoro (server)** or **Piper (server)**, or a configured **Local / API** speech-output endpoint. This choice is independent of the speech-recognition provider.

Read Aloud uses the selected text or remaining draft. Its [reader controls](read-aloud.md) provide Pause/Resume, fixed five-word skips and Stop. Providers do not silently fall back to each other.

## Browser

Browser TTS uses voices exposed by the browser/operating system. Some voices require a network connection.

On a fresh setup using US English with no explicit saved voice, Simple STT prefers an available **Google US English** voice. Otherwise it uses the native default. An explicit selection takes precedence and persists.

**Browser default** passes no explicit voice to SpeechSynthesis. It is a saved choice, distinct from an unconfigured first run, and does not remap to Google automatically. Changing the TTS language clears the previous language's voice selection.

Read Aloud captures the chosen voice and settings when a reading session begins. A native error retains that captured text, voice and position in a paused session. Only an explicit Resume retries it; there is no automatic voice substitution or startup retry. To use a newly selected voice, start a new Read.

## Managed Kokoro server

The globally installed CLI model menu offers Kokoro Q8 server TTS. Install Python 3.12 and use Models to download it on demand.
Install and start using Enter; choose Auto, GPU or CPU using g.
Automatic startup is persisted with a. The native runtime uses the same
model weights and voices as browser Kokoro, with DirectML on Windows
(including WSL via Windows Node), or native CPU. Auto prefers native CPU for fidelity, falling back to DirectML when CPU
initialization fails and DirectML is available. GPU mode remains selectable;
its output uses a 35 Hz high-pass to suppress measured subsonic artifacts.
The TUI reports the actual backend.
Select **Kokoro (server)** in the app, distinct from **Kokoro (browser)**.
The local API accepts model `kokoro-q8` and returns WAV on port 6007.
Piper and Kokoro server share this port, but Sherpa remains independent.
On the tested Radeon machine, two real endpoint requests generated 9.83
and 10.33 seconds of speech in 6.54 and 7.95 seconds respectively.
Real-time performance depends on hardware, voice, rate and system load.
A subsequent identical-input comparison found the DirectML output had
1.75% of its spectral energy below 30 Hz, compared with 0.013% on native
CPU and 0.014% on browser-equivalent WASM. The CPU generated 5.875 seconds
of speech in 4.69 seconds; the GPU generated 5.875 seconds in 3.98 seconds.
The CPU waveform spectrum was closer to WASM; this is why Auto now prefers CPU. The GPU high-pass reduced the below-30 Hz energy to 0.0021% with a 4.00-second synthesis time, but the upper-frequency spectrum still differs from WASM. Listening acceptance remains separate from these measurements.

## Local speech API

Local / API connects to an already-running compatible speech server. It does not install a synthesizer or download a model.

Configure:

| Setting | Meaning |
| --- | --- |
| Speech API URL | Base ending in `/v1`, or the complete `/audio/speech` endpoint. |
| Local TTS model ID / TTS model ID | Required model name recognized by that server. |
| API key (session only) | Optional bearer token for an explicitly configured HTTPS endpoint; cleared on endpoint/provider change and application close. |
| Model voice ID | Optional; leave blank for the server's configured default. |
| Audio format | WAV or MP3, matching the server and browser. |
| Speed | 0.5×–2.0×. |

For example, `http://127.0.0.1:8080/v1` resolves to `http://127.0.0.1:8080/v1/audio/speech`. A full endpoint ending in `/audio/speech` is used directly.

Plain HTTP is accepted only on `localhost`, `127.0.0.1` or `[::1]`. An explicitly entered HTTPS server is also allowed and receives the text being read; Settings displays that disclosure. URL credentials, query strings and fragments are rejected.

The browser must be able to reach the endpoint under its CORS, mixed-content and content-security rules. In the extension, select **Allow endpoint** to request the configured origin.

### Request and limits

Each synthesis request sends JSON containing `model`, `input`, `response_format` and `speed`. It includes `voice` only when a real voice ID has been supplied. When a user supplies an API key for an HTTPS endpoint, it is sent only as a Bearer Authorization header to that exact configured URL. HTTP keys and redirects are refused, ambient credentials are omitted, authenticated audio caching is disabled, and provider error bodies are not exposed. No app-supplied key, automatic paid call, or provider fallback is used. A public deployment should never embed a shared developer API key; a user-controlled gateway is preferable.

The complete Read may exceed 4,096 UTF-16 units; each synthesis request stays below that server-side limit. Audio responses are limited to 24 MiB each. Invalid configuration, service errors, non-audio responses, unauthorized access and playback failures are reported without switching to Browser TTS.

New unconfigured Local settings default to WAV and a blank voice. Previously configured endpoints without an explicit format retain MP3 compatibility; an explicit saved voice such as `alloy` remains unchanged. Select the format and voice that the actual server supports.

### Authenticated HTTPS test

The shared adapter supports OpenAI-compatible `/v1/audio/speech` APIs through the HTTPS endpoint, explicit model, voice and optional session key. A successful mock request does not establish live endpoint availability, CORS support, credentials, billing or audible playback. OpenAI's [current Audio Speech API reference](https://developers.openai.com/api/reference/resources/audio/subresources/speech/methods/create) marks its existing `tts-1`, `tts-1-hd` and `gpt-4o-mini-tts` families for shutdown January 6, 2027. The recommended Realtime successor has a different protocol; it is not supported by this REST adapter. Do not present that successor as a drop-in model ID or commit a temporary legacy service as the permanent default.

### Portion playback

Longer text is divided into word groups, favoring punctuation close to the target group size rather than treating every sentence as a hard boundary. Local/API and Piper use up to 480 codepoints, browser Piper uses the same 480 limit, and browser Kokoro uses up to 240. Continuous mode starts with two smaller probes and can resize only unrequested portions to fit the measured generation time and available playable lead.

The default **Continuous** mode measures warm synthesis speed and actual WAV duration (or estimated duration for compressed audio). It forecasts upcoming synthesis work and builds a bounded initial reserve, then generates ahead during playback. After 20 seconds, it starts playing whatever audio is ready; if the first portion takes longer, it starts as soon as that portion arrives. It no longer waits for an entire long passage to buffer. If the producer runs behind, playback resumes within a bounded recovery window as soon as playable audio is available. An engine slower than realtime can still introduce gaps. **Start immediately** skips the initial reserve. **Paragraph by paragraph** renders every provider-sized chunk of one paragraph before playing it, and prefetches the next paragraph during playback. If inference is slower than speech, waiting occurs between paragraphs rather than between small chunks. Blank lines delimit paragraphs; a long paragraph takes longer to prepare. **Generate everything first** waits for every portion. All modes retain generated audio for the active session. All reads, including explicit text selections, use the configured playback mode (Continuous by default). Choose Generate everything first to pre-render a selection. The read-aloud three-dot menu appears with the active reader controls, marks the actual playback mode, and restarts the captured passage when another mode is selected. On compact layouts, the active reading options appear in More.

The browser SDK exports `createApiReader` from `simple-stt/browser`. Its `read(text, options)` supports `mode: 'continuous' | 'progressive' | 'paragraph' | 'complete'`, `chunking: 'balanced' | 'paragraph' | 'largest'`, `startupSeconds` (initial playable reserve for continuous mode), `startupWaitMs` (wall-clock startup budget, default 20,000; starts with available audio at that deadline), `markdown: false` for literal text, and `codeBlocks: 'omit' | 'read'`. Chunk size remains bounded by the configured provider limits. A full pre-render may use substantial memory on long text.

Markdown formatting is removed from the spoken text without modifying the draft. Fenced code defaults to a fixed spoken notice, cached by model, voice, speed and format; select **Read code aloud** to speak code content without the fence markers. Navigation and duration estimates use the normalized spoken text, including each notice. Browser/device voices also normalize Markdown but do not expose reusable audio waveforms.

All successfully generated portions remain available in memory during that Read, including audio already played. Backward navigation into those portions uses the original audio without regenerating or consulting disk. Stop, completion, failure or a replacement Read releases the session buffer. Browser/device SpeechSynthesis voices manage their own audio and do not expose reusable waveforms.

**Generating speech** and **Starting playback** show elapsed time while waiting. Prefetching can reduce waiting but does not guarantee gapless output: a model that generates audio more slowly than it plays can still introduce gaps.

Pause/Resume controls the current player. Progress and five-word navigation map approximately from audio duration to text; skip availability requires a known duration. Stop, a replacement Read and disposal cancel client requests and retire obsolete audio URLs. Whether a disconnected request stops native inference depends on the server.

## Kokoro WASM performance

Kokoro uses the existing pinned ONNX Runtime Web WASM model. In a cross-origin-isolated browser context with shared memory, its worker selects up to four threads, leaving a CPU available for other work. The Chromium extension opts into isolation through its manifest; a web deployment without the required isolation headers runs on one thread. If threaded initialization fails, the client retires that worker and tries the same model once in a fresh single-thread worker. There is no cloud fallback. The worker logs its effective runtime thread count once on initialization.

A bounded WSL Node comparison on Aaron's machine (December 18, 2026) used identical 103-character warm samples, af_heart and the pinned quantized model: 6.725 seconds of audio took 21.86 seconds with one thread, 13.91 seconds with four threads, and 13.65 seconds with eight threads. The 52-character first samples took 13.56, 10.16 and 9.75 seconds respectively. The Node-only benchmark adapted the browser runtime's file-URL loader in a temporary copy; the distributed runtime bytes were unchanged. Four threads gave almost the same speed as eight, so the browser cap is four. These timings do not prove Chrome's actual throughput or gapless playback; model load, source length and speech duration vary.

## Recent audio cache

For supported HTTP(S) app origins, recently generated Local audio can be reused for an exact portion and synthesis configuration, including after a reload.

The default limits are:

- One hour from generation.
- 32 MiB of audio.
- 64 portions, with least-recently-used eviction.

A hit updates recency without extending the one-hour lifetime. Expired entries are removed on later cache access; no cleanup timer runs while the app is closed. Browser storage limits or eviction can remove entries sooner.

The SHA-256 key includes the portion's text, canonical endpoint, model, voice, format and speed. Keys and metadata do not store those values in plain text, but the cache contains generated speech audio.

Caching requires an HTTP(S) origin, Cache Storage, SHA-256 and Web Locks. Persistent caching is unavailable for direct `file://` pages and extension origins in the current implementation. If caching is unsupported, blocked or fails, normal synthesis continues.

Cache writes do not delay playback. Decode-corrupt entries are evicted; an autoplay permission failure retains otherwise valid audio. The cache needs no extra server installation and does not change first-generation model speed or native RAM use.

## Windows native setup

The [audio.cpp with Piper guide](guides/audio-cpp-tts-windows.md) provides a pinned Windows CPU recipe, including the model, eSpeak NG dependency, loopback/CORS configuration and WAV request checks.

WAV is the format used by that recipe. MP3 depends on an audio.cpp build with the optional encoder. A blank voice selects the Piper model's own voice; it does not use an invented OpenAI voice name.

## Troubleshooting and contributor checks

Check the selected model/voice catalog, exact URL, audio format and server logs when a request fails. For a valid response with no sound, check tab mute, output volume and browser playback permission. A healthy HTTP endpoint alone does not establish synthesis or audible output.

Focused source checks are `test/unit/platform.api-reader.test.mjs`, `test/unit/platform.browser-reader.test.mjs`, `test/unit/ui.reader-controls.test.mjs` and `test/unit/ui.preferences.test.mjs`. Actual service latency, acoustic output and resource use depend on the installed model/server and device.

## Piper WASM

Browser and server Piper now use the LJSpeech medium voice, trained on
public-domain recordings. The browser distribution includes the pinned
ONNX weights and token table, not eSpeak. It shares the Misaki English
pronunciation assets and ONNX WASM runtime with Kokoro. The model loads
on demand, and offline preparation caches it in the web distribution.
See the included third-party notices and original model card. The
previous Lessac voice is not included in public artifacts.

Run the fixed-phrase local WASM smoke test with
node scripts/smoke-piper-wasm.mjs after installing the local models.
Actual voice quality and long-passage performance vary by device.

## Local Kokoro native CPU benchmark

The same pinned quantized model and Heart voice can run with native ONNX
Runtime 1.22.0. The fixed-phoneme benchmark is
scripts/smoke-kokoro-native.py; pass the installed Kokoro revision folder
and use an isolated Python environment with numpy and onnxruntime.
It does not start the service or make any network request.

On the Ryzen 7 5700U WSL host (2026-12-18), the model produced 3.40
seconds of non-silent audio. Native two-thread runs took 5.10 and 5.14
seconds; four-thread runs took 5.08 and 4.89 seconds. Load took about
0.85 seconds. Synthesis alone was 1.44–1.51 times audio duration;
this is not realtime and excludes pronunciation and playback overhead.
The test was run at lower process priority during normal desktop use.
It is a small fixed-phrase comparison, not a browser or whole-document
benchmark. Native service integration remains optional future work.
