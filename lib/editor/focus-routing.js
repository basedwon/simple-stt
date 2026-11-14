// lib/editor/focus-routing.js

const overlayOpeners = new Set([
  'Search', 'Settings', 'Corrections', 'Choose model', 'Edit actions',
  'Help', 'Keyboard shortcuts', 'About',
])

function shouldReturnEditorFocus(target, overlayOpen = false) {
  if (overlayOpen || !target?.closest) return false
  if (target.closest('input,textarea,select,[contenteditable="true"]'))
    return false
  const control = target.closest('button,[role="button"],[role="menuitem"]')
  if (!control) return false
  if (overlayOpeners.has(control.getAttribute?.('aria-label')))
    return false
  if (control.getAttribute?.('aria-haspopup')) return false
  return true
}

// Focus can implicitly scroll to a caret. Keep the original viewport and
// selection when an ordinary workspace button returns to the editor.
function restoreEditorFocus(element, selection, { animating = false } = {}) {
  if (!element) return false
  const before = element.scrollTop
  const length = element.value.length
  const start = Math.max(0, Math.min(selection.start, length))
  const end = Math.max(start, Math.min(selection.end, length))
  element.focus({ preventScroll: true })
  if (element.selectionStart !== start || element.selectionEnd !== end) {
    element.setSelectionRange(start, end, selection.direction || 'none')
  }
  if (!animating && element.scrollTop !== before)
    element.scrollTop = before
  return true
}

export { restoreEditorFocus, shouldReturnEditorFocus }
