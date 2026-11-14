// examples/sdk-consumer/editor.mjs

import { bindWorkspaceEditor } from 'simplestt/editor'

// The consuming view supplies its existing controller, textarea and hidden
// natural-height mirror. Keep their font, width, wrapping and padding matched.
export function attachEditor(controller, input, measure) {
  return bindWorkspaceEditor({ controller, input, measure })
}

// In the view's mount callback:
// const editor = attachEditor(stt, textarea, mirror)
// On unmount: editor.dispose(); await stt.dispose() if this view owns stt.
// Explicit user Start/Stop still call stt.start(providerId)/stt.stop().
