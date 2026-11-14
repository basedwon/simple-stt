// lib/storage/portability.js

import { validateRecord } from './schema.js'
import { historyRecord } from './history-records.js'

function stripEditing(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return value
  const { undoStack, redoStack, operationLog, ...state } = value
  return state
}

function portableState(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return value
  const state = stripEditing(value)
  if (state.draftCollection?.entries &&
      typeof state.draftCollection.entries === 'object' &&
      !Array.isArray(state.draftCollection.entries)) {
    state.draftCollection = { ...state.draftCollection, entries:
      Object.fromEntries(Object.entries(state.draftCollection.entries)
        .map(([id, entry]) => [id, entry?.state
          ? { ...entry, state: stripEditing(entry.state) } : entry])) }
  }
  if (state.corrections?.vocabulary) {
    const { history, ...vocabulary } = state.corrections.vocabulary
    state.corrections = { ...state.corrections, vocabulary }
  }
  return state
}

function exportRecord(record, history) {
  const packet = {
    format: 'simple-stt-export', version: history ? 2 : 1,
    workspace: validateRecord({ ...record, state: portableState(record?.state) }),
    ...(history ? { history: history.map(item =>
      historyRecord(item, record.id)) } : {}),
  }
  return JSON.stringify(packet)
}

function importRecord(text) {
  if (typeof text !== 'string') {
    throw new TypeError('Import must be JSON text')
  }
  const packet = JSON.parse(text)
  if (packet?.format !== 'simple-stt-export' ||
      ![1, 2].includes(packet.version)) {
    throw new Error('Unsupported export format')
  }
  const record = validateRecord({
    ...packet.workspace, state: portableState(packet.workspace?.state),
  })
  if (packet.version === 2) {
    if (!Array.isArray(packet.history)) {
      throw new TypeError('Invalid history packet')
    }
    record.history = packet.history.map(item => historyRecord(item, record.id))
    if (new Set(record.history.map(item => item.id)).size !==
        record.history.length) throw new Error('Duplicate history ids')
  }
  return record
}

export { exportRecord, importRecord }
