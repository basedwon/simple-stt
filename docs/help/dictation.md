# Dictation

Click the microphone to begin. Speak naturally; interim text is updated
in place and finalized in the editable page. Stop explicitly when you
are finished. Supported streaming providers recover from interrupted
connections while capture remains armed; browser and OS permissions can
still interrupt access.

## Editor and delivery

- Select a provider under Settings → STT. Changing models while
  recording resumes capture with the selected model.
- Use undo, redo, refinements, paragraph breaks and paste controls to
  edit your page.
- Open History to search saved sends and copy or restore their text.
- The paragraph and page buttons send to your configured destination with a trailing space so you can continue typing.
- Live insertion delivers speech into a supported focused website
  field. Enable it explicitly and grant requested website access.
  The first shortcut activation prompts you to review access in the popup.
  Supported text and rich-text fields update interim speech in place.
  If website access is missing, click the extension icon to grant access.
- The local service can deliver text to a supported focused desktop
  application. See Local service for setup.
- The keyboard icon lists shortcuts. Customize them under Settings →
  Shortcuts; extension-wide shortcuts are assigned in
  chrome://extensions/shortcuts.
- Assign **Open Speech page** to a key and choose **Global** where
  supported. It brings the existing dictation tab and window forward,
  even when Chrome is not focused, without restarting or reloading it.
- **Clear page** can also be assigned globally. It clears only the
  workspace page, keeps capture and Live insertion armed, and leaves
  text already inserted into other websites untouched.

## Pages

The Pages menu beside the brand shows the current page name on wider
screens and becomes an icon on small screens.
Create, select, rename or move pages to Trash from its menu. The initial
page is named Default and keeps that name unless renamed. New unnamed
pages use up to five words from their text, without Markdown formatting.
Rename selects the entire name for replacement. Duplicate names are allowed.
Most recently modified pages appear first.

Each page retains its text, undo/redo history, caret, scroll position
and reading bookmark. Corrections and settings are shared.

Dictation normally follows the selected page. Click the target icon
on a page to keep dictating there while editing another; click again
to unlock. A green dot on the Pages icon indicates a locked target,
and its title identifies the target page. An unfinished phrase finishes
in its original page. Locking is session-only. Switching pages turns
off Live insertion to avoid inserting text from a different page;
enable it in More or the extension popup. A page receiving dictation
cannot be deleted until capture stops.

Clear page is in More. Restore pages from Trash, or permanently delete
one or empty Trash after confirmation. Permanent deletion cannot be
undone and does not remove separate History records or exported backups.

Use Ctrl+Alt+P to open Pages and Ctrl+Alt+N to create a page.
Ctrl+Alt+Up or Left selects the previous page; Ctrl+Alt+Down or Right selects
the next, even with Pages open (customizable in Settings → Shortcuts).

## Voice commands

Settings → Commands accepts comma-separated phrases for each action.
New workspaces use `new paragraph`, `send paragraph` and
`send draft`. Clear page and toggle Live insertion are opt-in;
existing custom phrases are preserved. Leave a field empty to disable
that command. Commands execute only on finalized live speech.

Selected text uses native browser Copy and Cut, regardless of local
service availability. Insert speech aside reads the current clipboard even when the workspace tab is not focused. Without a selection, the workspace shortcuts
can copy or cut the entire page.

## Corrections

Add canonical vocabulary such as project names and specialized words.
Strength controls how aggressively a term is suggested or preferred;
optional mistakes identify specific replacements.

Replace a misrecognized word in the editor (select and type, or delete then replace it) to propose a correction. Review suggestions and approve only the ones you want to learn. Repeated pairs are consolidated and dismissing a suggestion does not add a vocabulary entry. Corrections are saved in the selected workspace, including when server storage is selected. Vocabulary updates apply to subsequent
recognition without restarting supported providers.

## Audio files and recovery

Choose **More → Transcribe audio file** for existing recordings. Select
a file-capable STT model such as Whistle or Sherpa if the action is disabled. Stop microphone dictation first. Sherpa uses the running local service; no cloud upload or microphone permission is needed for the file.
If a supported PCM streaming connection fails, the STT settings can
save recent unconfirmed audio for recovery. Browser recognition does
not expose raw microphone audio.

Browser recognition requires both browser speech support and microphone
access. Unsupported Browser choices are disabled; if the browser explicitly
rejects its speech service before accepting recognition, choose another
model and reload after resolving the restriction. Previously admitted
recognition retains continuous retry behavior. API support alone does not guarantee access to a vendor's
recognition service.
