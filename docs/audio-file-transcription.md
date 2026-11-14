<!-- docs/audio-file-transcription.md -->

# Audio-file transcription

Choose **More → Transcribe audio file**, immediately above Generate audio file, then select a recording with the browser's file picker. The entry remains visible on desktop and mobile and is disabled when the selected STT provider does not support file input or capture/transcription is active.

The status panel shows the filename, selected model, current stage and **Cancel**. A successful transcript is appended to the existing draft with its normal corrections, undo and persistence behavior. The audio file is not stored in the workspace or History. Imported text does not execute spoken commands such as paragraph breaks or Send.

## Progress and cancellation

Whistle reports reading/decoding, model loading, initialization and completed/total transcription chunks. Asset-loading percentages come from verified resource bytes; transcription progress comes from actual completed chunks.

Local and Remote report preparation, waiting for the configured service, response receipt and draft insertion. Their progress indicator remains indeterminate because the browser does not have a reliable inference-completion percentage.

**Cancel** aborts the request or worker and shows **Cancelling transcription** until cleanup finishes. Cancelled, failed and empty results do not append a partial transcript. File transcription is one operation at a time. Resumable pause is not supported.

## Provider support

| Provider | Processing | Limits |
| --- | --- | --- |
| Whistle | Local Web Audio decoding and the packaged Whistle worker. | 60 MiB encoded file; ten minutes decoded audio. |
| Sherpa | Local Web Audio decoding; mono 16 kHz float32 PCM over the existing loopback recognition stream. | 60 MiB encoded file; ten minutes decoded audio. Stop other Sherpa capture first. |
| Local, OpenAI-compatible | Original audio uploaded to the configured loopback service. | 30 MiB encoded file; service-specific format/duration limits. |
| Local, whisper.cpp WAV modes | Browser converts audio to mono 16 kHz PCM16 WAV, then uploads to loopback. | 30 MiB encoded input; ten minutes decoded audio. |
| Remote | Original audio uploaded to the explicitly selected HTTPS endpoint. | 30 MiB encoded file; service-specific format/duration limits. |
| Browser SpeechRecognition | Microphone input only. | File action is disabled. |

The UI labels the encoded-file limits as 60 MB and 30 MB; the byte checks use binary MiB. Browser decoding supports sample rates from 8–96 kHz and up to eight channels for Whistle and WAV conversion. Available codecs depend on the browser.

### Whistle

Whistle decodes the file locally, downmixes to mono and resamples to 16 kHz. It invokes a dedicated Whistle WASM worker without opening the microphone.

Audio is processed sequentially in bounded 24-second segments, within the engine's 30-second input limit. The joined transcript is added only after every segment succeeds. Segment boundaries can cut a spoken word; silence-aware splitting and overlap refinement are not implemented.

### Local services

Choose the **Local API** matching the running server in **Settings → STT**:

| Setting | Route | Audio sent |
| --- | --- | --- |
| OpenAI-compatible · original audio | `/v1/audio/transcriptions` | Original file format. |
| whisper.cpp · /inference (WAV) | `/inference` | Mono 16 kHz PCM16 WAV. |
| whisper.cpp · /v1/audio/transcriptions (WAV) | `/v1/audio/transcriptions` | Mono 16 kHz PCM16 WAV. |

The WAV modes support native whisper.cpp servers that cannot decode the browser's original media format. Conversion takes place in the browser and does not require FFmpeg. The app does not change the server's configured inference path.

A Local URL and model ID are required. Local remains loopback-only. For either whisper.cpp mode, response segment whitespace is joined into single spaces; words, punctuation, corrections and Undo remain intact. The uploaded file is not rewritten. Generic OpenAI-compatible and Remote response formatting is preserved apart from outer trimming.

See [provider compatibility](provider-compatibility.md) and the [Windows Whisper setup](guides/whisper-tiny-windows.md).

### Remote

Selecting a file while Remote is selected sends it to the configured HTTPS service, using the optional session API key. This uploads audio to that provider. File import does not request microphone access.

All providers use their existing configuration and capability checks. A missing model, denied endpoint permission or failed service remains an error for the selected provider; there is no automatic provider fallback.

## SDK and implementation

`createSimpleStt.transcribeFile` dispatches to the selected provider and owns cancellation and one-at-a-time execution. A provider exposes file support through `capabilities.file`. The `ui.audioFile` distribution flag controls the menu action.

`adapters/recognition/whistle/file-transcribe.js` handles bounded decoding, downmixing, resampling and serial worker invocation. Sherpa uses `adapters/recognition/sherpa-file.js` and the same endpoint
protocol as microphone dictation, waiting for final confirmation. Local and Remote requests use `adapters/recognition/audio-api.js`. The core's `appendFileTranscript` shares correction, segment, undo and storage handling while bypassing voice-command parsing.

See the [SDK guide](sdk.md) for integration. Browser codec support, model quality and processing speed depend on the actual file, browser, model and device.
