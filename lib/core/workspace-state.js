// lib/core/workspace-state.js

import { createLedger } from '../corrections/ledger.js'
import { migrateVocabulary } from '../corrections/vocabulary.js'
import { normalizeTargets } from './targets.js'
import { clampSelection, editSnapshot } from './edits.js'
import { visibleText } from './transcript.js'
import { cloneState } from '../storage/schema.js'
import { normalizePreferences } from './preferences.js'
import { workingHistory } from './history.js'

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

function defaultState(value = {}) {
  if (value.version !== undefined && Number(value.version) !== 1) {
    throw new TypeError('Unsupported workspace state version')
  }
  const targets = normalizeTargets(value.targets || [])
  const corrections = createLedger(value.corrections)
  const legacyKeywords = value.preferences?.whistleKeywords
  migrateVocabulary(corrections, Array.isArray(legacyKeywords)
    ? legacyKeywords : String(legacyKeywords || '').split(/\r?\n/))
  return {
    version: 1,
    revision: Number(value.revision || 0),
    committedText: String(value.committedText || ''),
    interimText: String(value.interimText || ''),
    interimSource: value.interimSource && typeof value.interimSource === 'object'
      ? value.interimSource : {},
    pendingText: String(value.pendingText || ''),
    selectionStart: Number(value.selectionStart || 0),
    selectionEnd: Number(value.selectionEnd || 0),
    segments: Array.isArray(value.segments) ? value.segments : [],
    seenFinals: Array.isArray(value.seenFinals) ? value.seenFinals : [],
    recentFinals: Array.isArray(value.recentFinals) ? value.recentFinals : [],
    sealedFinals: Array.isArray(value.sealedFinals) ? value.sealedFinals.map(item =>
      typeof item === 'string' ? { text: item } : item) : [],
    ...workingHistory(value),
    sentLog: Array.isArray(value.sentLog) ? value.sentLog : [],
    corrections,
    targets,
    selectedTargetId: String(value.selectedTargetId || targets[0]?.id || ''),
    previousTargetId: String(value.previousTargetId || ''),
    commands: {
      paragraph: String(value.commands?.paragraph ?? 'new paragraph'),
      flush: String(value.commands?.flush ?? 'send paragraph'),
      send: String(value.commands?.send ?? (value.commands ? '' : 'send draft')),
      clear: String(value.commands?.clear ?? ''),
      live: String(value.commands?.live ?? ''),
    },
    preferences: normalizePreferences(value.preferences),
    chunkLimit: Math.min(Number(value.chunkLimit || 9999), 9999),
    editPending: false,
    transferring: false,
    composing: false,
    disposed: false,
  }
}

function validateWorkspaceRecord(record) {
  const incoming = record?.state || record
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
    return null
  }
  try {
    const value = cloneState(incoming)
    const collections = ['segments', 'recentFinals', 'undoStack', 'redoStack',
      'operationLog', 'sentLog'].map(key => value[key])
    collections.push(value.corrections?.entries, value.corrections?.rules,
      value.corrections?.learner?.examples,
      value.corrections?.vocabulary?.entries)
    for (const items of collections) {
      if (items === undefined) continue
      if (!Array.isArray(items) || items.some(item => !item ||
          typeof item !== 'object' || Array.isArray(item))) return null
    }
    for (const entry of value.corrections?.entries || []) {
      if (['positive', 'auto'].includes(entry.type) &&
          (!entry.candidate || typeof entry.candidate.source !== 'string' ||
          typeof entry.candidate.replacement !== 'string')) return null
    }
    const prepared = defaultState(value)
    cloneState(prepared)
    return prepared
  } catch {
    return null
  }
}

function snapshot(state) {
  return editSnapshot(state)
}

function restore(state, value) {
  state.committedText = String(value.committedText || '')
  state.interimText = String(value.interimText || '')
  state.interimSource = { ...(value.interimSource || {}) }
  state.pendingText = String(value.pendingText || '')
  const selection = clampSelection(visibleText(state), value.selectionStart,
    value.selectionEnd)
  state.selectionStart = selection.selectionStart
  state.selectionEnd = selection.selectionEnd
}

export {
  clone, normalizePreferences, defaultState, validateWorkspaceRecord,
  snapshot, restore,
}
