# Local service and model setup

The local service is optional. It provides clipboard and native delivery,
a server-hosted workspace and supervised local
speech models. Its default address is http://127.0.0.1:9986.

## Start the service

Install Node.js 20.19 or newer, then run:

```sh
npm install -g simplestt
simple-stt start
```

The terminal dashboard shows the service URL and model status.

## Connect the website or extension

1. Open Settings → Local service and copy the App origin.
2. In the service terminal, press **C** (Connections), then **A** (Add).
3. Paste the origin and press **Enter** to save. Press **Esc** to return to
   the dashboard.
4. Enter the service URL in Settings and click Connect. Allow browser
   access if prompted.

The service and running models accept the new origin without restarting.
The daemon-served web app connects automatically. Only add trusted apps.

## Start speech models

Install Python 3.12 with venv support for server models. In the service
terminal, press **M** to open Models. Select Sherpa X-ASR, Piper or Kokoro
and press **Enter** to install. Press **Enter** again to start the model.
Use **A** to enable its automatic startup.

Sherpa and TTS can run together. Piper and Kokoro share port 6007, so
only one runs at a time. Sherpa uses port 6006. Models are downloaded
on demand. Browser models run entirely in the browser.

## Terminal shortcuts

- **C**: Connections. **A** adds an app; **O** edits saved origins.
- **M**: Models. **Enter** installs, starts or stops the selected model.
- **W**: start or stop the daemon web app.
- **A** on the dashboard: toggle web auto-start.
- **G** in Models: change Kokoro backend (restart Kokoro to apply).
- **H** or **?**: keyboard help. **Esc**: return to the dashboard.
- **Q** on the dashboard: quit the service.

## Workspaces and clipboard

Settings and data normally live under ~/.simple-stt. Startup preferences
are persisted in operator.json. The local web app uses server Levelplane
storage independently of its port; the hosted web app and extension
normally retain separate browser workspaces. Export/Import moves data
intentionally. The extension remembers an explicitly selected local service
workspace and opens it again after a successful authorized connection.

The browser also keeps a separate local text recovery copy. If the service
cannot save, open **Settings → General → Recover draft** to copy or
restore a divergent draft. Server clients use last committed write wins. Idle clients refresh within a few seconds, without starting the microphone. Locally edited, not-yet-saved drafts are not replaced by refresh. Recovery does not merge drafts automatically. If the server is unavailable, switching to
Browser storage can retain the unsaved text in this recovery copy.

If the service reports clipboard-only access, follow the connection steps above to grant full app access.

Native paste is available when the service reports a supported platform
adapter. Windows and WSL use the Windows clipboard worker; native Linux
and macOS depend on their supported clipboard adapters. Native Windows lifecycle tests require Windows; Linux/WSL tests do not certify native Windows or macOS behavior. Browser Live
insertion is separate from native paste.
