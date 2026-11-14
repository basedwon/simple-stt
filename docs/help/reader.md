# Read aloud

Select text to hear only that selection. Without a selection, reading
begins at the caret; at the end of the page it starts from the beginning.
Paste arbitrary text into the editor to read it aloud. Generated voices
skip emoji sequences that can be mispronounced; device and browser voices
handle them directly.

## Playback

- Pause, resume, stop, or skip five words at a time using the controls.
  While reading, Space toggles playback and Left/Right seek five seconds.
- Click the progress bar to seek. An approximate word highlight
  follows the reading position without changing the actual selection.
- Settings → TTS chooses the provider, voice, speed and playback mode.
- During a Read, the three-dot reader menu marks the selected mode and
  lets you change it. Select the current model at the top to open the
  TTS settings model selector.

When switching between pages, reading stops and the current word
position is saved with the original page. Return to that page and
use Resume reading to continue; the remainder may need to be
synthesized again. Editing the page invalidates its old bookmark.
Starting read aloud still uses the existing single-reader and
microphone feedback safeguards.

Press Record to pause reading and start dictation. Play resumes the
reader and stops recording. Stop resets playback.

## Generation modes

**Continuous** is the default. It generates ahead during playback,
adapting the initial buffer to synthesis speed. Other options are
**Start immediately**, **Paragraph by paragraph** and
**Generate everything first**. A slower-than-realtime model may still
need pauses. For short selections or an uninterrupted passage,
Generate everything first trades startup time for smooth playback.

Pause is available even while initial synthesis is preparing. While
waiting for synthesis, the footer shows an animated progress indicator; the top bar always indicates playback position. Generated
audio is retained in memory, so seeking backward and replaying a completed
passage do not normally require synthesis again. At the end, the reader
stays open: Play replays the passage and Close dismisses the controls.
Stop releases playback without discarding the recent audio. The model
row in the reader menu shows the voice and opens TTS settings.

Generated, unkeyed audio is cached in the app's memory for the current
page and voice/model configuration. Up to 128 MiB or 512 portions are
retained; older portions may be evicted. Switching pages or synthesis
configurations clears the session cache. Browser/device speech voices
do not expose audio samples, so those voices speak again on replay.

Markdown formatting is removed; fenced code is replaced with a
short spoken notice unless Read code aloud is enabled.

## Read from other pages

Select text on a web page, right-click and choose Read aloud with
Simple STT. This does not overwrite your page. The extension popup
shows playback controls while a Read is active, including external
selections. A blue badge indicates reading when dictation is not active.

## Voices and performance

**Kokoro (server)** offers natural local voices with native CPU
acceleration and optional DirectML on supported Windows hardware.
It requires a compatible running server. **Kokoro (browser)** runs
directly in the browser with Heart, Bella, Adam and Emma voices.
Its quantized weights are about 92 MB, plus pronunciation data and
runtime assets. It can be slower than realtime.

**Piper (server)** is a lightweight local option. **Piper WASM**
uses the pinned LJSpeech voice and shared neural browser runtime;
its model loads on demand. **Browser** voices
can be fast and convenient; **Device voices only** avoids remote
browser voices. **Local / API** connects to an explicitly configured
speech service. See Models for provider details.


## Generate an audio file

Choose **Generate audio file** from the Read aloud options or the main More
menu. The dialog uses selected text, or the entire page when there is no
selection (regardless of the caret). Edit the filename, then choose
**Generate**. Generation uses the configured model, voice, speed and
code-block preference; opening the dialog pauses active read aloud.
Generating the file does not play the audio or change the page.

Piper WASM, Kokoro browser, Piper server, Kokoro server and compatible
Local / API models returning PCM16 WAV can export audio. Browser and device
speech voices play audio but do not expose audio samples to export.
Long text is synthesized in bounded portions and saved as one WAV file
without re-encoding or resampling. Supported browsers can stream to a
chosen file; otherwise the app downloads the finished WAV. Cancel stops
generation without intentionally saving an incomplete file. No FFmpeg is
required. Standard WAV size limits apply; long downloads can use memory.
