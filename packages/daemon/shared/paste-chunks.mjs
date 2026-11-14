// packages/daemon/shared/paste-chunks.mjs

export { isCompletePasteReceipt } from '../../../lib/core/transfers.js'

const DEFAULT_CHUNK_LIMIT = 9999
const MAX_CHUNK_SIZE = 9999
const MAX_CHUNKS = 500
const MAX_PASTE_CHARACTERS = 200000
const PASTE_HOLD_MS = 500
const STARTUP_TIMEOUT_MS = 15000
const PREPARATION_TIMEOUT_MS = 5000
const STARTUP_ATTEMPTS = 2
const SHUTDOWN_TIMEOUT_MS = 1000
const POST_KILL_TIMEOUT_MS = 1000
const WINDOWS_EXIT_TIMEOUT_MS = 8000
const PROCESS_TIMEOUT_MS = 5000
const CHUNK_TIMEOUT_MS = 800
const TRANSPORT_MARGIN_MS = 1000

function inputError(message) {
  const error = new Error(message)
  error.code = 'CLIPBOARD_INPUT'
  error.statusCode = 400
  error.deliveryUncertain = false
  error.native = { stage: 'validation' }
  return error
}

function normalizePasteHold(value = PASTE_HOLD_MS) {
  if (!Number.isInteger(value) || value < 0 || value > PASTE_HOLD_MS)
    throw inputError('Paste hold must be 0–500 milliseconds')
  return value
}

function normalizeChunkLimit(value = DEFAULT_CHUNK_LIMIT) {
  const limit = Number(value)
  if (!Number.isInteger(limit) || limit < 1 || limit > 100000) {
    throw inputError('Paste character limit must be 1–100000')
  }
  return limit
}

function validUnicode(text) {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if (code >= 0xD800 && code <= 0xDBFF) {
      const next = text.charCodeAt(++index)
      if (!(next >= 0xDC00 && next <= 0xDFFF)) return false
    } else if (code >= 0xDC00 && code <= 0xDFFF) return false
  }
  return true
}

function splitPasteText(text, value) {
  if (typeof text !== 'string' || !text.trim()) {
    throw inputError('Native paste text must not be empty')
  }
  if (text.length > MAX_PASTE_CHARACTERS) {
    throw inputError('Native paste text exceeds 200000 characters')
  }
  if (!validUnicode(text) || text.includes('\0')) {
    throw inputError('Paste text contains invalid Unicode or NUL')
  }
  const size = Math.min(normalizeChunkLimit(value), MAX_CHUNK_SIZE)
  const chunks = []
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + size, text.length)
    const last = text.charCodeAt(end - 1)
    if (end < text.length && last >= 0xD800 && last <= 0xDBFF) end -= 1
    if (end === start) {
      throw inputError('Paste character limit splits Unicode; raise the limit')
    }
    chunks.push(text.slice(start, end))
    if (chunks.length > MAX_CHUNKS) {
      throw inputError('Insertion exceeds 500 chunks; raise the paste limit')
    }
    start = end
  }
  return chunks
}

function pasteBudget(chunks = []) {
  if (!Array.isArray(chunks) || chunks.length > MAX_CHUNKS) {
    throw inputError('Invalid paste chunk count')
  }
  return PROCESS_TIMEOUT_MS + CHUNK_TIMEOUT_MS * chunks.length
}

function requestBudget(chunks = []) {
  return STARTUP_ATTEMPTS * (STARTUP_TIMEOUT_MS + SHUTDOWN_TIMEOUT_MS +
    WINDOWS_EXIT_TIMEOUT_MS) + PREPARATION_TIMEOUT_MS + pasteBudget(chunks) +
    TRANSPORT_MARGIN_MS
}

export {
  DEFAULT_CHUNK_LIMIT,
  MAX_CHUNK_SIZE,
  MAX_CHUNKS,
  MAX_PASTE_CHARACTERS,
  PASTE_HOLD_MS,
  STARTUP_TIMEOUT_MS,
  PREPARATION_TIMEOUT_MS,
  STARTUP_ATTEMPTS,
  SHUTDOWN_TIMEOUT_MS,
  POST_KILL_TIMEOUT_MS,
  WINDOWS_EXIT_TIMEOUT_MS,
  PROCESS_TIMEOUT_MS,
  CHUNK_TIMEOUT_MS,
  TRANSPORT_MARGIN_MS,
  normalizePasteHold,
  normalizeChunkLimit,
  splitPasteText,
  validUnicode,
  pasteBudget,
  requestBudget,
}
