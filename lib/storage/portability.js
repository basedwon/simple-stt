// lib/storage/portability.js

import { validateRecord } from './schema.js'
import { historyRecord, sentId } from './history-records.js'
import { normalizeSearchSettings } from '../search/settings.js'

function stripEditing(value, originals) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return value
  const { undoStack, redoStack, operationLog, ...state } = value
  // Recent sends are a projection. Never back up an earlier version of an
  // edited or deleted original, including copies in older page snapshots.
  if (originals && Array.isArray(state.sentLog)) {
    state.sentLog = state.sentLog.flatMap((item, i) => {
      const original = item && originals.get(sentId(item, i))
      if (!original) return [item]
      return original.deleted ? [] : [{ ...item, id: original.id,
        text: original.text,
        preview: original.text.replace(/\s+/g, ' ').trim().slice(0, 140) }]
    })
  }
  return state
}

function portableState(value, history) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return value
  const originals = history && new Map(history.filter(item =>
    item.kind === 'sent').map(item => [item.id, item]))
  const state = stripEditing(value, originals)
  if (state.draftCollection?.entries &&
      typeof state.draftCollection.entries === 'object' &&
      !Array.isArray(state.draftCollection.entries)) {
    state.draftCollection = { ...state.draftCollection, entries:
      Object.fromEntries(Object.entries(state.draftCollection.entries)
        .map(([id, entry]) => [id, entry?.state
          ? { ...entry, state: stripEditing(entry.state, originals) } : entry])) }
  }
  if (state.corrections?.vocabulary) {
    const { history, ...vocabulary } = state.corrections.vocabulary
    state.corrections = { ...state.corrections, vocabulary }
  }
  return state
}

function exportRecord(record, history, searchSettings) {
  const packet = {
    format: 'simple-stt-export', version: history ? 2 : 1,
    workspace: validateRecord({ ...record, state: portableState(record?.state, history) }),
    ...(history && searchSettings ? { searchSettings:
      normalizeSearchSettings(searchSettings) } : {}),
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
    record.state = portableState(record.state, record.history)
    if (Object.hasOwn(packet, 'searchSettings'))
      record.searchSettings = normalizeSearchSettings(packet.searchSettings,
        { strict: true })
    if (new Set(record.history.map(item => item.id)).size !==
        record.history.length) throw new Error('Duplicate history ids')
  }
  return record
}

export { exportRecord, importRecord }
