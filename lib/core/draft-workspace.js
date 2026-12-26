// lib/core/draft-workspace.js

import { createWorkspace } from './workspace.js'
import { validateWorkspaceRecord } from './workspace-state.js'
import { draftTitle } from './draft-title.js'
import { visibleText } from './transcript.js'
import { cloneState, freezeSnapshot, workspaceId } from '../storage/schema.js'

const initialId = 'default'
const sharedFields = [
  'version', 'revision', 'corrections', 'targets', 'selectedTargetId',
  'previousTargetId', 'commands', 'preferences', 'chunkLimit', 'sentLog',
  'session', 'persistence',
]
const draftFields = [
  'committedText', 'interimText', 'interimSource', 'pendingText',
  'selectionStart', 'selectionEnd', 'segments', 'seenFinals', 'recentFinals',
  'sealedFinals', 'undoStack', 'redoStack', 'operationLog',
]
const textEvents = new Set([
  'interim', 'final', 'refinement', 'interim-commit', 'edit-input', 'edit',
  'paragraph', 'command', 'clear', 'undo', 'redo', 'restore',
  'restore-sent', 'insert-aside', 'cut', 'transfer',
])

function fields(state, names) {
  return Object.fromEntries(names.filter(key => state[key] !== undefined)
    .map(key => [key, state[key]]))
}

function viewport(value = {}) {
  return { scrollTop: Math.max(0, Number(value.scrollTop) || 0),
    following: value.following !== false }
}

function bookmark(value) {
  if (!value || !Number.isSafeInteger(value.offset) || value.offset < 0 ||
      !['paused', 'reading'].includes(value.status)) return null
  return { offset: value.offset, status: value.status,
    start: Number.isSafeInteger(value.start) && value.start >= 0 &&
      value.start <= value.offset ? value.start : value.offset,
    end: Number.isSafeInteger(value.end) && value.end >= value.offset
      ? value.end : value.offset }
}

function metadata(id, value = {}, stamp = 0) {
  return {
    id, title: String(value.title || '').trim().slice(0, 160),
    createdAt: Number.isFinite(value.createdAt) ? value.createdAt : stamp,
    updatedAt: Number.isFinite(value.updatedAt) ? value.updatedAt : stamp,
    deletedAt: Number.isFinite(value.deletedAt) ? value.deletedAt : null,
    viewport: viewport(value.viewport), reading: bookmark(value.reading),
  }
}

function titleOf(meta, engine) {
  return meta.title || (meta.id === initialId ? 'Default' :
    draftTitle(visibleText(engine.state)))
}

// The active draft keeps the legacy top-level fields. Other draft states
// are held under stable IDs in the same atomic encrypted workspace record.
// A single-draft legacy record is admitted without a destructive migration.
function validateDraftCollection(record) {
  const raw = record?.state || record
  const primary = validateWorkspaceRecord(raw)
  if (!primary) return null
  const collection = raw.draftCollection
  if (collection === undefined) return primary
  try {
    if (collection?.version !== 1 || !collection.entries ||
        Array.isArray(collection.entries) ||
        typeof collection.entries !== 'object') return null
    const activeId = workspaceId(collection.activeId)
    const entries = {}
    for (const [id, entry] of Object.entries(collection.entries)) {
      workspaceId(id)
      if (!entry || typeof entry !== 'object' || entry.id !== id)
        return null
      const meta = metadata(id, entry)
      if (id === activeId) {
        if (meta.deletedAt !== null || entry.state !== undefined) return null
        entries[id] = meta
      } else {
        const restored = validateWorkspaceRecord(entry.state)
        if (!restored) return null
        entries[id] = { ...meta, state: fields(restored, draftFields) }
      }
    }
    if (!entries[activeId]) return null
    return { ...primary, draftCollection: { version: 1, activeId, entries } }
  } catch { return null }
}

function createDraftWorkspace(opts = {}) {
  const now = opts.now || Date.now
  const listeners = new Set()
  const engines = new Map()
  const meta = new Map()
  const draftSnapshots = new Map()
  const phrases = new Map()
  const pendingPhrases = new Set()
  let activeId = initialId
  let lockedId = ''
  let anonymousId = ''
  let shared = {}
  let enabled = false
  let closed = false
  let projected = null
  let activeProjection = null
  const active = () => engines.get(activeId)
  const emit = (type, detail) => active().publish(type, detail)

  function add(id, input, info) {
    const engine = createWorkspace({ ...opts, state: input,
      canTransfer: () => ![...engines.values()].some(other =>
        other !== engine && other.state.transferring),
    })
    if (!engines.size) shared = fields(engine.state, sharedFields)
    // Each editor/speech/transfer engine owns its draft. All engines refer
    // to the same settings/corrections/ledger and workspace revision.
    for (const key of sharedFields) {
      Object.defineProperty(engine.state, key, {
        configurable: true, enumerable: true,
        get: () => shared[key], set: value => { shared[key] = value },
      })
    }
    engines.set(id, engine)
    meta.set(id, metadata(id, info, now()))
    let text = visibleText(engine.state)
    engine.subscribe((_state, event) => {
      if (closed) return
      const next = visibleText(engine.state)
      if (textEvents.has(event.type) && text !== next) {
        const item = meta.get(id)
        item.updatedAt = now()
        if (item.reading && next !== text) item.reading = null
      }
      text = next
      if (id !== activeId) active().invalidateProjection()
      draftSnapshots.delete(id)
      projected = null
      for (const listener of listeners)
        listener(state, { ...event, draftId: id, background: id !== activeId })
    })
    return engine
  }

  function load(value) {
    for (const engine of engines.values()) engine.dispose()
    engines.clear()
    meta.clear()
    draftSnapshots.clear()
    phrases.clear()
    pendingPhrases.clear()
    anonymousId = lockedId = ''
    const collection = value?.draftCollection
    activeId = collection?.activeId || initialId
    enabled = Boolean(collection)
    add(activeId, value, collection?.entries[activeId])
    for (const [id, entry] of Object.entries(collection?.entries || {}))
      if (id !== activeId) add(id, entry.state, entry)
    projected = activeProjection = null
  }

  function collectionSnapshot() {
    const entries = {}
    for (const [id, item] of meta) {
      const info = { ...item, viewport: { ...item.viewport },
        reading: item.reading ? { ...item.reading } : null }
      if (id !== activeId) {
        if (!draftSnapshots.has(id)) draftSnapshots.set(id, freezeSnapshot(
          fields(engines.get(id).projectState(), draftFields)))
        info.state = draftSnapshots.get(id)
      }
      entries[id] = info
    }
    return freezeSnapshot({ version: 1, activeId, entries })
  }
  const state = new Proxy({}, {
    get(_target, key) {
      if (key === 'draftCollection') return enabled ? collectionSnapshot() : undefined
      if (key === 'transferring')
        return [...engines.values()].some(engine => engine.state.transferring)
      return active().state[key]
    },
    set(_target, key, value) { active().state[key] = value; return true },
    ownKeys() {
      const keys = Reflect.ownKeys(active().state)
      return enabled ? [...keys, 'draftCollection'] : keys
    },
    getOwnPropertyDescriptor(_target, key) {
      if (key === 'draftCollection' && enabled ||
          Object.hasOwn(active().state, key))
        return { configurable: true, enumerable: true }
    },
  })
  const initial = opts.state ? validateDraftCollection(opts.state) : {}
  if (!initial) throw new Error('Invalid initial workspace')
  load(initial)

  function projectState() {
    const value = active().projectState()
    if (projected && activeProjection === value) return projected
    activeProjection = value
    projected = !enabled && !state.transferring ? value : Object.freeze({
      ...value, transferring: state.transferring,
      ...(enabled ? { draftCollection: collectionSnapshot() } : {}),
    })
    return projected
  }

  function assertOpen() {
    if (closed || state.disposed) throw new Error('Workspace is closed')
    if (state.transferring || state.composing)
      throw new Error('Finish the current delivery or text composition first')
  }

  function activate(id) {
    assertOpen()
    if (id === activeId) return false
    if (!engines.has(id) || meta.get(id).deletedAt !== null)
      throw new Error('Page unavailable')
    active().flushEdit()
    draftSnapshots.delete(activeId)
    activeId = id
    enabled = true
    emit('draft-select')
    return true
  }

  function createDraft(title = '') {
    assertOpen()
    const stamp = now()
    const id = globalThis.crypto?.randomUUID?.() ||
      'draft-' + stamp + '-' + Math.random().toString(36).slice(2)
    add(id, {}, { title, createdAt: stamp, updatedAt: stamp })
    activate(id)
    return id
  }

  function renameDraft(id, title) {
    assertOpen()
    const item = meta.get(id)
    if (!item || item.deletedAt !== null) throw new Error('Page unavailable')
    const name = String(title || '').trim().slice(0, 160)
    if (name === item.title) return false
    enabled = true
    item.title = name
    item.updatedAt = now()
    emit('draft-rename')
    return true
  }

  function listDrafts() {
    return [...meta.values()].map(item => ({
      ...item, viewport: { ...item.viewport },
      reading: item.reading ? { ...item.reading } : null,
      title: titleOf(item, engines.get(item.id)), customTitle: item.title,
      active: item.id === activeId, locked: item.id === lockedId,
      receiving: item.id === (lockedId || activeId),
      words: visibleText(engines.get(item.id).state).trim().split(/\s+/)
        .filter(Boolean).length,
    })).sort((a, b) => b.updatedAt - a.updatedAt ||
      b.createdAt - a.createdAt || a.id.localeCompare(b.id))
  }

  function deleteDraft(id) {
    assertOpen()
    const item = meta.get(id)
    if (!item || item.deletedAt !== null) return false
    const capturing = shared.session?.requested || [
      'starting', 'loading', 'connecting', 'listening', 'running',
      'recovering', 'stopping',
    ].includes(shared.session?.status)
    if (anonymousId === id || [...pendingPhrases].some(key =>
      phrases.get(key) === id) || (capturing && id === (lockedId || activeId)))
      throw new Error('Stop dictation before deleting its page')
    if (lockedId === id) lockedId = ''
    enabled = true
    if (id === activeId) active().flushEdit()
    item.deletedAt = now()
    if (id === activeId) {
      const next = listDrafts().find(row => row.deletedAt === null)
      if (next) activate(next.id)
      else createDraft('Default')
    } else emit('draft-delete')
    return true
  }

  // Only trashed pages can be purged. Validate the whole selection before
  // deleting anything; late recognition IDs remain bound to their old owner.
  function purgeDrafts(ids) {
    assertOpen()
    if (!Array.isArray(ids)) throw new TypeError('Select pages from Trash')
    const selected = [...new Set(ids)].filter(id => meta.has(id))
    if (selected.some(id => meta.get(id).deletedAt === null))
      throw new Error('Only pages in Trash can be permanently deleted')
    if (!selected.length) return 0
    const otherTexts = new Set([...engines].filter(([id]) =>
      !selected.includes(id)).map(([, engine]) => visibleText(engine.state)))
    const purgedTexts = []
    for (const id of selected) {
      const engine = engines.get(id)
      const text = visibleText(engine.state)
      if (!otherTexts.has(text) && text.trim()) purgedTexts.push(text)
      engine.dispose()
      engines.delete(id)
      meta.delete(id)
      draftSnapshots.delete(id)
    }
    emit('draft-purge', { checkpoint: true, purgedIds: selected, purgedTexts })
    return selected.length
  }

  function restoreDraft(id) {
    assertOpen()
    const item = meta.get(id)
    if (!item || item.deletedAt === null) return false
    item.deletedAt = null
    item.updatedAt = now()
    return activate(id)
  }

  function lockDraft(id = activeId) {
    assertOpen()
    if (id && (!engines.has(id) || meta.get(id).deletedAt !== null))
      throw new Error('Page unavailable')
    if (lockedId === id) return false
    lockedId = id
    emit('dictation-draft')
    return true
  }

  function setDraftViewport(value, id = activeId) {
    const item = meta.get(id)
    if (!item) return false
    const next = viewport(value)
    if (next.scrollTop === item.viewport.scrollTop &&
        next.following === item.viewport.following) return false
    enabled = true
    item.viewport = next
    emit('draft-viewport')
    return true
  }

  function setDraftReading(value, id = activeId) {
    const item = meta.get(id)
    if (!item) return false
    const next = bookmark(value)
    if (JSON.stringify(next) === JSON.stringify(item.reading)) return false
    enabled = true
    item.reading = next
    emit('draft-reading')
    return true
  }

  function owner(event, kind) {
    const key = event?.id ? [event.provider || '', event.sessionId || '',
      event.id].join('\u001f') : ''
    let id = key ? phrases.get(key) : anonymousId
    if (!id && key) {
      const segment = key + ':0'
      id = [...engines].find(([, engine]) =>
        engine.state.seenFinals.includes(key) ||
        engine.state.segments.some(row => row.id === segment))?.[0]
    }
    if (!id) id = anonymousId || lockedId || activeId
    if (!engines.has(id) || meta.get(id).deletedAt !== null) return null
    if (key) {
      phrases.set(key, id)
      if (kind === 'interim' && event.text?.trim()) pendingPhrases.add(key)
      else if (kind === 'final' || kind === 'interim') {
        pendingPhrases.delete(key)
        if (anonymousId === id) anonymousId = ''
      }
      if (phrases.size > 600)
        for (const prior of phrases.keys()) {
          if (!pendingPhrases.has(prior)) { phrases.delete(prior); break }
        }
    } else if (kind === 'interim' && event.text?.trim()) anonymousId = id
    else if (kind === 'final' || kind === 'interim') anonymousId = ''
    return engines.get(id)
  }

  function recognize(event = {}) {
    if (closed) return false
    const value = typeof event === 'string' ? { text: event } : event
    const kind = value.type || 'final'
    const engine = owner(value, kind)
    if (!engine) return false
    if (kind === 'interim') return engine.setInterim(value.text, value)
    if (kind === 'refinement') return engine.refine(value)
    return engine.final(value)
  }

  function commitInterim(options) {
    let result = false
    for (const engine of engines.values())
      result = engine.commitInterim(options) || result
    pendingPhrases.clear()
    anonymousId = ''
    return result
  }

  function hydrate(record, options = {}) {
    const incoming = record?.state || record
    const revision = Number(record?.revision ?? incoming?.revision ?? 0)
    if (!options.force && revision < state.revision) return false
    const replacement = validateDraftCollection(record)
    if (!replacement) return false
    active().flushEdit()
    load(replacement)
    shared.revision = Math.max(shared.revision, revision)
    const checkpoint = ['undoStack', 'redoStack', 'operationLog'].some(key =>
      Array.isArray(incoming[key]) &&
        incoming[key].length !== replacement[key].length) ||
      (Array.isArray(incoming.operationLog) &&
        incoming.operationLog.filter(item => item?.before).length !==
          replacement.operationLog.filter(item => item?.before).length)
    emit('hydrate', { checkpoint })
    return true
  }

  // Delegate the existing SDK contract; only draft-specific operations
  // resolve the selected engine. In-flight speech/transfer closures stay
  // bound to the original engine even after a user changes the selection.
  const delegates = Object.fromEntries(Object.entries(active())
    .filter(([, value]) => typeof value === 'function')
    .map(([key]) => [key, (...args) => active()[key](...args)]))
  return {
    ...delegates, state, projectState,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    hydrate, validateHydration: validateDraftCollection,
    canHydrate: value => Boolean(validateDraftCollection(value)),
    exportState() {
      return cloneState({ version: 1, revision: state.revision, state: {
        ...projectState(), editPending: false, transferring: false,
        composing: false, disposed: false,
      } })
    },
    createDraft, selectDraft: activate, renameDraft, deleteDraft, restoreDraft,
    purgeDrafts, listDrafts, lockDraft, setDraftViewport, setDraftReading,
    activeDraftId: () => activeId, dictationDraftId: () => lockedId || activeId,
    draftText: id => engines.has(id) ? visibleText(engines.get(id).state) : '',
    recognize, final: recognize, append: recognize,
    setInterim: (text, source = {}) => recognize({ ...source, type: 'interim', text }),
    refine: event => recognize({ ...event, type: 'refinement' }),
    commitInterim,
    reverseAutoCorrection(id) {
      const owner = [...engines.values()].find(engine =>
        engine.state.segments.some(segment => segment.autoApplications?.some(
          application => application.id === id)))
      return (owner || active()).reverseAutoCorrection(id)
    },
    appendFileTranscript(text, options = {}) {
      const id = options.draftId || activeId
      const engine = engines.get(id)
      if (!engine || meta.get(id).deletedAt !== null)
        throw new Error('Original audio draft is unavailable')
      return engine.appendFileTranscript(text, options)
    },
    flushEdit() { return active().flushEdit() },
    async settlePending() {
      await Promise.all([...engines.values()].map(engine => engine.settlePending()))
    },
    dispose() {
      closed = true
      for (const engine of engines.values()) engine.dispose()
      listeners.clear()
    },
  }
}

export { createDraftWorkspace, validateDraftCollection }
