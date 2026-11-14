<!-- docs/service.md -->

# Simple STT local service

The `simple-stt` command runs the local service independently of any web application or development server. `simple-stt start` starts a separate daemon child and its foreground TUI client. Node.js 20.19 or newer is required. The `simplestt` package includes this CLI and the SDK. The main package has no bundled web app or speech model; use an explicit prebuilt directory with `--web`, or a separately assembled service tarball that includes the web assets.

## Install

```sh
npm install --global simplestt
```

The package is ready to run and contains no application build step. Installing does not start a service or change an existing service instance. Upgrade the installed package when you intentionally want to activate a newer release.

## Start and manage

```sh
simple-stt start
simple-stt start --no-tui
simple-stt start --detach
simple-stt attach
simple-stt status
simple-stt health
simple-stt logs
simple-stt stop
simple-stt restart
```

The default endpoint is `http://127.0.0.1:9986`. `start` opens the terminal dashboard; `--no-tui` keeps a foreground text session; `--detach` returns after authenticated readiness. Press **d** to detach a creator dashboard without stopping its service. **q** closes a later attachment; a creator's **q** stops the service it started. A foreground creator that disappears stops its service. Repeating an identical Start reuses the running owner.

If another application already owns the selected address, Start reports the listener failure (for example EADDRINUSE). It does not adopt or stop that owner. Startup failures retain their sanitized cause through child cleanup. The standalone status/attach commands use this daemon’s own admission record; an embedded service belongs to the application that hosts it.

Service startup does not build a web client or download models. The dashboard can start or stop the prepared web application independently
with **w**, and toggle automatic web startup with **a** on the dashboard
(or **b** in Models). Press **h** or **?** for help. For the CLI-only
package, provide a prepared build with `--web /absolute/prebuilt/directory`.
The normal local web address is http://127.0.0.1:9986. Microphone capture
remains in the workspace tab.

The daemon-served web app automatically connects to the same service and
uses server workspace storage. A different web port does not create a
new browser-origin database. Separately hosted websites and extensions
retain their browser workspaces unless explicitly configured otherwise.

## Managed speech models

The globally installed CLI includes the model installers and supervisor.
Install Python 3.12 with venv support, then use Models to download and
start the desired model on demand. Model files and Python dependencies
are not included in the npm package. Initial setup requires Internet
access, storage and compatible Python wheels.

- Press **m** to open Models; **Enter** installs, starts or stops a model.
- **a** persists automatic model startup; **Esc** returns to the dashboard.
- **c** opens Connections; **a** adds an origin without replacing others,
  **o** edits the saved list. Service and running model access update immediately.
- Sherpa X-ASR streams recognition over loopback port 6006.
- Piper and Kokoro native TTS use port 6007; only one runs at a time.
- **g** cycles Kokoro Auto, GPU and CPU. Auto prefers CPU for fidelity;
  DirectML GPU is optional on compatible Windows/WSL setups.
- Browser-only assets are install-only. Select them in the app to run
  inference in the browser.

Install and start the desired model, connect the app, then select that
running provider under STT or TTS. No manual second terminal is needed.
The default configuration lives in `~/.simple-stt/` on supported
platforms; startup preferences are saved in `operator.json`.

## Connect an application

Open **Settings → Local service** in Simple STT. The daemon's own served web app is already an allowed origin. For an extension or a different web app, copy the start command in Local service settings:

```sh
simple-stt start --allow-origin 'chrome-extension://YOUR_EXTENSION_ID'
```

If the service is already running, press **C**, then **A**, paste the actual
app origin from Settings and press **Enter**. No service or model restart is needed.
The **O** key edits the saved origins and **T** reveals a token if required. No wildcard grants access. The optional local extension clipboard mode below avoids individual extension IDs without granting workspace storage.

Enter the service URL (normally `http://127.0.0.1:9986`) and click **Connect**. The extension requests browser permission for that endpoint. No client token is needed by default; the daemon accepts only explicitly allowed origins on its loopback listener.

For a trusted local machine where extension IDs change between development profiles, set `"allowExtensionClipboard": true` in the standalone service JSON configuration. This optional mode works only when client tokens are not required. Chrome extensions with browser permission for the loopback endpoint may then discover and use the granted clipboard/read/copy/paste capabilities without registering individual extension IDs. This is a deliberate trust choice: another installed extension with the same local permission can also use the clipboard. Ordinary websites and non-loopback connections remain denied; workspace storage still requires an explicitly allowed origin, and administrative control retains its separate operator authentication. The default is false. Changes take effect on the next fresh service start.

For additional protection, start with `--require-token` (or set `requireClientToken: true` in the service configuration). The connection form requests a token only if the host requires one. In the service terminal, press **C** then **T**, or use `simple-stt credentials` in another terminal. Tokens are not saved by the app or included in exports.

Keep **Workspace storage → Browser** to retain your current draft database. The regular extension keeps copy and cut on the browser clipboard. When the service grants native paste, explicit Send can use **Focused app** automatically. Other browser compositions can select **Clipboard → Local service** and choose their destination there. Unavailable destinations never fall back silently.

The regular extension remembers a successful tokenless host clipboard choice separately from the workspace backup. On reopening it restores that choice using existing browser permission and the same loopback endpoint, without prompting or sending text. With Browser workspace storage selected, the next health probe can adopt a freshly validated standalone daemon generation after restart. A refused or uncertain send is not retried; only a new explicit Send can deliver it. Token-required attachments and selected host workspaces retain their explicit reattachment rules. Disconnect or choosing Browser clipboard disables automatic restoration. No authorization token is persisted.

The extension's **Paste latest paragraph** and **Paste entire speech draft** shortcuts use that selected native destination. Assign keys and, when needed, global scope in the browser's extension shortcut settings; no shortcut is assigned automatically. The workspace remains open in the background and owns the draft. Dictation does not have to be running to send existing text. **Clipboard** copies text for a later manual paste; **Focused app** sends the paste keystroke to the verified destination. Live insertion continues to use browser fields.

Workspace storage is independent: each location keeps its own workspace, and switching saves the current draft first. Disconnecting the regular extension returns Send to Clipboard and the browser clipboard. Switch any selected service workspace storage back to Browser first. Other browser compositions require explicit clipboard and storage selection before disconnecting. An unavailable or replaced service never causes an automatic paste replay.

The Windows/WSL service starts its retained clipboard worker when the service starts, before the first paste. Other service functions remain available if the helper is not ready. Native Linux and macOS service clipboard support depends on the selected adapter; unsupported capabilities are not advertised. Browser field Live insertion is a separate extension setting.

Foreground paste uses payload-free field preparation before text submission.
It checks the current focused destination and keeps its window, process and available field identity fenced throughout the transaction. Browser and custom editors with an exact focused UI Automation identity and matching Windows keyboard focus do not need to expose a physical caret or an independent writable text pattern. Known protected, disabled, read-only or foreign targets still fail; the paste command does not independently prove every virtual editor is writable. Before the first write it rejects an externally changed clipboard. After Simple STT writes a chunk, it verifies the exact clipboard text before sending Ctrl+V; it does not require Windows' sequence counter to stay frozen while clipboard managers observe the same text. Known permission denial, password and read-only fields are refused. Global shortcut paste starts without waiting for key release, using the same Windows paste primitive as the existing clipboard workflow; the original target stays fenced. A single-use preparation is
valid for five seconds. Exact Unicode chunks are at most 9,999 UTF-16 units,
with a 200,000-unit / 500-chunk transaction ceiling and 500 ms clipboard holds
including the last mutating attempt. A complete dispatch receipt does not prove
editor consumption. Unknown delivery retains the draft; it is never replayed
automatically. Worker replacement requires confirmed Windows process exit.

## Native delivery diagnostics

Press **L** in the terminal to open Logs, or run simple-stt logs. The Logs view keeps a > cursor on the active record. Arrow keys or j/k move it; hold Shift while moving to select a contiguous range, and press **C** to copy the current record or selected records through the terminal clipboard. Failures include an allowlisted stage and reason, such as worker startup, denied access, unavailable field, changed target, held shortcut keys or unconfirmed delivery. The dashboard retains the latest error. Successful paste logs separate worker readiness, target preparation, first key dispatch (from receipt of text by the worker), and delivery including the clipboard hold. Source text, clipboard content, credentials and raw native exception output are excluded from these diagnostics.

A preparation failure sends no source text to the worker. If delivery is uncertain, inspect the destination before making another explicit attempt. The service does not automatically replay the request or bypass operating-system restrictions. A complete native dispatch acknowledgment still does not establish that a particular editor consumed the text.

## Configuration and custody

`simple-stt config` reports paths and non-secret settings. Defaults use the per-user `~/.simple-stt` directory. `--root-dir /absolute/path` selects a separate service instance and must be repeated for its management commands.

A service configuration file can set `host`, `port`, `dataRoot`, `webRoot`, `allowedOrigins`, `capabilities` and `requireClientToken`. `--config /absolute/service.json` selects it. Exact origins and explicit capabilities are always enforced. Tokenless requests also require the negotiated service identity after connection. Browser-extension and same-origin reads use fixed POST routes so the browser supplies its Origin. Origin authorization protects against unapproved websites; it is not authentication of arbitrary local processes, which can forge an Origin header. Operator commands retain separate credentials. Older daemon or native hosts without those read routes report an update requirement; missing Origin never bypasses admission. Runtime metadata and credentials have private permissions. Client credentials cannot stop the native desktop application.

## Host SDK

```js
const { createServiceHost } = require('simplestt/host')

async function main() {
  const host = createServiceHost({
    sessionToken: process.env.SIMPLE_STT_CLIENT_TOKEN,
    allowedOrigins: ['http://127.0.0.1:9980'],
    capabilities: ['storage'],
  })
  await host.start()
  // Use host.status() and host.on('status', listener) as needed.
  await host.close()
}
main().catch(error => { process.stderr.write(error.message + '\n') })
```

This example uses the main `simplestt` package. A separately assembled service tarball retains the local package name `@simple-stt/daemon` and exposes the same host API; it does not require a separate registry publication.

Construction is inert. `start/listen` creates the one listener; `close/dispose` confirms owned cleanup. Configuration, repository, clipboard, clock and logger seams are injectable. Capabilities carry protocol version, instance and generation; request IDs do not make delivery idempotent.
