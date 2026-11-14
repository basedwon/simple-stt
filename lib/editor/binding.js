// lib/editor/binding.js

export {
  bindWorkspaceEditor, createEditorBinding,
} from './workspace-editor.js'
export {
  reconcileSpeechSelection, speechTypingBoundary,
} from './selection.js'
export {
  createScrollAnimator, followAfterScroll, followObservedGrowth,
  observeContentGrowth, scrollEdges,
} from './scroll-position.js'
export { restoreEditorFocus, shouldReturnEditorFocus } from './focus-routing.js'
export {
  SHORTCUT_ACTIONS, DEFAULT_SHORTCUTS, canonicalShortcut,
  shortcutFromEvent, normalizeShortcuts, changeShortcut, resolveShortcut,
  bindShortcutKeys,
} from './shortcuts.js'
