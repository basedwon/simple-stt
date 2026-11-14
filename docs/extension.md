<!-- docs/extension.md -->

# Chromium extension

The extension runs the shared Simple STT workspace in its own tab. Its popup controls recording, opens Settings and enables live insertion into supported browser fields. Local Whistle recognition works without the Simple STT web server or an Internet connection when the packaged resources are available.

## Install the prepared extension

Download [simple-stt-extension.zip](https://github.com/basedwon/simple-stt/releases/download/v2.0.0/simple-stt-extension.zip) and extract it into a folder you intend to keep.

1. Open `chrome://extensions` and enable **Developer mode**.
2. Choose **Load unpacked** and select the extracted folder containing `manifest.json`.
3. Pin **Simple STT** from Chrome's Extensions menu.
4. Select **Open App**, choose a provider and start with the microphone button.

Chrome 116 or newer is required. The prepared ZIP includes the speech engine and Whistle model.

For an update, stop recording, replace the contents of the same extension folder with the new release, select **Reload** on the extensions page and refresh the workspace tab. Keeping the same directory preserves the unpacked extension's identity. Export important workspace data before replacing or removing an installation.

## Popup and workspace

- **Open App** opens or focuses one dedicated workspace.
- **Settings** opens the existing settings dialog in that same workspace.
- **Microphone / Stop** controls the workspace's capture session.
- **Live insertion** enables an additional destination for new speech at a supported browser caret.

Opening the popup, workspace or Settings does not start capture. The popup does not own a microphone. Popup Start opens the workspace if necessary, waits for it to become ready and then starts its existing capture owner. Stop remains available while Start is pending or capture status is uncertain; it cancels pending capture and prevents a late response from restarting it.

Keep the workspace tab open during continuous recognition. Closing it stops capture. An intentional same-tab reload can resume armed dictation; stop beforehand if you do not want this. A Web Lock prevents duplicate manually opened workspace tabs from acquiring a second database/microphone owner. The background worker coordinates requests and can suspend between them.

The workspace includes the shared editor, Whistle/Browser/Local/Remote choices, vocabulary and corrections, History, audio-file transcription where supported, Read Aloud, clipboard actions and keyboard shortcuts. Its database is `simple-stt-extension-v1`, under the extension's own origin. Use **Export/Import** to move data between this workspace and the web/PWA or portable HTML.

## Live insertion

Live insertion retains speech in Simple STT and adds new speech at an eligible focused browser caret.

1. Enable **Live insertion** in the popup, or **Live insertion** in the workspace's More menu. A focused destination field is not required to enable it.
2. Start dictation from the popup or workspace.
3. Close the popup, place the caret in an editable browser field and speak.
4. Move the caret or switch fields as needed. Subsequent speech follows the new caret.
5. Stop dictation when finished. Live stays enabled for the next Start until you turn it off.

First activation explains the optional website access required for Live insertion. A first-use shortcut opens the popup for review when supported; an amber badge signals that access is required. Grant it explicitly; later supported pages work without a separate choose-field action. Turning Live off does not revoke the browser permission.

The Live preference survives workspace closure/reload, Stop, worker suspension and temporary field-delivery failures. Missing focus, unsupported fields, navigation, popup blur or absent page permission leave Live enabled and wait for later speech. Words observed during those gaps remain in Simple STT and are not inserted retroactively.

Text inputs and supported rich-text editors receive provisional interim revisions. The extension replaces only its verified speech span, including when a rich editor rebuilds its text nodes without changing the text or caret. Starting a new empty span does not erase an existing selection. Speech already present when Live is enabled is excluded. Live does not consume the draft or create sent History.

Source edits, Stop/Start and caret changes retire the old provisional span. Each new write checks the current page and caret again. A timed-out or missing acknowledgement can mean a field write occurred without confirmation; the app reports that uncertainty and does not repeat the payload. Inspect the destination when notified.

## Explicit transfers and shortcuts

During recording, the red toolbar badge shows a dot for zero or one nonempty draft paragraph and the count for two or more. Count follows the same blank-line paragraph boundaries as Paste latest paragraph, including changes after Send, Clear or editing. Pending native paste temporarily displays the existing orange ellipsis. Error notifications show the full message for 15 seconds, with manual dismissal available; ordinary notices expire after five seconds. Informational actions such as clearing a draft use blue; successful operations use green, warnings amber and errors red.

Use the paragraph or full-draft extension shortcut to send to the selected destination. Without a local service the destination is Clipboard. Connecting a service with native paste selects Focused app automatically; keep the caret in the intended editable field when sending. Change the destination under **Settings → Local service → Send to**. Live insertion remains a separate browser-field operation.

Only an acknowledged explicit transfer consumes source and performs its normal sent/history bookkeeping. If an outer reply is lost after an inner transfer completed, check the destination before trying again. The extension does not automatically replay uncertain text.

Assign commands at `chrome://extensions/shortcuts`:

| Command | Default shortcut |
| --- | --- |
| Insert speech aside | Unassigned |
| Open Speech page | Unassigned |
| Toggle speech capture | Unassigned |
| Clear draft | Unassigned |
| Insert paragraph break | Unassigned |
| Paste latest paragraph | Unassigned |
| Paste entire speech draft | Unassigned |
| Toggle live insertion | Unassigned |

**Open Speech page** activates the existing dictation tab and brings its
browser window to the foreground without reloading or restarting capture. If
it is closed, the command opens it. It is global-capable by default; assign
your preferred key at chrome://extensions/shortcuts and select **Global**
where supported to use it even when Chrome is not focused. No key is
preassigned. Chrome owns shortcut conflicts and existing assignments.
Clear draft is also global-capable. It clears only the Simple STT draft, without focusing the workspace, deleting previously inserted website text, or stopping capture. All other commands retain browser scope by default. Editor shortcuts remain
configurable in the workspace's Keyboard shortcuts settings.

**Insert speech aside** reads clipboard text into the draft at its stored selection, even when another tab is focused. **Insert paragraph break** uses the draft's paragraph action. Capture and Live toggles use the same state as the popup and workspace controls. Clipboard Insert, Copy/Cut and Send actions retain their workspace behavior.

## Supported destinations and delivery checks

Supported destinations are writable text inputs with selection APIs, textareas and a single contenteditable range. The extension refuses passwords, disabled/readonly/hidden/inert fields, browser/internal/store pages, PDFs without an editable DOM, iframes, shadow-root editors, nested noneditable regions and fields without selection APIs.

Complex framework editors may reject or rewrite plain-text input. Their behavior must be checked in the actual editor.

Every admitted write is tied to the tab, exact URL, Chrome document ID, session/document/context identities, connected DOM node, contents and selection. Manual preparation and Live writes require the active tab in the focused browser window. Focus or content changes, replaced nodes and navigation can cancel a pending write before mutation. Content checks run again around cancellable `beforeinput` and `input` handlers. Manual targets expire after ten minutes.

There is no automatic clipboard fallback, tab switching, form submission, synthetic Enter or arbitrary script evaluation. Browser field insertion is separate from optional native desktop paste.

## Read aloud

Select website text and choose **Read aloud with Simple STT** from the
context menu. The current reader uses the selected speech provider, without
replacing the editor draft. While playback is active, the popup exposes
pause/resume, five-word skips, seek and stop. The badge is blue when
reading and no higher-priority recording or insertion operation is active.

## Permissions and selected services

Required permissions are:

- `activeTab` and `scripting` for explicitly invoked page access.
- `storage` for session coordination and the durable Live preference.
- `clipboardRead` and `clipboardWrite` for the app's clipboard actions.
- `offscreen` for explicit Insert Aside reads when the workspace is not focused; no clipboard polling.
- `contextMenus` for explicitly selected website text read aloud.

Website and configured local-service access are optional, granted when requested. It does not request `tabs`, `tabCapture`, background audio, automatic content-script injection or web-accessible resources.

Optional HTTP(S) host patterns support configured model endpoints and explicit loopback-service attachment. In **Settings → STT**, configure Local/Remote endpoint and model, then select **Allow endpoint**. Local TTS has its own button under **Settings → TTS**. Opening Settings does not request access. Each button requests the configured origin; Chrome grants an origin's paths and does not treat ports as a network firewall.

Denied permission or an invalid endpoint ends that Start attempt. Granting permission later does not automatically begin recording; select Start again.

| Provider | Where audio goes |
| --- | --- |
| Whistle | Packaged local model; microphone audio is not uploaded. |
| Browser | Browser speech service, which may use the browser vendor's servers. |
| Sherpa X-ASR | Connected local streaming recognition host. |
| Deepgram / Soniox | Selected cloud streaming provider, using a user-supplied session key. |
| Local | Configured loopback transcription endpoint. |
| Remote | Explicitly configured HTTPS transcription endpoint. |

Providers do not silently fall back to one another. Remote API keys remain session-only.

### Optional Simple STT service

The SDK can explicitly attach to the [local service](service.md). `platform.allowHost(url)` requests loopback access on a user gesture; `runtime.storage.attach({ url, token })` attaches without switching the selected storage or clipboard.

Native paste requires the host clipboard and a `native-paste` target, with both server capabilities granted. The regular extension's Connect action selects them automatically. The service owns its native worker. Revoked permission, a stale attachment or an incomplete acknowledgement retains unconfirmed source without automatic replay. See the [SDK guide](sdk.md) for the complete attachment contract.

## Packaged speech resources

The extension includes its JavaScript, WebAssembly engine, audio worklet and pinned Whistle model. Its local speech path works independently of a Simple STT server. The installed extension has its own resource copy and browser storage. Builds with Kokoro and Silero also package the verified neural TTS and VAD resources, including their local WASM runtime. Piper WASM uses the pinned LJSpeech voice and shared local runtime; the model loads only when selected.

The extension's content-security policy permits packaged scripts, workers and WebAssembly compilation. Configured transcription services are optional network providers with explicit origin permissions.
