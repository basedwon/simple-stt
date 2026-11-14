// lib/core/edits.js

export const EDIT_DELAY = 750

export function clampSelection(text, start, end = start) {
  const length = String(text || '').length
  const from = Math.max(0, Math.min(Number(start) || 0, length))
  const to = Math.max(from, Math.min(Number(end) || from, length))
  return { selectionStart: from, selectionEnd: to }
}

export function editSnapshot(state) {
  return {
    committedText: String(state.committedText || ''),
    interimText: String(state.interimText || ''),
    interimSource: { ...(state.interimSource || {}) },
    pendingText: String(state.pendingText || ''),
    selectionStart: Number(state.selectionStart || 0),
    selectionEnd: Number(state.selectionEnd || 0),
  }
}

export function sameSnapshot(left, right) {
  return left.committedText === right.committedText &&
    left.interimText === right.interimText &&
    left.pendingText === right.pendingText &&
    left.interimSource.provider === right.interimSource.provider &&
    left.interimSource.sessionId === right.interimSource.sessionId
}
