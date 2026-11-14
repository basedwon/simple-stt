# Speech models

Speech recognition and read aloud are independently configurable.
No provider is silently substituted when a selected provider fails.

## Recognition

- **Whistle** runs directly in the browser with downloaded or bundled
  model assets. It needs no local service.
- **Sherpa X-ASR** is the recommended managed streaming server model
  with punctuation. Install and start it in the Local service dashboard.
- **Browser** uses Web Speech recognition; availability, latency and
  network use depend on the browser.
- **Local / Remote API** uses an explicitly configured compatible
  transcription endpoint.
- **Deepgram / Soniox** stream to the named cloud service using your own
  session-only API key. Provider charges may apply.

## Voice activity detection

Basic RMS detection is the default. Silero VAD classifies microphone PCM
in a dedicated browser worker before supported providers use it.
It runs locally, not on the speech provider, and can help reject silence
and reduce cloud usage. Noise and trailing silence may still be billed.
The classifier is about 2.3 MB; the optional package including its
shared runtime is about 13 MB.

Chrome Web Speech does not expose the same PCM path. Supported
PCM providers can save a recovery WAV of recent unconfirmed audio
after a streaming failure.

## Neural read aloud

- **Kokoro (browser)** generates natural voices locally using quantized
  weights and the shared ONNX WASM runtime. Generation speed varies.
- **Kokoro (server)** uses native ONNX on the local service. Auto
  prefers CPU for voice fidelity; GPU explicitly uses DirectML on
  supported Windows systems (including WSL with Windows Node).
- **Piper (server)** is a lightweight local synthesizer. **Piper WASM**
  runs the LJSpeech voice locally using shared ONNX WASM assets.
- **Browser / device voices** use OS or browser voices. Device voices
  only restricts selection to installed local voices.
- **Local / API** sends text to a compatible endpoint you configure.

See Read aloud for controls, modes and performance guidance.

## Offline assets

Web builds fetch available neural assets on first use or explicit
offline preparation. Extension builds ship supported verified resources
on disk. The portable HTML embeds Whistle and Piper WASM, but not Kokoro.

The web shell, icons and favicon are cached on first visit. Whistle is the default for dictation. Automatic read aloud prefers
device voices, then browser voices, then Piper WASM if needed. In web
builds, Whistle and Piper download their required assets on first use. Once both have been used successfully, baseline offline operation is possible. Use Settings → General → Download offline assets to also prepare optional models (including Silero and Kokoro) before disconnecting. Reload online after updating
the app to obtain the latest offline shell.
Offline readiness does not make browser Web Speech or cloud APIs
offline-capable. Browsers can evict cached website resources.
