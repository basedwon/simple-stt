// lib/core/workspace-editing.js

import { recordProposal, recordExposure, recordMutation,
  reverseAutoApplication, reverseCorrection, supersedeProposal } from
  '../corrections/ledger.js'
import { speechChange, speechDeletion, textEditRange, words } from
  '../corrections/features.js'
import { EDIT_DELAY, clampSelection, sameSnapshot } from './edits.js'
import { boundUndo, retireDraftHistory } from './history.js'
import { appendWithBoundary, visibleText } from './transcript.js'
import { snapshot, restore } from './workspace-state.js'

const REPLACEMENT_IDLE = 15000
const LEARNING_SPAN_LIMIT = 200
const KEYBOARD_INPUT = [
  'insertText', 'insertReplacementText', 'deleteContent',
  'deleteContentBackward',
  'deleteContentForward', 'deleteWordBackward', 'deleteWordForward',
]

function createWorkspaceEditing({
  state, projection, now, schedule, cancel, emit, log,
  markSealed, finalDuplicate, drainDeferredSpeech,
}) {
  let editTimer = null
  let pendingEdit = null
  let attributableEdit = false
  let deletion = null
  let learningSpans = []
  let learningBase = null
  let pendingSpeech = []

  function pushUndo(before) {
    const prior = snapshot(state)
    if (sameSnapshot(before, prior)) return false
    state.undoStack = boundUndo([...state.undoStack, before])
    state.redoStack = []
    return true
  }

  function clearLearningSpans() {
    learningSpans = []
    learningBase = null
  }

  function retainedSpans(before) {
    // Appended speech can leave the earlier text intact. An untracked
    // replacement or a new workspace must not revive retired attribution.
    if (learningBase !== null && !before.startsWith(learningBase))
      clearLearningSpans()
    return learningSpans
  }

  function preserveLearningSpans(before, after) {
    const { start, oldEnd, newEnd } = textEditRange(before, after)
    const delta = newEnd - oldEnd
    const spans = []
    const prior = retainedSpans(before)
    const owned = new Set(state.segments)
    const retired = state.interimText ? [] : pendingSpeech
    for (const segment of [...prior, ...owned, ...retired]) {
      // Do not preserve automatic applications or unowned speech. Keep
      // only complete words that were not touched by the edit.
      if (!segment.provider || segment.recognitionSource !== 'recognition' ||
          segment.autoApplications?.length ||
          before.slice(segment.start, segment.end) !== segment.text) continue
      const touched = segment.start < oldEnd && segment.end > start
      if (owned.has(segment) && !touched) continue
      const tokens = words(segment.text)
      for (const [side, shift] of [
        [tokens.filter(word => segment.start + word.end <= start), 0],
        [tokens.filter(word => segment.start + word.start >= oldEnd), delta],
      ]) {
        if (!side.length) continue
        const first = side[0].start
        const last = side.at(-1).end
        spans.push({
          id: segment.id, provider: segment.provider,
          recognitionSource: segment.recognitionSource,
          providerText: segment.providerText || segment.rawText || segment.text,
          refinementSequence: segment.refinementSequence,
          text: segment.text.slice(first, last),
          start: segment.start + first + shift,
          end: segment.start + last + shift,
        })
      }
    }
    learningSpans = spans.slice(-LEARNING_SPAN_LIMIT)
    learningBase = learningSpans.length ? after : null
  }

  function interimSpan() {
    const source = state.interimSource
    const text = state.interimText.trim()
    // Only the actual raw recognized words are eligible for learning.
    // Interim display transformations (e.g. spoken commands) are excluded.
    if (!text || !source.provider || source.source !== 'recognition' ||
        typeof source.rawText !== 'string' || source.rawText.trim() !== text)
      return []
    const end = appendWithBoundary(state.committedText, text).length
    return [{
      id: [source.provider, source.sessionId, source.id].join('\u001f') + ':0',
      provider: source.provider, recognitionSource: 'recognition',
      providerText: source.rawText, refinementSequence: source.sequence || 0,
      text, start: end - text.length, end,
    }]
  }

  function correctionEvidence(before, after, selection) {
    const previous = deletion
    deletion = null
    if (!attributableEdit || !state.corrections.enabled) return null
    // The edit debounce can seal a deletion before its replacement arrives.
    // The next trusted keyboard edit must touch the same word range.
    const change = textEditRange(before, after)
    const continuation = previous && now() <= previous.expires &&
      before.startsWith(previous.after) &&
      (previous.after === before || Boolean(previous.after.trim())) &&
      change.start >= Math.min(previous.sourceStart, previous.anchor) &&
      change.oldEnd <= previous.currentEnd &&
      (!previous.proposalId || state.corrections.entries.some(item =>
        item.id === previous.proposalId && !item.resolution))
    const suffix = continuation ? before.slice(previous.after.length) : ''
    // A new phrase may supply the boundary space removed by the selection.
    // Restore that boundary once, not twice, in the original evidence.
    const original = continuation
      ? (/\s$/.test(previous.original) && /^\s/.test(suffix) &&
        !/\s$/.test(previous.after)
        ? previous.original.trimEnd() + suffix : previous.original + suffix)
      : before
    const segments = continuation ? [previous.segment] :
      [...state.segments, ...pendingSpeech, ...retainedSpans(before)]
    const removed = speechDeletion(original, after, segments)
    const candidate = speechChange(original, after, segments)
    const selected = candidate && selection &&
      selection.selectionStart <= candidate.start &&
      selection.selectionEnd >= candidate.end &&
      selection.selectionEnd > selection.selectionStart
    if (selected) candidate.replacementAfterDeletion = true
    if (continuation && previous.proposalId && (candidate || removed))
      supersedeProposal(state.corrections, previous.proposalId)
    const retyped = continuation && previous.fullyDeleted &&
      change.newEnd > change.start && candidate
    if (removed && !retyped && !selected) {
      deletion = { ...removed, original, after,
        currentEnd: Math.max(removed.anchor,
          removed.sourceEnd + after.length - original.length),
        expires: now() + REPLACEMENT_IDLE }
      return null
    } else if (continuation && candidate) {
      // If the user pauses mid-replacement, subsequent typing in this
      // range updates the proposal instead of accumulating partial words.
      deletion = { ...previous, original, after, proposalId: null,
        currentEnd: candidate.start + candidate.replacement.length,
        expires: now() + REPLACEMENT_IDLE }
      if (previous.fullyDeleted) candidate.replacementAfterDeletion = true
    } else if (candidate && selected) {
      // A direct selection replacement can be typed in several bursts.
      // Preserve the original recognized range until the edit is resolved.
      const segment = segments.find(item =>
        item.start <= candidate.start && item.end >= candidate.end)
      deletion = { segment, sourceStart: candidate.start,
        sourceEnd: candidate.end, anchor: change.start, original, after,
        currentEnd: candidate.start + candidate.replacement.length,
        fullyDeleted: true, expires: now() + REPLACEMENT_IDLE }
    }
    return candidate
  }

  function sealEdit(reason = 'edit') {
    if (editTimer !== null) cancel(editTimer)
    editTimer = null
    if (reason === 'hydrate') {
      deletion = null
      clearLearningSpans()
    }
    if (!pendingEdit) return false
    const before = pendingEdit
    pendingEdit = null
    state.editPending = false
    const after = snapshot(state)
    if (sameSnapshot(before, after)) {
      pendingSpeech = []
      attributableEdit = false
      return false
    }
    if (visibleFrom(before) && !visibleFrom(after)) {
      reason = 'clear'
      retireDraftHistory(state)
    }
    pushUndo(before)
    const delta = speechChange(visibleFrom(before), visibleText(state),
      state.segments, { allowAutomatic: true })
    const candidate = correctionEvidence(visibleFrom(before),
      visibleText(state), before)
    if (attributableEdit && reason !== 'hydrate')
      preserveLearningSpans(visibleFrom(before), visibleText(state))
    else clearLearningSpans()
    attributableEdit = false
    pendingSpeech = []
    const segment = delta && state.segments.slice().reverse().find(item =>
      item.id === delta.segmentId)
    const automatic = segment?.autoApplications?.find(item =>
      item.start === delta.start && item.end === delta.end &&
      item.replacement.toLowerCase() === String(delta.source).toLowerCase() &&
      item.source.toLowerCase() === String(delta.replacement).toLowerCase())
    const reversed = Boolean(automatic)
    if (!candidate) recordMutation(state.corrections, candidate, now)
    const correction = reversed
      ? null
      : recordProposal(state.corrections, candidate && {
        ...candidate, workspaceRevision: state.revision,
      }, now)
    if (correction) {
      before.proposalId = correction.id
      if (deletion) deletion.proposalId = correction.id
    }
    if (reason === 'hydrate') deletion = null
    if (automatic) reverseAutoApplication(state.corrections, automatic.id, now)
    rebaseSegments(visibleFrom(before), visibleText(state), true)
    recordUnchangedExposures()
    log(reason, visibleText(state), {
      before,
      correctionId: correction?.id || '',
    })
    emit(reason)
    return true
  }

  function visibleFrom(value) {
    return value.interimText
      ? appendWithBoundary(value.committedText, value.interimText) +
        value.pendingText
      : value.committedText + value.pendingText
  }

  function recordUnchangedExposures(range = {}) {
    const current = words(visibleText(state))
    const rangeStart = Number.isFinite(range.start) ? range.start : 0
    const rangeEnd = Number.isFinite(range.end) ? range.end : Infinity
    for (const segment of state.segments) {
      for (const word of words(segment.text)) {
        const start = segment.start + word.start
        const end = segment.start + word.end
        if (start < rangeStart || end > rangeEnd) continue
        if (segment.autoApplications?.some(item => start < item.end &&
          end > item.start)) continue
        const index = current.findIndex(item => item.start === start &&
          item.text.toLowerCase() === word.text.toLowerCase())
        if (index < 0) continue
        const before = current[index - 1]?.text || ''
        const after = current[index + 1]?.text || ''
        for (const rule of state.corrections.rules) {
          if (rule.source.toLowerCase() !== word.text.toLowerCase() ||
            rule.before.toLowerCase() !== before.toLowerCase() ||
            rule.after.toLowerCase() !== after.toLowerCase()) continue
          recordExposure(state.corrections, {
            source: word.text,
            replacement: rule.replacement,
            provider: segment.provider || '',
            segmentId: segment.id,
            before,
            after,
          }, now)
        }
      }
    }
  }

  function rebaseSegments(before, after, preserveDeletion = false) {
    if (!preserveDeletion) {
      deletion = null
      clearLearningSpans()
    }
    const oldText = String(before || '')
    const newText = String(after || '')
    const { start, oldEnd, newEnd } = textEditRange(oldText, newText)
    const delta = newEnd - oldEnd
    state.segments = state.segments.flatMap(segment => {
      if (segment.end <= start) return [segment]
      if (segment.start < oldEnd) return []
      return [{
        ...segment,
        start: segment.start + delta,
        end: segment.end + delta,
        autoApplications: Array.isArray(segment.autoApplications)
          ? segment.autoApplications.map(item => ({
            ...item,
            start: item.start + delta,
            end: item.end + delta,
          })) : [],
      }]
    })
  }

  function setSelection(selection = {}) {
    const next = clampSelection(visibleText(state), selection.selectionStart,
      selection.selectionEnd)
    state.selectionStart = next.selectionStart
    state.selectionEnd = next.selectionEnd
    projection.changed('selection')
  }

  function setComposing(value) {
    const wasComposing = state.composing
    state.composing = Boolean(value)
    projection.changed('selection')
    if (state.composing || wasComposing) {
      attributableEdit = false
      deletion = null
    }
    if (wasComposing && !state.composing) drainDeferredSpeech()
    return wasComposing !== state.composing
  }

  function edit(text, options = {}) {
    if (state.disposed) return false
    const wasComposing = state.composing
    state.composing = Boolean(options.composing)
    if (state.composing || wasComposing) {
      attributableEdit = false
      deletion = null
    }
    const next = String(text || '')
    const beforeVisible = visibleText(state)
    if (!next && beforeVisible && !state.composing) sealEdit()
    if (next === beforeVisible) {
      setSelection(options)
      if (!state.composing && pendingEdit && editTimer === null) {
        editTimer = schedule(() => sealEdit(), EDIT_DELAY)
      }
      if (wasComposing && !state.composing) drainDeferredSpeech()
      return false
    }
    const attributable = options.origin === 'keyboard' &&
      KEYBOARD_INPUT.includes(options.inputType) &&
      !options.composing && !wasComposing
    if (!pendingEdit) {
      attributableEdit = attributable
      pendingEdit = snapshot(state)
      if (attributable && Number.isInteger(options.beforeStart) &&
          Number.isInteger(options.beforeEnd)) {
        pendingEdit.selectionStart = options.beforeStart
        pendingEdit.selectionEnd = options.beforeEnd
      }
      pendingSpeech = attributable ? interimSpan() : []
      state.redoStack = []
      state.editPending = true
    }
    attributableEdit = attributableEdit && attributable
    const interimBase = state.interimText
      ? appendWithBoundary(state.committedText, state.interimText)
      : ''
    const unmodifiedTail = state.interimText
      ? state.interimText + state.pendingText : ''
    const prefix = unmodifiedTail && next.endsWith(unmodifiedTail)
      ? next.slice(0, -unmodifiedTail.length) : null
    if (interimBase && next.startsWith(interimBase)) {
      state.pendingText = next.slice(interimBase.length)
    } else if (prefix !== null && appendWithBoundary(prefix,
      state.interimText) + state.pendingText === next) {
      // Editing earlier committed text must not retire an untouched interim:
      // its later final still owns the remaining words, not the manual range.
      state.committedText = prefix
    } else {
      state.committedText = next
      if (state.interimText) {
        markSealed(state.interimText)
        // A manual replacement retires provisional updates as well as the
        // one-shot final. Keep that identified phrase in bounded custody.
        if (state.interimSource.id) {
          finalDuplicate({ ...state.interimSource, text: state.interimText })
        }
      }
      state.interimText = ''
      state.interimSource = {}
      state.pendingText = ''
    }
    setSelection(options)
    if (editTimer !== null) cancel(editTimer)
    if (!state.composing && next)
      editTimer = schedule(() => sealEdit(), EDIT_DELAY)
    emit('edit-input')
    if (!next && !state.composing) sealEdit('clear')
    if (wasComposing && !state.composing) drainDeferredSpeech()
    return true
  }

  function flushEdit() {
    return sealEdit()
  }

  function insertAside(text) {
    sealEdit()
    deletion = null
    clearLearningSpans()
    const value = String(text || '').trim()
    if (!value) return false
    const before = snapshot(state)
    const current = visibleText(state)
    const at = clampSelection(current, state.selectionStart,
      state.selectionEnd)
    const aside = `[start aside] ${value} [end aside]`
    const left = current.slice(0, at.selectionStart)
    const right = current.slice(at.selectionEnd)
    const suffix = right && !/\s$/.test(aside) && !/^\s/.test(right) ? ' ' : ''
    const next = left + aside + suffix + right
    state.committedText = next
    state.interimText = ''
    state.interimSource = {}
    state.pendingText = ''
    setSelection({ selectionStart: at.selectionStart + aside.length })
    pushUndo(before)
    log('insert aside', aside, { before })
    emit('insert-aside')
    return true
  }

  function restoreOperation(item) {
    if (!item?.before || typeof item.before !== 'object') return false
    sealEdit()
    deletion = null
    clearLearningSpans()
    const before = snapshot(state)
    restore(state, item.before)
    state.segments = []
    pushUndo(before)
    log('restore', item.preview || item.action || '', {
      before,
      restoredOperationId: item.id || '',
    })
    emit('restore')
    return true
  }

  function restoreSent(item) {
    const text = String(item?.text || '').trim()
    if (!text) return false
    sealEdit()
    deletion = null
    clearLearningSpans()
    const before = snapshot(state)
    const current = visibleText(state)
    if (state.interimText) markSealed(state.interimText)
    state.committedText = appendWithBoundary(current, text)
    state.interimText = ''
    state.interimSource = {}
    state.pendingText = ''
    setSelection({ selectionStart: state.committedText.length })
    pushUndo(before)
    log('restore sent', text, {
      before,
      sentId: item.id || '',
      provenance: 'sent',
    })
    emit('restore-sent')
    return true
  }

  function reverseRemovedAutomatic(before, after) {
    for (const segment of state.segments) {
      const applications = segment.autoApplications || (segment.autoCorrectionId
        ? [{
          id: segment.autoCorrectionId,
          replacement: segment.text,
          start: segment.start,
          end: segment.end,
        }] : [])
      for (const application of applications) {
        const wasVisible = before.slice(application.start, application.end) ===
          application.replacement
        const remains = after.slice(application.start, application.end) ===
          application.replacement
        if (wasVisible && !remains) {
          reverseAutoApplication(state.corrections, application.id, now)
        }
      }
    }
  }

  function undo() {
    sealEdit()
    deletion = null
    clearLearningSpans()
    const prior = state.undoStack.pop()
    if (!prior) return false
    const before = snapshot(state)
    state.redoStack = boundUndo([...state.redoStack, before])
    restore(state, prior)
    if (prior.proposalId) {
      const proposal = state.corrections.entries.find(item =>
        item.id === prior.proposalId)
      if (proposal?.correctionId)
        reverseCorrection(state.corrections, proposal.correctionId, now)
      if (proposal && !proposal.resolution) proposal.resolution = 'undone'
    }
    if (prior.correctionId) {
      reverseCorrection(state.corrections, prior.correctionId, now)
    }
    reverseRemovedAutomatic(visibleFrom(before), visibleText(state))
    state.segments = []
    log('undo', visibleText(state), { before })
    emit('undo')
    return true
  }

  function redo() {
    sealEdit()
    deletion = null
    clearLearningSpans()
    const next = state.redoStack.pop()
    if (!next) return false
    const before = snapshot(state)
    state.undoStack = boundUndo([...state.undoStack, before])
    restore(state, next)
    state.segments = []
    log('redo', visibleText(state), { before })
    emit('redo')
    return true
  }

  function dispose() {
    if (editTimer !== null) cancel(editTimer)
    editTimer = null
    pendingEdit = null
    deletion = null
    clearLearningSpans()
  }

  return {
    pushUndo, sealEdit, recordUnchangedExposures, rebaseSegments, setSelection,
    setComposing, edit, flushEdit, insertAside, restoreOperation, restoreSent,
    undo, redo, dispose,
  }
}

export { createWorkspaceEditing }
