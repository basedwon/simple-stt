// lib/core/workspace.js

import { correctionSuggestion, disableRule, recordAutoApplication,
  inspectLedger, isReversed, recordDecline, reverseAutoApplication,
  reverseCorrection, resolveProposal } from '../corrections/ledger.js'
import {
  saveTerm, removeTerm, undoVocabulary, importRule, remember,
} from '../corrections/vocabulary.js'
import { addManualRule, editManualRule } from '../corrections/rules.js'
import { addOperation } from './history.js'
import { normalizeTargets, selectPreviousTarget, selectTarget } from './targets.js'
import { visibleText } from './transcript.js'
import { cloneState } from '../storage/schema.js'
import { createStateProjection } from './state-projection.js'
import {
  clone, normalizePreferences, defaultState, validateWorkspaceRecord, snapshot,
} from './workspace-state.js'
import { createWorkspaceEditing } from './workspace-editing.js'
import { createWorkspaceSpeech } from './workspace-speech.js'
import { createWorkspaceTransfer } from './workspace-transfer.js'

export { validateWorkspaceRecord }

export function createWorkspace(opts = {}) {
  const state = defaultState(opts.state ? cloneState(opts.state) : undefined)
  const projection = createStateProjection(() => state)
  const now = opts.now || Date.now
  const schedule = opts.schedule || setTimeout
  const cancel = opts.cancel || clearTimeout
  const listeners = new Set()

  function emit(type, detail = {}) {
    state.revision += 1
    projection.changed(type)
    for (const listener of listeners) listener(state, { type, ...detail })
  }

  function log(action, text, extra = {}) {
    addOperation(state, action, text, extra, now)
  }

  function addCorrectionRule(value) {
    const rule = addManualRule(state.corrections.rules, value)
    importRule(state.corrections.vocabulary, rule)
    log('correction rule', rule.source + ' → ' + rule.replacement)
    emit('correction-rule')
    return clone(rule)
  }

  function editCorrectionRule(original, value) {
    const rule = editManualRule(state.corrections.rules, original, value)
    for (const entry of state.corrections.vocabulary.entries) {
      entry.bindings = entry.bindings.filter(binding =>
        !(binding.source === original.source &&
          binding.replacement === original.replacement &&
          binding.before === (original.before || '') &&
          binding.after === (original.after || '')))
    }
    importRule(state.corrections.vocabulary, rule)
    log('correction rule', rule.source + ' → ' + rule.replacement)
    emit('correction-rule')
    return clone(rule)
  }

  function setCorrectionEnabled(value) {
    const enabled = Boolean(value)
    if (state.corrections.enabled === enabled) return false
    state.corrections.enabled = enabled
    log('correction learning', enabled ? 'enabled' : 'disabled')
    emit('correction-learning')
    return true
  }

  function updateSettings(patch = {}) {
    let changed = false
    if (patch.commands && typeof patch.commands === 'object') {
      for (const key of ['paragraph', 'flush', 'send', 'clear', 'live']) {
        if (key in patch.commands && state.commands[key] !== patch.commands[key]) {
          state.commands[key] = String(patch.commands[key] || '')
          changed = true
        }
      }
    }
    if (patch.preferences && typeof patch.preferences === 'object' &&
        !Array.isArray(patch.preferences)) {
      const preferences = normalizePreferences({
        ...state.preferences, ...patch.preferences,
      })
      if (Object.keys(preferences).some(key => key === 'shortcuts'
        ? Object.keys(preferences.shortcuts).some(action =>
          preferences.shortcuts[action] !==
          state.preferences.shortcuts?.[action])
        : preferences[key] !== state.preferences[key])) {
        state.preferences = preferences
        changed = true
      }
    }
    if ('chunkLimit' in patch) {
      const limit = Math.min(Math.max(1, Number(patch.chunkLimit) || 9999), 9999)
      if (state.chunkLimit !== limit) {
        state.chunkLimit = limit
        changed = true
      }
    }
    if (Array.isArray(patch.targets)) {
      state.targets = normalizeTargets(patch.targets)
      if (!state.targets.some(target => target.id === state.selectedTargetId)) {
        state.selectedTargetId = state.targets[0]?.id || ''
      }
      changed = true
    }
    if ('selectedTargetId' in patch && selectTarget(state,
      String(patch.selectedTargetId || ''))) changed = true
    if ('correctionEnabled' in patch && state.corrections.enabled !==
      Boolean(patch.correctionEnabled)) {
      state.corrections.enabled = Boolean(patch.correctionEnabled)
      changed = true
    }
    if (!changed) return false
    // Record only accepted settings, never discarded credentials/unknown keys.
    const accepted = {}
    for (const key of ['commands', 'preferences', 'chunkLimit', 'targets',
      'selectedTargetId']) {
      if (key in patch) accepted[key] = clone(state[key])
    }
    if ('correctionEnabled' in patch) {
      accepted.correctionEnabled = state.corrections.enabled
    }
    log('settings', '', { patch: accepted })
    emit('settings')
    return true
  }

  function selectTargetById(id) {
    const changed = selectTarget(state, id)
    if (changed) emit('target')
    return changed
  }

  function previousTarget() {
    const changed = selectPreviousTarget(state)
    if (changed) emit('target-previous')
    return changed
  }

  function setTargets(targets) {
    state.targets = normalizeTargets(targets)
    if (!state.targets.some(target => target.id === state.selectedTargetId)) {
      state.selectedTargetId = state.targets[0]?.id || ''
    }
    emit('targets')
  }

  function reverseAutoCorrection(id) {
    const entry = state.corrections.entries.find(item => item.id === id &&
      item.type === 'auto')
    if (!entry || isReversed(state.corrections, id)) {
      return { reversed: false, restored: false }
    }
    const segment = state.segments.find(item => item.autoApplications?.some(
      application => application.id === id))
    const application = segment?.autoApplications.find(item => item.id === id)
    const current = visibleText(state)
    const matches = application && application.end <= state.committedText.length &&
      current.slice(application.start, application.end) === application.replacement
    if (!matches) {
      const reversed = reverseAutoApplication(state.corrections, id, now)
      if (reversed) {
        log('reject auto correction', entry.candidate.source, {
          autoCorrectionId: id,
          restored: false,
        })
        emit('auto-correction-reverse', { id, restored: false })
      }
      return { reversed, restored: false }
    }
    const before = snapshot(state)
    const delta = application.source.length - application.replacement.length
    state.committedText = state.committedText.slice(0, application.start) +
      application.source + state.committedText.slice(application.end)
    for (const key of ['selectionStart', 'selectionEnd']) {
      if (state[key] >= application.end) state[key] += delta
      else if (state[key] > application.start) {
        state[key] = application.start + application.source.length
      }
    }
    setSelection(state)
    rebaseSegments(current, visibleText(state))
    const reversed = reverseAutoApplication(state.corrections, id, now)
    if (!reversed) return { reversed: false, restored: false }
    pushUndo(before)
    log('reverse auto correction', application.source, {
      before,
      autoCorrectionId: id,
      restored: true,
    })
    emit('auto-correction-reverse', { id, restored: true })
    return { reversed: true, restored: true }
  }

  function resolveVocabularySuggestion(segmentId, index, accept = false) {
    sealEdit()
    const segment = state.segments.find(item => item.id === segmentId)
    const suggestion = segment?.suggestions?.[index]
    const term = suggestion && state.corrections.vocabulary.entries.find(
      entry => entry.id === suggestion.vocabularyId)
    if (!suggestion || !state.corrections.enabled || !term?.enabled ||
        term.removed || term.revision !== suggestion.revision ||
        state.committedText.slice(segment.start, segment.end) !==
          segment.text) {
      return false
    }
    const candidate = {
      ...suggestion, provider: segment.provider,
      segmentId, recognizedOriginal: segment.providerText,
      workspaceRevision: state.revision,
    }
    if (!accept) {
      recordDecline(state.corrections, candidate, now)
      segment.suggestions.splice(index, 1)
      emit('suggestion-declined')
      return true
    }
    const start = segment.start + suggestion.start
    const end = segment.start + suggestion.end
    if (state.committedText.slice(start, end) !== suggestion.source) {
      return false
    }
    const before = snapshot(state)
    const entry = recordAutoApplication(state.corrections, {
      ...candidate, provenance: 'confirmed-suggestion', tier: 'confirmed',
    }, now)
    const delta = suggestion.replacement.length - suggestion.source.length
    state.committedText = state.committedText.slice(0, start) +
      suggestion.replacement + state.committedText.slice(end)
    for (const name of ['selectionStart', 'selectionEnd']) {
      if (state[name] >= end) state[name] += delta
      else if (state[name] > start) state[name] = start +
        suggestion.replacement.length
    }
    state.segments = state.segments.map(item => {
      if (item === segment) return {
        ...item,
        text: state.committedText.slice(item.start, item.end + delta),
        end: item.end + delta,
        autoApplications: [...(item.autoApplications || []).map(application =>
          application.start >= end ? {
            ...application, start: application.start + delta,
            end: application.end + delta,
          } : application), {
          ...candidate, id: entry.id,
          provenance: 'confirmed-suggestion', start,
          end: start + suggestion.replacement.length,
        }],
        suggestions: item.suggestions.filter((_, at) => at !== index)
          .map(next => next.start >= suggestion.end ? {
            ...next, start: next.start + delta, end: next.end + delta,
          } : next),
      }
      if (item.start < segment.end) return item
      return {
        ...item, start: item.start + delta, end: item.end + delta,
        autoApplications: (item.autoApplications || []).map(application => ({
          ...application, start: application.start + delta,
          end: application.end + delta,
        })),
      }
    })
    pushUndo(before)
    log('confirm suggestion', suggestion.replacement, { before, id: entry.id })
    emit('suggestion-confirmed')
    return true
  }

  function exportState() {
    return clone({ version: 1, revision: state.revision, state: {
      ...state,
      editPending: false,
      transferring: false,
      composing: false,
      disposed: false,
    } })
  }

  function hydrate(record, options = {}) {
    const incoming = record?.state || record
    const revision = Number(record?.revision ?? incoming?.revision ?? 0)
    if (!incoming || (!options.force && revision < state.revision)) return false
    const replacement = validateWorkspaceRecord(incoming)
    if (!replacement) return false
    sealEdit('hydrate')
    for (const key of Object.keys(state)) delete state[key]
    Object.assign(state, replacement)
    state.revision = Math.max(state.revision, revision)
    const checkpoint = ['undoStack', 'redoStack', 'operationLog'].some(key =>
      Array.isArray(incoming[key]) &&
      incoming[key].length !== replacement[key].length) ||
      (Array.isArray(incoming.operationLog) &&
        incoming.operationLog.filter(item => item?.before).length !==
          replacement.operationLog.filter(item => item?.before).length)
    emit('hydrate', { checkpoint })
    return true
  }

  function subscribe(listener) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  function dispose() {
    editing.dispose()
    state.disposed = true
    listeners.clear()
  }

  const editing = createWorkspaceEditing({
    state, projection, now, schedule, cancel, emit, log,
    markSealed: (...args) => speech.markSealed(...args),
    finalDuplicate: item => speech.finalDuplicate(item),
    drainDeferredSpeech: () => speech.drainDeferredSpeech(),
  })
  const {
    pushUndo, sealEdit, recordUnchangedExposures, rebaseSegments,
    setSelection, setComposing, edit, flushEdit, insertAside,
    restoreOperation, restoreSent, undo, redo,
  } = editing
  const transfers = createWorkspaceTransfer({
    state, now, defaultDeliver: opts.deliver, sealEdit, log, emit, pushUndo,
    resolveTarget: opts.resolveTarget, canTransfer: opts.canTransfer,
    transferTrailingSpace: opts.transferTrailingSpace,
    recordUnchangedExposures, markSealed: (...args) => speech.markSealed(...args),
    rebaseSegments,
  })
  const { transfer, transferSpeechCommand } = transfers
  const speech = createWorkspaceSpeech({
    state, projection, now, sealEdit, pushUndo, setSelection, log, emit,
    transfer, transferSpeechCommand,
    clearDraft: () => {
      edit('', { selectionStart: 0, selectionEnd: 0, composing: false })
      flushEdit()
    },
    speechTrailingSpace: opts.speechTrailingSpace,
  })
  const { append, appendFileTranscript, refine, setInterim, commitInterim,
    paragraph } = speech

  return {
    state,
    projectState: () => projection.read(),
    invalidateProjection: () => projection.changed('draft-background'),
    subscribe,
    edit,
    flushEdit,
    async settlePending() {
      await speech.settle()
      await transfers.settle()
    },
    append,
    final: append,
    appendFileTranscript,
    refine,
    setInterim,
    commitInterim,
    setComposing,
    paragraph,
    insertAside,
    restoreOperation,
    restoreSent,
    setCorrectionEnabled,
    addCorrectionRule,
    editCorrectionRule,
    saveVocabulary(value, id) {
      const entry = saveTerm(state.corrections.vocabulary, value, id)
      emit('vocabulary')
      return clone(entry)
    },
    removeVocabulary(id) {
      const changed = removeTerm(state.corrections.vocabulary, id)
      if (changed) emit('vocabulary')
      return changed
    },
    undoVocabulary() {
      const changed = undoVocabulary(state.corrections.vocabulary)
      if (changed) emit('vocabulary')
      return changed
    },
    setVocabularyBias(enabled) {
      remember(state.corrections.vocabulary)
      state.corrections.vocabulary.biasEnabled = Boolean(enabled)
      emit('vocabulary-bias')
    },
    disableLearnedVocabulary() {
      remember(state.corrections.vocabulary)
      for (const entry of state.corrections.vocabulary.entries) {
        if (entry.source === 'learned') entry.enabled = false
      }
      emit('vocabulary')
    },
    updateSettings,
    undo,
    redo,
    transfer,
    selectTarget: selectTargetById,
    selectPreviousTarget: previousTarget,
    setTargets,
    exportState,
    validateHydration: validateWorkspaceRecord,
    canHydrate: record => Boolean(validateWorkspaceRecord(record)),
    hydrate,
    dispose,
    inspectCorrections: () => clone(inspectLedger(state.corrections)),
    disableCorrection: (source, replacement, disabled, context) => {
      const changed = disableRule(state.corrections, source, replacement,
        disabled, context)
      if (changed) {
        for (const entry of state.corrections.vocabulary.entries) {
          for (const binding of entry.bindings) {
            if (String(binding.source).toLowerCase() ===
                  String(source).toLowerCase() &&
                String(binding.replacement).toLowerCase() ===
                  String(replacement).toLowerCase() &&
                ['before', 'after'].every(field =>
                  context?.[field] === undefined ||
                  String(binding[field] || '').toLowerCase() ===
                    String(context[field]).toLowerCase())) {
              binding.disabled = Boolean(disabled ?? true)
              entry.revision += 1
            }
          }
        }
        emit('correction-disable')
      }
      return changed
    },
    resetCorrections: () => {
      // Compatibility reset is reversible and never erases evidence.
      remember(state.corrections.vocabulary)
      for (const entry of state.corrections.vocabulary.entries) {
        if (entry.source === 'learned') entry.enabled = false
      }
      emit('correction-reset')
    },
    reverseCorrection: id => {
      const changed = reverseCorrection(state.corrections, id, now)
      if (changed) emit('correction-reverse')
      return changed
    },
    reverseAutoCorrection,
    resolveVocabularySuggestion,
    resolveLearningProposal(id, accept) {
      sealEdit()
      const changed = resolveProposal(state.corrections, id, accept, now)
      if (changed) emit(accept ? 'proposal-accepted' : 'proposal-dismissed')
      return changed
    },
    correctionSuggestion: candidate => correctionSuggestion(state.corrections,
      candidate),
    publish(type, detail = {}) {
      if (!state.disposed) emit(type, detail)
    },
  }
}
