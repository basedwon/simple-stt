// lib/core/history.js

import { editSnapshot, sameSnapshot } from './edits.js'

const UNDO_LIMIT = 10
const OPERATION_LIMIT = 20
const SNAPSHOT_CHARS = 128 * 1024
const sizes = new WeakMap()

function snapshotChars(value) {
  if (sizes.has(value)) return sizes.get(value)
  const count = ['committedText', 'interimText', 'pendingText']
    .reduce((sum, key) => sum + String(value[key] || '').length, 0) +
    String(value.interimSource?.rawText || '').length
  sizes.set(value, count)
  return count
}

// Keep a contiguous recent undo/redo chain. The latest recovery step
// survives even when a single draft exceeds the normal character budget.
function boundUndo(items) {
  const list = Array.isArray(items) ? items.slice(-UNDO_LIMIT) : []
  let chars = 0
  let start = list.length
  for (let i = list.length - 1; i >= 0; i--) {
    const value = list[i]
    if (!value || typeof value !== 'object') break
    const next = chars + snapshotChars(value)
    if (start < list.length && next > SNAPSHOT_CHARS) break
    chars = next
    start = i
  }
  return list.slice(start)
}

function boundOperations(items) {
  const list = Array.isArray(items) ? items.slice(0, OPERATION_LIMIT) : []
  let chars = 0
  let retained = 0
  return list.map(item => {
    if (!item?.before || typeof item.before !== 'object') return item
    const next = chars + snapshotChars(item.before)
    if (retained && (retained >= UNDO_LIMIT || next > SNAPSHOT_CHARS)) {
      const { before, ...entry } = item
      return entry
    }
    chars = next
    retained++
    return item
  })
}

function isBoundary(item) {
  return item?.before && (item.action === 'clear' ||
    item.action === 'send draft' || item.action === 'send paragraph' ||
    (item.action === 'edit' && item.preview === ''))
}

// Older checkpoints accidentally retained pre-Send/clear snapshots. Trim
// those on ordinary hydration, not by resetting the workspace database.
function workingHistory(value) {
  const operations = Array.isArray(value.operationLog) ? value.operationLog : []
  const boundary = operations.findIndex(isBoundary)
  const recent = boundary < 0 ? operations : operations.slice(0, boundary + 1)
  let undo = Array.isArray(value.undoStack)
    ? value.undoStack.slice(-UNDO_LIMIT) : []
  const matches = (left, right) => left && right &&
    sameSnapshot(editSnapshot(left), editSnapshot(right))
  if (boundary >= 0) {
    const prior = operations[boundary].before
    let at = undo.length - 1
    while (at >= 0 && !matches(undo[at], prior)) at--
    if (at >= 0) undo = undo.slice(at)
    else {
      const retired = operations.slice(boundary + 1)
        .filter(item => item?.before).map(item => item.before)
      const current = recent.slice(0, OPERATION_LIMIT)
        .filter(item => item?.before).map(item => item.before)
      // When the boundary has already been undone, remove only known
      // retired snapshots. Do not discard valid newer recovery steps.
      undo = undo.filter(item =>
        !retired.some(prior => matches(item, prior)) ||
        current.some(prior => matches(item, prior)))
    }
  }
  return {
    undoStack: boundUndo(undo),
    redoStack: boundUndo(value.redoStack),
    operationLog: boundOperations(recent),
  }
}

function retireDraftHistory(state) {
  state.undoStack = []
  state.redoStack = []
  state.operationLog = []
}

export { UNDO_LIMIT, OPERATION_LIMIT, boundUndo, boundOperations,
  workingHistory, retireDraftHistory }

export function historyEntry(action, text, extra = {}, now = Date.now) {
  const value = String(text || '')
  return {
    id: `${action}-${now()}-${Math.random().toString(16).slice(2)}`,
    action,
    at: new Date(now()).toISOString(),
    preview: value.replace(/\s+/g, ' ').trim().slice(0, 140),
    ...extra,
  }
}

export function pushBounded(list, value, limit = 100) {
  return [...list, value].slice(-limit)
}

export function addOperation(state, action, text, extra, now) {
  state.operationLog.unshift(historyEntry(action, text, extra, now))
  state.operationLog = boundOperations(state.operationLog)
}
