# Troubleshooting and privacy

If dictation appears delayed, compare Browser and Whistle or local Sherpa with the same spoken phrase. Browser recognition depends on the browser speech implementation and service.

- Confirm the selected microphone and permission.
- If using Sherpa, check the model state in the TUI and the configured loopback endpoint.
- If using a cloud API, verify your own key and account status.
- A model and web app can be started and stopped independently.
- If local read aloud is slow, try native Kokoro or Piper, or choose Paragraph by paragraph / Generate everything first.
- If a managed model is unavailable, check that it is installed, running and admits the current browser origin.

## Your data

The selected workspace stores drafts, History, vocabulary and preferences. With service storage, the last committed update wins. Idle clients refresh from that workspace. The browser also keeps recovery copies of draft text, edits, timestamps and source labels that can include the service URL. Clearing a draft or disconnecting can leave earlier copies. Confirming **Settings → General → Reset database** clears the selected database and its recovery journals in this browser origin and profile. Other clients can retain their own copies. Downloaded files, caches, site permissions and the Live preference are separate.

Whistle, Silero, Piper WASM and browser Kokoro run on your device. Sherpa and server voices use the local host. Browser speech and voices may use remote services. Deepgram, Soniox and remote APIs send audio or text to the selected provider and may incur charges. API keys are session-only. Generated WAV files contain synthetic speech from the selection or, if none, the entire draft. Backups and WAV files are unencrypted. Generated audio from unkeyed requests can be reused in app memory for playback and replay. The web app may also cache audio from unkeyed requests for an hour. Expired clips may remain until later cache access or removal.

Recording can continue through silence and resume on a same-tab reload. Press **Stop** before leaving the microphone unattended. Live insertion uses page URLs, focused field contents and selections to place speech in the intended field. Turning it off does not revoke the optional all-sites permission. Manage access in Chrome’s extension settings.

See [Privacy and data use](https://simple-stt.com/privacy.html) for providers, support submissions and data controls.

## Browser recognition delays

The Browser model relies on the browser's Web Speech service rather than a
Simple STT audio stream. The STT settings show callbacks, final results, the
local callback handler duration, dispatch delay (when available), and the
interval between callbacks. Dispatch delay is not the complete speech-to-text
latency. These counters contain no dictation content. Silence or a long wait
for a result no longer automatically aborts a live Browser session; native
end/error and startup failure still recover automatically.

## Report an issue

If troubleshooting does not resolve a problem, submit a report on
[GitHub Issues](https://github.com/basedwon/simple-stt/issues).
Include the app version, browser/OS, chosen model, steps to reproduce
and any error message. Remove private text, keys and credentials.

Workspace values and browser draft recovery are encrypted locally. Keep the browser profile or local-service key intact; a lost key cannot be recovered from the ciphertext alone. Backups exported as files are not encrypted. Older copies retained during migration need separate retirement.
