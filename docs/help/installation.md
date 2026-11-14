# Installation

Use Simple STT as a browser extension, website, portable HTML file or local
web app. Browser-only recognition and read aloud do not need a server.

## Browser extension

Download and extract the direct release ZIP, open chrome://extensions, enable Developer mode and choose
Load unpacked. Select the folder containing manifest.json.

Pin Simple STT, open App from the popup and grant microphone permission.
Live insertion requests additional website access only when enabled.

## Web and portable HTML

Open [Simple STT](https://simple-stt.com) in a compatible browser, or
download the portable offline HTML from
[GitHub Releases](https://github.com/basedwon/simple-stt/releases).
Whistle and Piper WASM are embedded in the offline HTML. Kokoro and
other optional neural assets require the web or extension distribution.

Settings → General → Offline assets prepares available browser models.
Use Export/Import to transfer your workspace between distributions.

## Native apps

Native desktop installers are not included in the initial 2.0 release.
Linux (Debian/Ubuntu) and Windows are in development. macOS, Android
and iOS may follow; there are no promised dates.

## Local service

For clipboard integration, native paste and a server-hosted workspace,
install the released CLI with Node.js 20.19 or newer:

```sh
npm install -g simplestt
simple-stt start
```

Install Python 3.12 with venv support to manage server models. Press **m**
in the dashboard, choose Sherpa X-ASR or a TTS model, and press **Enter**
to install and then start it. Press **a** to start it automatically on
future service launches. Downloads require Internet access; models run
locally after installation. See Local service for origin grants, web app
setup and model management.
