// lib/core/workspace-speech.js

import { recordAutoApplication, reverseAutoApplication } from '../corrections/ledger.js'
import { lastWord } from '../corrections/features.js'
import { matchVocabulary } from '../corrections/matcher.js'
import { pushBounded } from './history.js'
import { displaySpeech, parseCommands } from './commands.js'
import { appendWithBoundary, visibleText } from './transcript.js'
import { snapshot } from './workspace-state.js'

const FINAL_LIMIT = 300

function commandParts(event, commands) {
  const { text, fragments } = event
  if (!fragments) return parseCommands(text, commands)
  // Parse on each side of a removed marker, then reunite adjacent text
  // so it still behaves as one phrase for corrections, undo and history.
  const result = []
  for (const fragment of fragments) {
    for (const part of parseCommands(fragment, commands)) {
      const last = result.at(-1)
      if (part.type === 'text' && last?.type === 'text')
        last.text = appendWithBoundary(last.text, part.text)
      else result.push(part)
    }
  }
  return result
}

function createWorkspaceSpeech({
  state, projection, now, sealEdit, pushUndo, setSelection, log, emit,
  transfer, transferSpeechCommand, clearDraft, speechTrailingSpace = false,
}) {
  let speechTail = Promise.resolve()
  let speechPending = false
  const deferredSpeech = []

  function sentPhrase(source) {
    return source?.id && state.sealedFinals.find(entry => entry.sent &&
      entry.id === source.id && entry.provider === (source.provider || '') &&
      entry.sessionId === (source.sessionId || ''))
  }

  function markSealed(text, source = state.interimSource, detail = {}) {
    const value = String(text || '').trim()
    if (!value) return
    const sent = detail.sent && sentPhrase(source)
    if (sent) {
      sent.text = appendWithBoundary(sent.text, value)
      return
    }
    state.sealedFinals = pushBounded(state.sealedFinals, {
      text: value,
      provider: String(source?.provider || ''),
      sessionId: String(source?.sessionId || ''),
      id: String(source?.id || ''),
      ...detail,
    }, 20)
  }

  function consumeSealed(item) {
    const text = String(item.text || '').trim()
    const index = state.sealedFinals.findIndex(entry =>
      (!entry.provider || entry.provider === String(item.provider || '')) &&
      (!entry.sessionId || entry.sessionId === String(item.sessionId || '')) &&
      (entry.id && item.id
        ? entry.id === item.id
        : entry.text === text || text.startsWith(`${entry.text} `)))
    if (index < 0) return null
    const retained = state.sealedFinals[index]
    if (retained.segmentId) {
      const identified = Boolean(retained.id && item.id)
      if (!identified) {
        // Text overlap alone cannot bind future distinct utterances. Consume
        // the fallback once and protect new speech after a human edit.
        sealEdit()
        state.sealedFinals = state.sealedFinals.filter(entry =>
          entry !== retained)
        const owned = state.segments.some(segment =>
          segment.id === retained.segmentId)
        if (!owned) return null
      }
      return {
        complete: true, text: '', segmentId: retained.segmentId, identified,
      }
    }
    const sealed = state.sealedFinals.splice(index, 1)[0]
    // An ID identifies an utterance, not a frozen transcript. A final
    // can still extend the provisional words that have already been sent.
    if (!text.startsWith(`${sealed.text} `)) {
      // A revised final cannot undo a delivery. Keep it for review without
      // executing newly recognized commands or sending a second time.
      if (sealed.sent && text && text !== sealed.text)
        return { complete: false, text, literal: true }
      return { complete: true, text: '' }
    }
    return { complete: false, text: text.slice(sealed.text.length).trim() }
  }

  function drainDeferredSpeech() {
    const deferred = deferredSpeech.splice(0)
    for (const item of deferred) {
      if (item.type === 'interim') setInterim(item.text, item.source)
      else if (item.type === 'refinement') refine(item.event)
      else if (item.type === 'interim-commit') {
        commitInterim({ literal: item.literal })
      } else append(item.event)
    }
  }

  function finalDuplicate(item) {
    const id = String(item.id || '')
    const finalId = id && [item.provider || '', item.sessionId || '', id]
      .join('\u001f')
    if (finalId && state.seenFinals.includes(finalId)) return true
    const text = String(item.text || '').trim()
    const stamp = now()
    if (!id) {
      const duplicate = state.recentFinals.find(entry => entry.text === text &&
        entry.provider === String(item.provider || '') && stamp - entry.at < 900)
      if (duplicate) return true
      state.recentFinals = pushBounded(state.recentFinals, {
        text, provider: String(item.provider || ''), at: stamp,
      }, 20)
    } else {
      state.seenFinals = pushBounded(state.seenFinals, finalId, FINAL_LIMIT)
    }
    return false
  }

  function automaticText(rawText, priorText) {
    const previous = lastWord(priorText)
    return matchVocabulary(state.corrections, rawText, {
      priorWords: previous ? [previous] : [],
    })
  }

  function appendText(item, segmentId) {
    const rawText = String(item.text || '').trim()
    if (!rawText) return false
    sealEdit()
    const before = snapshot(state)
    const corrected = automaticText(rawText, state.committedText)
    const startBase = state.committedText
    const committed = appendWithBoundary(startBase, corrected.text)
    const start = committed.length - corrected.text.length
    const applications = corrected.applications.map(application => {
      const entry = recordAutoApplication(state.corrections, {
        ...application, provider: String(item.provider || ''),
        segmentId, recognizedOriginal: rawText,
        workspaceRevision: state.revision,
      }, now)
      return {
        ...application,
        id: entry?.id || '',
        start: start + application.start,
        end: start + application.end,
      }
    })
    const suffix = state.pendingText || (speechTrailingSpace ? ' ' : '')
    state.committedText = committed + suffix
    state.interimText = ''
    state.interimSource = {}
    state.pendingText = ''
    state.segments = pushBounded(state.segments, {
      id: segmentId,
      text: corrected.text,
      rawText,
      providerText: String(item.providerText || rawText),
      autoCorrectionId: applications.length === 1 ? applications[0].id : '',
      autoApplications: applications,
      suggestions: corrected.suggestions,
      provider: String(item.provider || ''),
      recognitionSource: String(item.source || 'recognition'),
      refinable: item.refinable !== false,
      sourceSequence: Number(item.sequence || 0),
      refinementSequence: Number(item.sequence || 0),
      start,
      end: start + corrected.text.length,
      at: now(),
    }, 200)
    pushUndo(before)
    log('final', corrected.text, {
      before,
      provider: item.provider || '',
      id: segmentId,
      rawText,
      automatic: applications.length > 0,
      applications: applications.map(item => ({
        id: item.id,
        provenance: item.provenance,
        revision: item.revision,
      })),
    })
    emit('final', { id: segmentId, retained: {
      id: segmentId, kind: 'dictation', text: corrected.text,
      at: new Date(now()).toISOString(), source: 'final',
      provider: String(item.provider || ''),
      sessionId: String(item.sessionId || ''),
    } })
    return true
  }

  function setInterim(text, source = {}) {
    if (state.disposed) return false
    if (state.composing) {
      deferredSpeech.push({ type: 'interim', text, source })
      return false
    }
    // Seal a human edit before a new interim can contaminate its text diff.
    if (state.editPending && String(text || '') !== state.interimSource.rawText)
      sealEdit()
    let rawText = String(text || '')
    const sent = sentPhrase(source)
    if (sent && (rawText === sent.text || rawText.startsWith(sent.text + ' ')))
      rawText = rawText.slice(sent.text.length).trim()
    const next = source.fragments && source.fragments.join(' ') === rawText
      ? source.fragments.map(part => displaySpeech(part, state.commands))
        .filter(Boolean).join(' ')
      : displaySpeech(rawText, state.commands)
    const previousRaw = state.interimSource.rawText
    const origin = {
      provider: String(source.provider || state.interimSource.provider || ''),
      sessionId: String(source.sessionId ||
        state.interimSource.sessionId || ''),
      id: String(source.id || ''),
      source: String(source.source || 'recognition'),
      sequence: Number(source.sequence || 0),
      rawText,
    }
    const finalId = origin.id && [origin.provider, origin.sessionId, origin.id]
      .join('\u001f')
    // A retained/final phrase already owns committed text. Late provisional
    // updates cannot create a second visible copy of that phrase.
    if (finalId && state.seenFinals.includes(finalId)) {
      const current = state.interimSource
      // A final may clear its own interim, never a newer phrase's words.
      if (rawText.trim() || current.id !== origin.id ||
          current.provider !== origin.provider ||
          current.sessionId !== origin.sessionId) return false
    }
    state.interimSource = origin
    projection.changed('interim')
    if (state.interimText === next && previousRaw === rawText) return false
    if (speechTrailingSpace) {
      if (next && !state.pendingText) state.pendingText = ' '
      else if (!next && state.pendingText === ' ') state.pendingText = ''
    }
    state.interimText = next
    emit('interim')
    return true
  }

  function commitInterim(options = {}) {
    if (state.disposed) return false
    if (state.composing) {
      deferredSpeech.push({ type: 'interim-commit', literal: options.literal })
      return false
    }
    const interim = options.literal &&
      typeof state.interimSource.rawText === 'string' ?
      state.interimSource.rawText : state.interimText
    if (!interim.trim()) return false
    sealEdit()
    const before = snapshot(state)
    const source = { ...state.interimSource }
    const text = interim.trim()
    const committed = appendWithBoundary(state.committedText, text)
    const start = committed.length - text.length
    const phraseId = source.id || 'interim-' + now() + '-' + state.revision
    const id = [source.provider || '', source.sessionId || '', phraseId]
      .join('\u001f') + ':0'
    const at = now()
    if (options.literal) {
      state.segments = pushBounded(state.segments, {
        id, text, rawText: text, providerText: source.rawText || text,
        retainedRawText: source.rawText || text,
        provider: source.provider || '', sessionId: source.sessionId || '',
        phraseId: source.id || '',
        recognitionSource: source.source || 'recognition',
        retained: true, literal: true, refinable: true,
        sourceSequence: Number(source.sequence || 0),
        refinementSequence: Number(source.sequence || 0),
        autoCorrectionId: '', autoApplications: [], suggestions: [],
        start, end: start + text.length, at,
      }, 200)
      // Keep a phrase tombstone after an edit/undo removes its owned span.
      if (source.id) finalDuplicate({ ...source, text })
    }
    markSealed(interim, source, options.literal ? { segmentId: id } : {})
    const suffix = state.pendingText || (speechTrailingSpace ? ' ' : '')
    state.committedText = committed + suffix
    state.interimText = ''
    state.interimSource = {}
    state.pendingText = ''
    pushUndo(before)
    log('interim commit', text, { before, rawText: source.rawText || text,
      provider: source.provider || '', sessionId: source.sessionId || '',
      phraseId: source.id || '', ...(options.literal ? { id } : {}),
    })
    emit('interim-commit', options.literal ? { id, retained: {
      id, kind: 'dictation', text, rawText: source.rawText || text,
      at: new Date(at).toISOString(), source: 'interim', retained: true,
      literal: true, provider: source.provider || '',
      sessionId: source.sessionId || '', phraseId: source.id || '',
    } } : {})
    return true
  }

  function paragraphInternal(action = 'paragraph') {
    sealEdit()
    const text = visibleText(state).replace(/\s+$/, '')
    if (!text) return false
    const before = snapshot(state)
    if (state.interimText) markSealed(state.interimText)
    state.committedText = `${text}\n\n`
    state.interimText = ''
    state.interimSource = {}
    state.pendingText = ''
    setSelection({ selectionStart: state.committedText.length })
    pushUndo(before)
    log(action, '', { before })
    emit(action)
    return true
  }

  function appendParts(event, parts) {
    const baseId = [event.provider || '', event.sessionId || '', event.id ||
      `final-${now()}`].join('\u001f')
    let segment = 0
    let changed = false
    for (const part of parts) {
      if (part.type === 'paragraph') changed = paragraphInternal('command') || changed
      else if (part.type === 'flush') transfer({ all: false }).catch(() => {})
      else {
        changed = appendText({ ...event, text: part.text,
          refinable: parts.length === 1 && !event.providerText,
        }, `${baseId}:${segment}`) || changed
        segment += 1
      }
    }
    return changed
  }

  async function appendCommandParts(event, parts) {
    const baseId = [event.provider || '', event.sessionId || '', event.id ||
      `final-${now()}`].join('\u001f')
    let segment = 0
    let changed = false
    for (const part of parts) {
      if (part.type === 'paragraph') changed = paragraphInternal('command') || changed
      else if (part.type === 'flush' || part.type === 'send')
        await transferSpeechCommand(part.type === 'send')
      else if (part.type === 'clear') clearDraft()
      else if (part.type === 'live') emit('command-live')
      else {
        changed = appendText({ ...event, text: part.text,
          refinable: parts.length === 1 && !event.providerText,
        }, `${baseId}:${segment}`) || changed
        segment += 1
      }
    }
    return changed
  }

  function queueSpeech(event, parts) {
    const run = () => appendCommandParts(event, parts)
    const task = speechPending ? speechTail.then(run) : run()
    const tail = Promise.resolve(task).catch(() => {})
    speechPending = true
    speechTail = tail
    tail.finally(() => {
      if (speechTail === tail) speechPending = false
    })
  }

  function append(item) {
    const event = typeof item === 'string' ? { text: item } : item || {}
    const text = String(event.text || '')
    if (event.type === 'interim') return setInterim(text, event)
    if (state.composing) {
      deferredSpeech.push({ type: 'final', event })
      return false
    }
    projection.changed('interim')
    const sealed = consumeSealed(event)
    const baseId = event.id && [event.provider || '', event.sessionId || '',
      event.id].join('\u001f') + ':0'
    const retained = state.segments.find(segment => segment.retained &&
      segment.id === baseId)
    if (sealed?.segmentId || retained) {
      const value = sealed && !sealed.segmentId ? sealed.text : text
      const changed = refineSegment({ ...event, text: value },
        sealed?.segmentId || retained.id)
      if (sealed && !sealed.identified) finalDuplicate(event)
      return changed
    }
    if (sealed?.complete) {
      finalDuplicate(event)
      if (event.id) setInterim('', event)
      return false
    }
    const finalEvent = sealed ? {
      ...event,
      text: sealed.text,
      providerText: text,
      // Never reconstruct a command from a clipped, split utterance.
      literal: event.literal || sealed.literal || Boolean(event.fragments),
    } : event
    if (finalDuplicate(finalEvent)) return false
    const source = state.interimSource
    // A final must never let its own unconsumed interim become command text.
    if (state.interimText && source?.id && source.id === finalEvent.id &&
        source.provider === String(finalEvent.provider || '') &&
        source.sessionId === String(finalEvent.sessionId || '')) {
      setInterim('', finalEvent)
    }
    const parts = finalEvent.literal
      ? [{ type: 'text', text: String(finalEvent.text || '') }]
      : commandParts(finalEvent, state.commands)
    if (speechPending || parts.some(part => ['flush', 'send', 'clear', 'live'].includes(part.type))) {
      queueSpeech(finalEvent, parts)
      return true
    }
    return appendParts(finalEvent, parts)
  }

  function appendFileTranscript(text, { provider = 'whistle', id } = {}) {
    if (state.disposed || state.composing || state.interimText) return false
    const value = String(text || '').trim()
    if (!value) return false
    // Files are plain transcribed text, never spoken commands. Reuse the
    // existing corrections, undo, segments and persistence owners.
    const key = String(id || 'file-' + now()).slice(0, 128)
    return appendText({ text: value, provider, source: 'audio-file',
      refinable: false }, 'audio-file:' + key)
  }

  function refine(item) {
    const event = typeof item === 'string' ? { text: item } : item || {}
    if (state.disposed || !event.id || typeof event.text !== 'string') {
      return false
    }
    if (state.composing) {
      deferredSpeech.push({ type: 'refinement', event })
      return false
    }
    const baseId = [event.provider || '', event.sessionId || '', event.id]
      .join('\u001f')
    return refineSegment(event, baseId + ':0')
  }

  function refineSegment(event, id) {
    // Settle edits before locating the target, so changed speech is retired.
    sealEdit()
    const matches = state.segments.filter(segment => segment.id === id)
    if (matches.length !== 1) return false
    const segment = matches[0]
    const next = event.text.trim()
    const sequence = Number(event.sequence || 0)
    if (!next || segment.refinable === false || segment.autoCorrectionId ||
        segment.autoApplications?.length ||
        (!segment.literal && parseCommands(next, state.commands)
          .some(part => part.type !== 'text')) ||
        segment.rawText === next || (sequence &&
        sequence <= Number(segment.refinementSequence || 0))) {
      return false
    }
    if (segment.end > state.committedText.length ||
        state.committedText.slice(segment.start, segment.end) !==
          segment.text) {
      return false
    }
    const before = snapshot(state)
    const corrected = automaticText(next,
      state.committedText.slice(0, segment.start))
    const applications = corrected.applications.map(application => {
      const entry = recordAutoApplication(state.corrections, {
        ...application, provider: String(event.provider || ''),
        segmentId: segment.id, recognizedOriginal: next,
        workspaceRevision: state.revision,
      }, now)
      return {
        ...application, id: entry?.id || '',
        start: segment.start + application.start,
        end: segment.start + application.end,
      }
    })
    const delta = corrected.text.length - segment.text.length
    state.committedText = state.committedText.slice(0, segment.start) +
      corrected.text +
      state.committedText.slice(segment.end)
    for (const key of ['selectionStart', 'selectionEnd']) {
      if (state[key] >= segment.end) state[key] += delta
      else if (state[key] > segment.start) {
        state[key] = segment.start + Math.min(state[key] - segment.start,
          corrected.text.length)
      }
    }
    state.segments = state.segments.map(entry => {
      if (entry === segment) return {
        ...entry, text: corrected.text, rawText: next, providerText: next,
        autoCorrectionId: applications.length === 1 ? applications[0].id : '',
        autoApplications: applications,
        suggestions: corrected.suggestions,
        refinementSequence: sequence || Number(entry.refinementSequence || 0),
        end: entry.end + delta,
      }
      if (entry.start < segment.end) return entry
      return {
        ...entry,
        start: entry.start + delta,
        end: entry.end + delta,
        autoApplications: Array.isArray(entry.autoApplications)
          ? entry.autoApplications.map(application => ({
            ...application,
            start: application.start + delta,
            end: application.end + delta,
          })) : [],
      }
    })
    pushUndo(before)
    log('refinement', next, { before, id: segment.id,
      ...(segment.retained ? { rawText: next,
        retainedRawText: segment.retainedRawText } : {}),
    })
    emit('refinement', { id: segment.id, retained: {
      id: segment.id, kind: 'dictation', text: corrected.text,
      at: new Date(segment.at).toISOString(),
      source: segment.retained ? 'interim' : 'final',
      provider: String(event.provider || ''),
      sessionId: String(event.sessionId || ''),
      ...(segment.retained ? { retained: true, literal: segment.literal,
        rawText: segment.retainedRawText, phraseId: segment.phraseId } : {}),
    } })
    return true
  }

  function paragraph() {
    return paragraphInternal()
  }

  return {
    markSealed, finalDuplicate, drainDeferredSpeech,
    append, appendFileTranscript, refine, setInterim, commitInterim, paragraph,
    settle: () => speechTail,
  }
}

export { createWorkspaceSpeech }
