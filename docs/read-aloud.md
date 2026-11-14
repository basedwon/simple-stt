<!-- docs/read-aloud.md -->

# Read Aloud

Select text, or place the caret where you want reading to begin, then choose the speaker button. Read Aloud captures that selection or the remaining draft and uses the provider configured in **Settings → TTS**. When the caret is at the end (including after dictation), Read Aloud starts from the beginning of the draft. A changed selection takes effect after Stop and a new Read, not during an existing reading session. For generated audio (Piper, Kokoro or Local/API), both selected and unselected text use the configured playback mode (Continuous by default). Choose Generate everything first to pre-render the whole passage. Browser/device voices use native utterances and cannot pre-render their audio.

Speech recognition and text-to-speech settings are independent. Reader navigation does not edit the draft, move its caret, change corrections/History or trigger microphone capture.

## Controls

During a reading session, the controls are:

**Play / Pause / Resume · Back 5 words · Progress · Forward 5 words · Stop**

- **Pause** retains the current position.
- **Resume** continues the retained session.
- **Back 5 words** moves to an earlier whole-word position.
- **Forward 5 words** moves to a later whole-word position.
- **Progress** is clickable: move directly to a whole-word position in the captured passage. Arrow keys, Page Up/Down, Home and End also navigate the focused progress control.
- **Stop reading** cancels the session, clears its position and returns to the collapsed speaker button.

Space toggles Pause/Resume during reading; Left/Right Arrow seek approximately five seconds. The five-word buttons remain separate. Progress remains determinate while generating. The five-word actions count words, not seconds. Back at the beginning returns to the beginning. Forward beyond the last word completes reading without submitting empty speech.

While paused, navigation changes the retained position without resuming playback. The latest position is used when you select Resume. Starting a new Read captures the new text and settings; later editor changes do not rewrite the text already captured by the existing reader session. A subtle, noninteractive highlight marks the approximate currently spoken word in the original editor text, including Markdown source offsets. During playback, the editor periodically scrolls smoothly to keep the spoken word near the center when it moves outside the central viewing area. It does not move the caret or scroll on every word; the highlight clears if the draft changes. Omitted code notices and external selections have no corresponding editor word to highlight.

## Browser voices

The Browser provider uses the browser's SpeechSynthesis voices. The reader submits short, ordered native utterances of at most 190 UTF-16 units, preferring complete sentence and paragraph endings, then clauses and whole-word boundaries for unpunctuated dictation. This restores the earlier Simple STT playback approach without splitting surrogate pairs. Each acknowledged native End advances to the next portion without cancelling the completed utterance or changing its voice. Progress and navigation remain relative to the full captured text.

Pause cancels the current native utterance, saves the current whole-word position and leaves no speech queued. Resume reads from the retained position in bounded portions using the original voice, language, speed, pitch and volume.

Browser SpeechSynthesis cannot seek within an utterance. A seek or five-word skip cancels that utterance and starts a new portion at the selected whole-word boundary. `Intl.Segmenter` supplies language-aware words where available; the fallback uses Unicode letters, numbers, marks and internal apostrophes. Original whitespace, punctuation and emoji remain in the captured source.

Both skip buttons are available immediately for a nonempty, word-bearing Browser reading. Native word-boundary events provide position when available. For voices without those events, the reader uses a bounded elapsed-time estimate, updated about every 250 ms while reading. Real boundaries reanchor the estimate. This is approximate text progress, not a measured acoustic position.

An error keeps the text, chosen voice and navigation in a paused session. **Resume** is an explicit retry. There is no automatic voice substitution or startup retry. Stop, a replacement Read and disposal prevent callbacks from the old utterance from restarting speech or moving the new session.

See [TTS settings](tts.md#browser) for voice selection and Browser default.

## Configured Local TTS

The Local / API provider requests audio from the configured speech-output API and plays it through a browser audio element. Explicit HTTPS endpoints may use a user-supplied session-only bearer token; no token is included in the workspace backup or audio cache. Generated audio (including Piper and browser Kokoro) is divided at natural speech boundaries. Continuous playback measures synthesis speed and audio duration, builds sufficient lead before starting, and generates future chunks during playback. Continuous startup uses a bounded initial wait; slower-than-realtime models may still pause between portions. Settings → TTS also offers immediate start, paragraph-by-paragraph generation and complete pre-generation, plus a choice to skip or read fenced code. The read-aloud three-dot menu selects a mode for a single Read, including selected text, or restarts the captured passage with another mode. Paragraph mode prepares one blank-line-separated paragraph before playing it and prefetches the next during playback.

Markdown formatting is removed with source offsets retained; Kokoro and Piper WASM also normalize whitespace and invisible formatting characters before phonemization and caching, avoiding spurious spoken letters at line breaks. Unpunctuated single line breaks become short prosody pauses; blank-line breaks receive sentence punctuation when needed. Existing punctuation is retained, and paragraph boundaries remain available to the playback scheduler.

Pause/Resume controls that player's audio. Five-word navigation and text progress map approximately from audio time to the original text; navigation needs a known audio duration. All successfully generated portions remain in the active Read session’s memory, so returning to already generated audio never requires another synthesis request. Moving into audio that has not been generated yet may still require waiting.

The footer shows a compact animated linear progress indicator and generation status while synthesis is holding playback, or **Starting playback** while the player initializes. The top progress control always represents playback position. Stop cancels outstanding client work and releases obsolete audio URLs. Whether a server stops inference after its client disconnects depends on that server.

See [TTS settings](tts.md#local-speech-api) for endpoint requirements, limits and the recent-audio cache.

## Troubleshooting

- **No sound:** Check the output device, system/browser volume and whether the tab is muted. An available voice or a generated audio response does not prove audible playback.
- **Voice errors:** Select an installed voice in TTS settings or use **Browser default**, then start a new Read. An existing failed session retries its captured voice only when you choose Resume.
- **Progress differs from what you hear:** Some Browser voices omit word boundaries; Local audio has no exact word alignment. Five-word navigation uses the available approximation.
- **Local generation is slow or pauses between portions:** Check the configured server's model, resource use and logs. Adaptive buffering reduces stalls but cannot make generation faster than the model’s actual inference speed. A model slower than realtime may still require pauses on sufficiently long passages.
- **Local playback is blocked:** Allow sound for the site and retry Read Aloud. Confirm that the selected WAV or MP3 format can be decoded by the browser.

## SDK and contributor notes

The reader tracks absolute UTF-16 offsets in the captured spoken text after Markdown normalization; for ordinary plain text these are the original offsets. A restarted suffix adds its own offset to native boundary events; progress remains relative to the full original length. Malformed and stale positions are ignored.

`skipWords(-5)`, `skipWords(5)` and `seek(percent)` (0–100, snapped to a whole-word boundary) navigate the captured spoken passage. Snapshots include the current original-source word range, if available; generated audio snapshots also include generated and estimated total audio seconds while waiting. Repeated or paused skips retain the latest requested anchor. New Read, Stop and disposal retire pending replacements and late callbacks.

Focused source checks are:

```sh
node node_modules/mocha/bin/mocha.js --reporter dot \
  test/unit/platform.browser-reader.test.mjs \
  test/unit/platform.api-reader.test.mjs \
  test/unit/ui.reader-controls.test.mjs \
  test/unit/ui.preferences.test.mjs
```

These exercise state, selection, navigation, cancellation and settings through controlled interfaces. Actual sound, browser voice events and each packaged distribution depend on the loaded browser/OS environment.

### Extension popup

The popup displays read-aloud controls only during an active workspace
reader, including a selection started using the website context menu.
Pause, resume, skip five words, seek and stop act on that same session;
closing the popup does not stop it. A blue badge indicates reading or
preparation when no higher-priority dictation or insertion is active.


## Generate an audio file

Choose **Generate audio file** from the Read aloud options or the main More
menu. The dialog uses selected text, or the entire draft when there is no
selection (regardless of the caret). Edit the filename, then choose
**Generate**. Generation uses the configured model, voice, speed and
code-block preference; it does not play the audio or change the draft.

Piper WASM, Kokoro browser, Piper server, Kokoro server and compatible
Local / API models returning PCM16 WAV can export audio. Browser and device
speech voices play audio but do not expose audio samples to export.
Long text is synthesized in bounded portions and saved as one WAV file
without re-encoding or resampling. Supported browsers can stream to a
chosen file; otherwise the app downloads the finished WAV. Cancel stops
generation without intentionally saving an incomplete file. No FFmpeg is
required. Standard WAV size limits apply; long downloads can use memory.
