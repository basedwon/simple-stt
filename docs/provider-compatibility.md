<!-- docs/provider-compatibility.md -->

# Speech providers and endpoint compatibility

Choose the recognition provider in the Model selector. Provider switching retains the workspace draft and History while cancelling the previous capture. A failed or unavailable provider does not silently switch to another one.

| Provider | Input and behavior | Audio destination |
| --- | --- | --- |
| Whistle | Streaming microphone recognition and supported audio files, using the local model. | On-device. |
| Browser | Browser SpeechRecognition microphone input; file import is unavailable. | Browser speech service, which may use vendor servers. |
| Local | Records a batch and transcribes after Stop; also accepts audio files. | Explicit loopback transcription endpoint. |
| Remote | Records a batch and transcribes after Stop; also accepts audio files. | Explicit HTTPS transcription endpoint. |

Whistle needs its pinned model/engine resources. Browser support and network use depend on the browser's speech implementation. Simple STT does not install or start an external model server when Local or Remote is selected.

Browser requires both SpeechRecognition and microphone capture access. Start retains one capture stream across native recognizer retries; Stop, denied permission, provider switching and disposal release it. Recording status still reflects the native recognizer, and the selected provider never changes automatically.

## Configure a Local endpoint

In **Settings → STT**, enter a Local URL, model ID and the **Local API** matching the server:

| Local API | Request path | Uploaded audio |
| --- | --- | --- |
| OpenAI-compatible · original audio | `/v1/audio/transcriptions` | Browser-recorded media or the selected file, unchanged. |
| whisper.cpp · /inference (WAV) | `/inference` | Mono 16 kHz PCM16 WAV converted in the browser. |
| whisper.cpp · /v1/audio/transcriptions (WAV) | `/v1/audio/transcriptions` | Mono 16 kHz PCM16 WAV converted in the browser. |

Local accepts HTTP or HTTPS on `localhost`, `127.0.0.1` or `[::1]`. Other hosts are rejected. URLs cannot contain embedded credentials, query strings or fragments.

For a generic API, a base such as `http://127.0.0.1:8000` or `http://127.0.0.1:8000/v1` resolves to `/v1/audio/transcriptions`. A complete `/audio/transcriptions` path is also accepted. The explicit whisper.cpp setting selects its corresponding path; configure the server to serve that path too.

A browser recording's format depends on MediaRecorder, commonly WebM/Opus in Chrome. A server that accepts PCM WAV only needs one of the WAV modes. The converter requires browser audio decoding; it supports 8–96 kHz input, up to eight channels and ten minutes of decoded audio.

See the [Windows Whisper Tiny guide](guides/whisper-tiny-windows.md) for a concrete native server setup.

## Configure a Remote endpoint

Remote requires an explicitly entered HTTPS transcription URL and model ID. An optional API key is supplied only for the current session; it is not a persisted preference.

Remote uses the generic OpenAI-compatible request format and sends audio to that configured service. Choosing Remote is a data-upload decision. Provider selection and endpoint access must both be explicit.

In the extension, use **Allow endpoint** in STT settings to grant the configured origin. Denial ends that Start attempt. Granting access later does not start recording automatically.

## HTTP contract

Requests use multipart `POST` with:

- `file`: the recording or selected file.
- `model`: the configured model ID.
- `response_format=json`: additionally supplied for the whisper.cpp WAV modes.
- `Authorization: Bearer …`: supplied only for Remote when a session key is present.

Requests omit browser credentials and reject redirects. A successful response must be JSON with a string `text` field. The adapter trims outer whitespace. The whisper.cpp modes also join segment formatting whitespace into spaces; generic Local and Remote preserve internal formatting.

A text-generation API alone does not establish transcription compatibility. The server must accept the route, multipart fields and uploaded audio codec and return the expected response shape. Its model ID must name an installed compatible transcription model.

Local/Remote microphone capture returns a completed transcript after **Stop**, not word-by-word interim results. File uploads and captured recordings have a 30 MiB encoded limit; WAV conversion also enforces the decoded-duration limit. See [audio-file transcription](audio-file-transcription.md) for the full file-input contract.

## Browser and service requirements

A reachable service still needs compatible browser access: CORS, secure-context/mixed-content rules, content-security policy and extension origin permissions can affect the request. A running server or granted permission alone does not establish model/codec compatibility.

Selected endpoint errors are reported. The app does not discover another server, provision credentials, download a replacement model or send the audio to an unselected provider.

Vocabulary and corrections run in the common finalized-text layer across providers. Whistle additionally supports its own native keyword input; see [Personal vocabulary](vocabulary.md).

Text-to-speech configuration is independent. See [TTS settings](tts.md) for Browser voices and the configured speech-output API.
