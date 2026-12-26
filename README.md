<!-- README.md -->

<p align="center">
  <a href="https://simple-stt.com">
    <img src="assets/simple-stt-logo-v2.png" width="128" height="128" alt="Simple STT">
  </a>
</p>

<h1 align="center">Simple STT</h1>

<p align="center">
  Speech to text on your terms. A ready-to-use workspace, local recognition, and a reusable SDK.
</p>

<p align="center">
  <a href="https://simple-stt.com"><img src="https://img.shields.io/badge/web-simple--stt.com-16a34a" alt="Open Simple STT"></a>
  <a href="https://github.com/basedwon/simple-stt/actions/workflows/checks.yml"><img src="https://github.com/basedwon/simple-stt/actions/workflows/checks.yml/badge.svg" alt="Package checks"></a>
  <a href="https://github.com/basedwon/simple-stt/releases/latest"><img src="https://img.shields.io/badge/GitHub-Releases-16a34a" alt="GitHub Releases"></a>
  <a href="https://www.npmjs.com/package/simplestt"><img src="https://img.shields.io/badge/npm-SDK_%2B_CLI-cb3837?logo=npm" alt="npm SDK and CLI"></a>
  <a href="#local-service"><img src="https://img.shields.io/badge/node-%3E%3D20.19-339933?logo=nodedotjs" alt="Node 20.19 or newer"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/SDK%20license-MIT-blue" alt="SDK and CLI MIT license"></a>
</p>

<p align="center">
  <strong><a href="https://simple-stt.com">Open Simple STT</a></strong>
  · <a href="https://github.com/basedwon/simple-stt/releases/latest">Downloads</a>
  · <a href="#sdk">SDK</a>
  · <a href="docs/privacy.md">Privacy</a>
  · <a href="https://github.com/basedwon/simple-stt/issues">Issues</a>
</p>

Your voice. Your words. Your computer.

Talking is often easier than typing. Simple STT is a local-first
voice-typing workspace that gets out of your way: speak your thoughts,
edit them as they come in, teach it your vocabulary, find something
you said yesterday, and send your words wherever they need to go.

It can run entirely on your device. No account, subscription or
paid speech service is required for local features. Use **Whistle**
for offline browser dictation and **Piper** to read your words back.
For faster local streaming and more natural voices, add the optional
local service running **Sherpa X-ASR** and **Kokoro**. Cloud providers
are available if you choose to connect them.

## Get started

### 1. Just open the website

**[Open Simple STT](https://simple-stt.com)** — that's it.

1. Choose **Whistle** to keep speech on your device. **Browser** is selected
   where supported and may send audio to an online speech service.
2. Press the microphone, allow access and start talking.
3. Edit, copy or send your text wherever you need it.

No installation or account is needed. Use a compatible browser such as
Chrome; the first use may download model assets. To use the website offline,
prepare assets in **Settings → General → Offline assets**. You can also
install it as a web app where your browser supports that.

### 2. Install the browser extension

For everyday voice typing across websites, grab
**[simple-stt-extension.zip](https://github.com/basedwon/simple-stt/releases/latest/download/simple-stt-extension.zip)**.

1. Extract the ZIP.
2. In Chrome (116 or newer), open `chrome://extensions`.
3. Enable **Developer mode**, click **Load unpacked**, and select the
   extracted folder containing `manifest.json`.
4. Pin **Simple STT** and open its workspace.

Browser dictation is selected when supported; choose Whistle for private,
on-device speech. Read aloud automatically chooses
a device voice, a browser voice, or Piper WASM when neither is available.
Keep the workspace open while recording. **Live insertion** sends new
speech into a supported focused browser field. Select text on a website
and choose **Read aloud with Simple STT** to hear it without replacing
your draft. This is the direct-download extension; no Store installation
is needed. See the [extension guide](docs/extension.md).

### 3. Take it offline

Download **[simple-stt-offline.html](https://github.com/basedwon/simple-stt/releases/latest/download/simple-stt-offline.html)**,
save it anywhere, and open it in a compatible browser.

One file. Put it on a USB drive, keep a copy on your laptop, or take it
somewhere the Internet can't follow you. The application, Whistle recognition and Piper WASM read-aloud
models are embedded. No server or separate model download is needed.
Other providers and voices may require additional assets or network access. Mobile browser and local-file support
vary by device. See [Portable HTML](docs/portable.md).

### 4. Add the local service (optional)

Want faster streaming recognition, additional neural voices, a
server-hosted workspace or desktop clipboard integration?
Install [Node.js](https://nodejs.org/) 20.19 or newer, then open a terminal:

```sh
npm install -g simplestt
simple-stt start
```

That's the CLI. It opens a terminal dashboard. Press **M** to manage
models and **H** for help. For local Sherpa X-ASR, Piper and Kokoro
models, install Python 3.12 with virtual environment support first.
Choose a model and press **Enter** to install it. When it's ready,
press **Enter** again to start it.
Press **A** in Models to enable its automatic startup.

In Simple STT, open **Settings → Local service** and follow the connection
instructions. Select your running recognition or read-aloud model in the
workspace. The service manages model downloads and starts them locally;
no paid API is needed.

The npm package installs the CLI and the reusable [SDK](#sdk), not
the browser extension or the prebuilt web app. See the
[local-service guide](docs/service.md) for details.

## Features

### Dictate and edit

- Streaming interim and final dictation in an editable draft, with
  microphone visualization, natural wrapping, undo/redo and paragraph controls.
- Personal vocabulary with adjustable strength, explicit aliases and suggested
  corrections that you can review and approve.
- Local, searchable sent History: keyword and fuzzy search, plus semantic search where
  supported, with copy and restore-to-draft actions.
- Live insertion into supported website fields, clipboard operations,
  configurable shortcuts and optional native delivery to desktop apps.
- Audio-file transcription with compatible providers; recovery audio for
  supported interrupted PCM streams.

### Choose your speech engine

| Recognition | Where it runs |
| --- | --- |
| Whistle | Browser, offline after assets are available |
| Sherpa X-ASR | Local streaming host, with punctuation |
| Browser Web Speech | Browser speech service; may require Internet |
| Local / Remote API | Compatible endpoint you configure |
| Deepgram / Soniox | Cloud streaming with your own session API key |

Optional **Silero neural voice activity detection** runs in the browser
for compatible PCM providers. It helps reject silence and reduce
unneeded cloud streaming; provider billing and background noise still matter.

### Read aloud

- Browser and device voices, browser Kokoro, native server Kokoro and
  Piper, or your own compatible speech API.
- Read the selection or from the caret, including right-clicked text
  on arbitrary supported websites in the extension.
- Pause/resume, five-word buttons, five-second keyboard seeks, clickable playback progress, approximate
  word highlighting and popup playback controls.
- Continuous generation with adaptive buffering, immediate start,
  paragraph-by-paragraph and full pre-generation modes.
- Reuse generated audio in the current session; strip Markdown formatting
  and optionally read fenced code aloud.
- Generate a WAV audio file from selected text or the full draft using
  Piper WASM, Kokoro, local server models or a compatible WAV speech API.
  Long passages are generated in portions and saved as a single file.

### Local-first by design

- Encrypted local browser workspace storage and optional encrypted server-hosted Levelplane workspace,
  Export/Import and explicit destination/provider choices.
- Hosted/PWA offline preparation, standalone HTML with embedded Whistle and Piper,
  and extension assets available locally once installed.
- Optional local service with persistent settings, terminal dashboard,
  supervised speech models, and native clipboard
  integration where supported.
- In-app help covering installation, dictation, read aloud, models,
  local service and troubleshooting.

## SDK

The npm package provides the same speech runtime used by the app. Install it in your project:

```sh
npm install simplestt
```

Use corrections without opening a UI or acquiring a microphone:

```js
import { correctText } from 'simplestt/corrections'

const { text } = correctText('audio CPP', {
  rules: [{ source: 'audio CPP', replacement: 'audio.cpp' }],
})

console.log(text) // audio.cpp
```

| Import | Provides |
| --- | --- |
| `simplestt` | Headless runtime, providers, preferences, transcripts and transfers. |
| `simplestt/browser` | Browser speech providers, storage, clipboard and playback adapters. |
| `simplestt/editor` | Editor binding, selection and caret behavior. |
| `simplestt/corrections` | Text and batch correction APIs. |
| `simplestt/storage` | Records, repositories and workspace portability. |
| `simplestt/vue` | Optional Vue bindings. |
| `simplestt/host` | CommonJS local-service host API. |

Importing the SDK does not start recording, fetch a model or connect to a service. SDK entries use ESM; the host entry supports `require()`.

The package contains the ready-to-use JavaScript runtime and CLI. Complete application bundles and Whistle model files are separate downloads. Custom browser integrations provide their own speech resources as described in the [SDK guide](docs/sdk.md).

## Local service

Install the CLI globally:

```sh
npm install --global simplestt
simple-stt start
```

`simple-stt start` starts an independent local service and opens its terminal dashboard. Node.js 20.19 or newer is required.

```sh
simple-stt status
simple-stt attach
simple-stt stop
```

The default endpoint is `http://127.0.0.1:9986`. Connect explicitly in **Settings → Local service**, using the service's origin grant. A token is needed only for a protected service. Native paste is separately enabled and depends on the platform adapter.

The daemon-served web app connects to its own service and uses server
storage; the extension and static hosted app normally maintain separate
browser workspaces. Press **W** in the dashboard to start or stop a prepared local web app,
**A** to toggle web auto-start, or **H** for help.
The npm distribution does not bundle the large web assets; use
`simple-stt start --web /absolute/path/to/built-web` to specify a local build.

The installed CLI manages local speech models directly. Install Python 3.12
with the ability to create virtual environments, then press **m** to open
Models. Select Sherpa X-ASR, Piper or Kokoro and press **Enter** to install
it if needed. Press **Enter** again to start it, or to stop a running
model. Press **a** to toggle automatic startup.
Kokoro server uses native CPU by default for voice quality, with optional
DirectML on supported Windows systems. Models and Python runtimes remain
under the service data directory; they are not downloaded by npm itself.
Installation requires Internet access. Model availability varies by OS/CPU.

See the [local-service guide](docs/service.md) for setup and lifecycle.

## Privacy and offline use

**Local recognition and neural voices do not need to send speech or
text to a cloud provider.** Whistle, Silero and browser Kokoro run on
the device. Sherpa, Piper and server Kokoro run on the connected local
host. Browser/OS voices and Web Speech may use network services.
Deepgram, Soniox and configured remote endpoints receive the audio
or text needed for the chosen operation; their own terms apply.

The website obtains neural assets on demand or via **Settings → General →
Offline assets**. The extension ships its supported model assets. The
portable HTML embeds Whistle and Piper WASM; optional Kokoro assets
are not included in that file. Browser cache eviction can remove stored assets, and
offline preparation does not make cloud providers work without Internet.

Simple STT keeps explicit model choices; Automatic read aloud selects
a usable default voice. The website, extension and
portable file have separate browser workspaces. The daemon-served web
app uses server storage independently of its port. Use Export/Import
to move drafts, History and settings intentionally.

Workspace records and local draft recovery are encrypted at rest. Exports and downloaded WAV files are not encrypted; protect them and back up important data before removing an old profile or service key. Older databases retained during migration require separate retirement. See [Privacy and data use](docs/privacy.md) for provider-specific network requests and deletion controls.

## Documentation

- [Installation](docs/help/installation.md) and [Local service and model setup](docs/help/server.md)
- [Dictation](docs/help/dictation.md), [Speech models](docs/help/models.md), [Read aloud](docs/help/reader.md) and [Troubleshooting](docs/help/privacy.md)
- [SDK](docs/sdk.md) and [local service](docs/service.md)
- [Extension](docs/extension.md) and [portable HTML](docs/portable.md)
- [Vocabulary](docs/vocabulary.md) and [corrections](docs/corrections.md)
- [History and search](docs/history-search.md)
- [Audio-file transcription](docs/audio-file-transcription.md)
- [Read Aloud](docs/read-aloud.md) and [TTS settings](docs/tts.md)

For bugs and suggestions, [open an issue](https://github.com/basedwon/simple-stt/issues). Include the surface, browser/OS, selected provider and reproduction steps. Remove credentials and private transcript content from shared logs.

## Roadmap

The initial 2.0 release focuses on the hosted website, direct browser
extension, portable HTML and npm CLI/SDK. Native desktop apps are in
development, not included in this release.

- **Next:** Debian/Ubuntu-compatible Linux and Windows native apps.
- **Possibly later:** macOS, Android and iOS; Store distribution.

These are directions, not commitments or release dates. The website
and extension are the best way to use Simple STT today.

## License

The [MIT license](LICENSE) covers the SDK and CLI code, including the local service. The logo and promotional artwork carry separate [application terms](LICENSE-APPLICATION). Official application builds and application-specific UI are covered by the [Simple STT Application License](LICENSE-APPLICATION), which permits personal and commercial use and redistribution of unmodified official builds. The application source is not distributed. Speech engines, models and dependencies retain their own licenses. See the [companion notices download](https://github.com/basedwon/simple-stt/releases/latest/download/simple-stt-notices.zip). Keep the notices with redistributed application downloads.

The direct-download extension and web/local variants include semantic History where supported. The SDK and local service are separate from built application releases.
