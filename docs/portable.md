<!-- docs/portable.md -->

# Portable HTML

The standalone offline HTML packages Simple STT and its local Whistle and Piper speech resources into one file. You can keep that file in a folder or on removable storage and open it in a compatible browser.

It uses the shared editor, SDK, speech sessions, visualizer, vocabulary, corrections, History, shortcuts, clipboard actions, settings and Read Aloud. It does not require the Simple STT daemon.

## Use the offline file

Download [simple-stt-offline.html](https://github.com/basedwon/simple-stt/releases/download/v2.0.0/simple-stt-offline.html), then:

1. Open `simple-stt-offline.html` as a top-level browser page.
2. Choose **Whistle**.
3. Select the microphone button and grant microphone permission.
4. Dictate and edit in the workspace. Select Stop when finished.

Direct-file dictation is available in browsers that allow the required capture and storage APIs on `file://` pages. Browser policies differ. If a browser restricts a file page, serve the same HTML over localhost/loopback HTTP or HTTPS; a static file server is sufficient.

The file contains Whistle's model, engine and WASM resources and Piper WASM's English read-aloud model, pronunciation data and runtime. Neither requires a model download. Automatic read aloud prefers an available device voice, then a browser voice, then embedded Piper. Select Piper WASM explicitly for offline speech. Browser speech, configured API providers, contact delivery and browser/OS voices retain their own network requirements. Whistle does not upload microphone audio.

## One portable download

The offline HTML includes the application, icons, font, workers, Whistle recognition and Piper WASM read-aloud resources (about 169 MB). It has no separate PWA installation or service worker.

## Workspace data

The portable workspace uses the `simple-stt-portable-v1` browser database. Its data is separate from the website and extension workspaces. Browser origin changes can select a different storage area.

Copying the HTML carries the application and model, not the browser's saved draft, History, vocabulary or settings. Use **Export/Import** to carry that workspace data as well.

Browser storage may be restricted, cleared or evicted. If persistent storage is unavailable, the shared runtime can operate with volatile storage; export important work before closing or moving the page.

## Browser and hosting requirements

The local speech path requires microphone permission, Blob workers, dynamic module imports, AudioWorklet, Web Crypto and WebAssembly SIMD. Localhost/loopback HTTP and HTTPS provide serving contexts supported by the application. Ordinary LAN HTTP does not provide the same secure-context guarantees.

Embedded pages also depend on the parent page's microphone Permissions Policy. Clipboard operations remain subject to browser permission and user activation. File-origin capture and IndexedDB availability must be evaluated in the browser being used.

The capture setup prepares the AudioContext and PCM worklet before requesting the microphone. Unsupported worklet/module loading fails explicitly rather than repeatedly prompting for access. A permission denial ends the attempt. Stop or closing the workspace cancels pending capture preparation; tracks returned by a late permission grant are stopped.

### Content-security policy

The HTML uses classic local Blob workers, Blob-imported verified engine glue and a self-contained `data:` AudioWorklet module. Its offline worker/worklet/glue resources are embedded.

A restrictive hosting CSP must allow the generated inline script/style, required `blob:` module/worker execution, `data:` worklet/font/image resources and WebAssembly compilation. Browsers that enforce it require `wasm-unsafe-eval` for WASM. Script hashes may replace an inline-script allowance, but must match the exact artifact.

This portable document is not an MV3 extension package. The [extension package](extension.md#packaged-speech-resources) has separate resource and CSP handling. A hosting policy that blocks required capabilities is reported as an error.

## Resource integrity

The [Whistle model manifest](../adapters/recognition/whistle/model-manifest.json) owns the pinned resources:

| Asset | Repository revision | Bytes | SHA-256 |
| --- | --- | ---: | --- |
| `whistle.cact` | `whistle / 741118687e1f008f06d1351a402a731274789790` | 16,919,407 | `b6e02f048568ac5d01a2042556c658061e699acbc0aa2a1439f52f3d461dffeb` |
| `needle.cjs` (upstream `wasm/needle.js`) | `needle3 / d6c7d6a2e9655505e0f8e23339356dd1705900eb` | 62,082 | `a675c66f506a1b6f922d852c0cc0b82a843ce9d0fab6a80a408106f516df126f` |
| `needle.wasm` | `needle3 / d6c7d6a2e9655505e0f8e23339356dd1705900eb` | 930,545 | `7b73d09c17923bf81d6bdb82e19b3c343b8994f83d512ddec52eec9f6b029802` |

The build size/hash-checks the exact buffers before embedding them. The shared loader verifies them again before engine initialization, including cached responses. The portable cache has its own namespace.

Unknown offline resource requests fail instead of falling back to the network. After initialization, the engine's resource routing permits only its pinned WASM bytes. Model-loading byte counters can refer to embedded bytes served inside the file; they do not necessarily mean a network download.

The build also checks its favicon, logo, font and all three workers. Its receipt records byte identity and provenance; upstream speech-engine/model licenses still apply.
