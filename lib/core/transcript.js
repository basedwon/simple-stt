// lib/core/transcript.js

export function appendWithBoundary(left, right) {
  const base = String(left || '')
  const addition = String(right || '').trim()
  if (!addition) return base
  if (!base || /[\s\n]$/.test(base)) return `${base}${addition}`
  return `${base} ${addition}`
}

export function visibleText(state) {
  const committed = String(state.committedText || '')
  const interim = String(state.interimText || '')
  const pending = String(state.pendingText || '')
  return interim ? appendWithBoundary(committed, interim) + pending : committed + pending
}

function paragraphParts(text) {
  return String(text || '').replace(/\s+$/, '').split(/\n\s*\n/)
}

export function countParagraphs(text) {
  return paragraphParts(text).filter(part => part.trim()).length
}

export function splitParagraph(text) {
  const parts = paragraphParts(text)
  const latest = (parts.pop() || '').trim()
  return { head: parts.join('\n\n'), latest }
}

export function createTranscript(value = {}) {
  return {
    committedText: String(value.committedText || ''),
    interimText: String(value.interimText || ''),
    pendingText: String(value.pendingText || ''),
    segments: Array.isArray(value.segments) ? value.segments : [],
    seenFinals: Array.isArray(value.seenFinals) ? value.seenFinals : [],
  }
}
