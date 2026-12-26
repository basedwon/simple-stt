// lib/runtime/create-workspace.js

import { createDraftWorkspace } from '../core/draft-workspace.js'
import { exportRecord, importRecord } from '../storage/portability.js'
import { createRecord } from '../storage/schema.js'
import { createPersistenceWriter, persistedState } from './persistence-writer.js'

const SAVE_WINDOW_MS = 5000
const COMMIT_SAVE_DELAY_MS = 250
const COMMIT_MAX_WAIT_MS = 2000
const correctionEvents = new Set([
  'vocabulary', 'correction-rule', 'correction-learning',
  'suggestion-confirmed', 'suggestion-declined', 'auto-correction-reverse',
  'proposal-accepted', 'proposal-dismissed', 'vocabulary-bias',
  'correction-disable', 'correction-reset', 'correction-reverse',
])
const commitEvents = new Set([
  'final', 'refinement', 'interim-commit', 'edit', 'paragraph',
  'flush', 'clear', 'undo', 'redo', 'restore', 'restore-sent',
  'insert-aside', 'cut', 'draft-select', 'draft-rename', 'draft-delete',
  'draft-reading', 'draft-purge',
])

export function createWorkspace(opts = {}) {
  const workspace = createDraftWorkspace(opts)
  const repository = opts.repository
  const workspaceId = String(opts.workspaceId || 'default')
  const createSession = opts.createSession || opts.createProviderSession
  const initialRevision = workspace.state.revision
  let session = opts.session || opts.providerSession || null
  let sessionGeneration = 0
  let workspaceGeneration = 0
  let disposed = false
  let closing = false
  let closeTail = null
  let resetTail = null
  let importTail = null
  let resetting = false
  let ownerSessionState = null
  let stateNotification = 0
  let captureCommand = 0
  let saveTail = Promise.resolve()
  let queuedSave = null
  let writing = 0
  let externalHydrate = false
  let pendingSave = null
  let saveTimer = null
  let saveDueAt = 0
  const scheduleWrite = opts.schedule || setTimeout
  const cancelSave = opts.cancel || clearTimeout
  const saveNow = opts.now || Date.now
  let loadBlocked = ''
  const pendingHistory = new Map()
  const replacements = new Map()
  // Each editor owns its read revision. A second editor may share the
  // repository, but must never inherit the first editor's write receipt.
  const cursors = new Map()
  function cursorFor(owner) {
    if (!cursors.has(owner)) cursors.set(owner, {})
    return cursors.get(owner)
  }

  function ensureRuntimeState() {
    workspace.state.session = workspace.state.session || {
      providerId: '', status: 'stopped', error: '',
    }
    workspace.state.persistence = workspace.state.persistence || {
      status: repository ? 'ready' : 'unavailable', error: '',
    }
  }

  function publishPersistence(status, error = '', detail = {}) {
    if (disposed) return
    ensureRuntimeState()
    workspace.state.persistence.status = status
    workspace.state.persistence.error = error
    if (detail.errorCode) workspace.state.persistence.errorCode = detail.errorCode
    else delete workspace.state.persistence.errorCode
    workspace.publish('persistence-state', detail)
  }

  ensureRuntimeState()

  function onEvent(event = {}) {
    if (disposed || resetting) return
    if (['interim', 'final', 'refinement'].includes(event.type))
      workspace.recognize(event)
  }

  function onState(next = {}) {
    if (disposed) return
    const notification = ++stateNotification
    if (['recovering', 'stopped', 'error'].includes(next.status)) {
      workspace.commitInterim({ literal: true })
    }
    if (notification !== stateNotification) return
    ownerSessionState = { ...ownerSessionState, ...next }
    ensureRuntimeState()
    Object.assign(workspace.state.session, ownerSessionState)
    workspace.publish('session-state')
  }

  function liveSessionState() {
    if (session?.state && typeof session.state === 'object') {
      return { ...session.state }
    }
    return ownerSessionState ? { ...ownerSessionState } : null
  }

  function hydrate(record, options = {}, replacing = false) {
    if (disposed || (closing && !replacing)) return false
    if (!options.initial && !replacing) flushPendingSave()
    const owner = capturedRepository()
    const prior = cursorFor(owner)
    if (options.cursor) cursors.set(owner, options.cursor)
    const accepted = workspace.hydrate(record, options)
    if (!accepted) {
      cursors.set(owner, prior)
      return false
    }
    workspaceGeneration++
    if (!options.initial) loadBlocked = ''
    ensureRuntimeState()
    const live = options.initial ? null : liveSessionState()
    workspace.state.session = live || {
      providerId: '', status: 'stopped', error: '',
    }
    workspace.publish('session-state')
    return true
  }

  function ensureSession() {
    if (!session && typeof createSession === 'function') {
      const generation = sessionGeneration
      session = createSession({
        registry: opts.registry,
        onEvent (event) {
          if (generation === sessionGeneration) onEvent(event)
        },
        onState (state) {
          if (generation === sessionGeneration) onState(state)
        },
        schedule: opts.schedule,
        cancel: opts.cancel,
      })
    }
    return session
  }

  function capturedRepository() {
    return repository?.capture ? repository.capture() : repository
  }

  function captureSave(activeRepository, source, options = {}) {
    return {
      repository: activeRepository,
      cursor: cursorFor(activeRepository),
      replacement: replacements.get(activeRepository) || 0,
      state: persistedState(source === undefined
        ? workspace.projectState() : source),
      retained: [...(pendingHistory.get(activeRepository)?.values() || [])],
      action: options.action || 'save',
      checkpoint: options.checkpoint === true,
    }
  }

  function publishSave(activeRepository, status, error = '', detail = {}) {
    if (activeRepository !== capturedRepository()) return
    publishPersistence(status, error, detail)
  }

  const writeSave = createPersistenceWriter({
    getReady: () => ready,
    replacements,
    getLoadBlocked: () => loadBlocked,
    pendingHistory,
    workspaceId,
    capturedRepository,
    publishSave,
  })

  function queueSave(record) {
    // Captured stores and replacement boundaries own their immutable writes.
    // An explicit import cannot absorb or revive a pre-import snapshot.
    if (queuedSave?.repository === record.repository &&
        queuedSave.cursor === record.cursor &&
        queuedSave.replacement === record.replacement) {
      queuedSave.state = record.state
      queuedSave.retained = record.retained
      queuedSave.action = record.action
      queuedSave.checkpoint ||= record.checkpoint
      return queuedSave.promise
    }
    const job = record
    queuedSave = job
    saveTail = saveTail.catch(() => {}).then(() => {
      if (queuedSave === job) queuedSave = null
      writing++
      return writeSave(job).finally(() => { writing-- })
    })
    job.promise = saveTail
    return saveTail
  }

  function takePendingSave() {
    if (saveTimer !== null) cancelSave(saveTimer)
    saveTimer = null
    saveDueAt = 0
    const pending = pendingSave
    pendingSave = null
    return pending
  }

  function flushPendingSave() {
    const pending = takePendingSave()
    return pending ? queueSave(pending) : saveTail
  }

  function scheduleSave(activeRepository, eventType, checkpoint = false) {
    if (!activeRepository?.save || disposed || resetting) return
    if (pendingSave && pendingSave.repository !== activeRepository) {
      flushPendingSave()
    }
    const stamp = saveNow()
    const started = pendingSave?.started ?? stamp
    const committed = commitEvents.has(eventType)
    const firstCommit = pendingSave?.firstCommit ??
      (committed ? stamp : null)
    const lastCommit = committed ? stamp : pendingSave?.lastCommit ?? null
    pendingSave = {
      ...captureSave(activeRepository, undefined, {
        action: committed || eventType === 'transfer'
          ? eventType : pendingSave?.action || eventType,
        checkpoint: checkpoint || pendingSave?.checkpoint ||
          eventType === 'transfer' || eventType === 'clear',
      }),
      started, firstCommit, lastCommit,
    }
    let remaining = SAVE_WINDOW_MS - (stamp - started)
    if (firstCommit !== null) {
      remaining = Math.min(remaining,
        COMMIT_SAVE_DELAY_MS - (stamp - lastCommit),
        COMMIT_MAX_WAIT_MS - (stamp - firstCommit))
    }
    // Continuous interims keep their existing five-second safety window.
    // Real draft commits use Factory's quiet-time delay, capped at two
    // seconds; provisional updates never restart that earlier deadline.
    if (remaining <= 0) {
      flushPendingSave()
      return
    }
    const dueAt = stamp + remaining
    if (saveTimer !== null && dueAt === saveDueAt) return
    if (saveTimer !== null) cancelSave(saveTimer)
    saveDueAt = dueAt
    saveTimer = scheduleWrite(() => {
      saveTimer = null
      flushPendingSave()
    }, remaining)
  }

  function save() {
    const activeRepository = capturedRepository()
    const pending = takePendingSave()
    if (pending && pending.repository !== activeRepository) queueSave(pending)
    if (!activeRepository?.save || disposed || resetting) return saveTail
    if (activeRepository.syncRecord && !pending &&
        workspace.state.persistence?.status !== 'error') return saveTail
    return queueSave(captureSave(activeRepository, undefined, {
      action: pending?.repository === activeRepository ? pending.action : 'save',
      checkpoint: pending?.repository === activeRepository &&
        pending.checkpoint,
    }))
  }

  const unsubscribe = workspace.subscribe((_state, event = {}) => {
    if (externalHydrate || resetting || [
      'session-state', 'persistence-state', 'history-state',
      'native-capabilities', 'dictation-draft',
    ].includes(event.type)) return
    const activeRepository = capturedRepository()
    if (activeRepository?.syncRecord && (event.type === 'hydrate' ||
        event.type === 'selection' && !workspace.state.draftCollection)) return
    if (activeRepository && event.retained?.kind === 'sent') {
      if (!pendingHistory.has(activeRepository)) {
        pendingHistory.set(activeRepository, new Map())
      }
      pendingHistory.get(activeRepository)
        .set(event.retained.id, event.retained)
    }
    scheduleSave(activeRepository, event.type, event.checkpoint === true)
    // Save an explicit Send and retire bloated legacy checkpoints once.
    // Ordinary interims retain their existing five-second window.
    if (event.retained?.kind === 'sent' || event.type === 'clear' ||
        correctionEvents.has(event.type) || event.checkpoint === true)
      flushPendingSave()
  })
  const ready = repository?.load
    ? Promise.resolve(repository.load(workspaceId, {
      cursor: cursorFor(capturedRepository()),
    })).then(record => {
      if (record && !workspace.canHydrate(record)) {
        throw new Error(
          'Unsupported stored workspace; import a valid replacement')
      }
      if (record && !closing && workspace.state.revision === initialRevision) {
        hydrate(record, { force: true, initial: true })
      }
      ensureRuntimeState()
      publishPersistence('ready')
      return workspace
    }).catch(err => {
      loadBlocked = err?.message || 'Load failed'
      publishPersistence('error', loadBlocked)
      return workspace
    })
    : Promise.resolve(workspace)

  function resetDatabase(options = {}) {
    if (options?.confirmed !== true) {
      return Promise.reject(new Error('Database reset requires confirmation'))
    }
    if (disposed || closing || importTail) {
      return Promise.reject(new Error('Workspace is unavailable'))
    }
    if (resetTail) return resetTail
    const activeRepository = capturedRepository()
    if (typeof activeRepository?.reset !== 'function') {
      const error = new Error('Selected storage cannot reset a database')
      return Promise.reject(error)
    }
    flushPendingSave()
    resetting = true
    workspaceGeneration++
    resetTail = (async () => {
      try {
        await ready
        sessionGeneration += 1
        await session?.stop?.()
        if (typeof createSession === 'function') {
          await session?.dispose?.()
          session = null
        }
        ownerSessionState = null
        ensureRuntimeState()
        workspace.state.session = {
          providerId: '', status: 'stopped', error: '',
        }
        workspace.publish('session-state')
        workspace.setComposing(false)
        await workspace.settlePending()
        workspace.flushEdit()
        await saveTail
        const cursor = {}
        await activeRepository.reset({ confirmed: true, cursor })
        cursors.set(activeRepository, cursor)
        pendingHistory.delete(activeRepository)
        loadBlocked = ''
        const state = opts.defaultProvider
          ? { preferences: { provider: opts.defaultProvider } } : {}
        workspace.hydrate({ state }, { force: true })
        workspaceGeneration++
        ensureRuntimeState()
        workspace.publish('session-state')
      } catch (error) {
        publishPersistence('error', error?.message || 'Database reset failed')
        throw error
      } finally {
        resetting = false
      }
      await save()
      if (workspace.state.persistence?.status === 'error') {
        const message = 'Database cleared, but the empty workspace ' +
          'was not saved'
        throw new Error(message)
      }
      return workspace.exportState()
    })().finally(() => {
      resetTail = null
    })
    return resetTail
  }

  async function close() {
    if (closeTail) return closeTail
    captureCommand += 1
    closing = true
    closeTail = (async () => {
      await resetTail?.catch(() => {})
      await importTail?.catch(() => {})
      try {
        await session?.dispose?.()
        workspace.setComposing(false)
        workspace.commitInterim({ literal: true })
        await workspace.settlePending()
        workspace.flushEdit()
        workspace.dispose()
      } finally {
        flushPendingSave()
        await ready
        await saveTail
        disposed = true
        unsubscribe()
      }
    })()
    return closeTail
  }

  return {
    ...workspace,
    ready,
    start(providerId) {
      const command = ++captureCommand
      if (closing || resetTail) {
        return Promise.reject(new Error('Workspace is unavailable'))
      }
      const active = ensureSession()
      if (!active?.start) return Promise.reject(new Error('No speech session'))
      // A rapid restart cancels the old drain; keep its visible partial text.
      if (!active.state?.requested) workspace.commitInterim({ literal: true })
      if (command !== captureCommand || closing || resetTail) {
        return Promise.resolve()
      }
      ensureRuntimeState()
      workspace.state.session.providerId = String(providerId || '')
      workspace.publish('session-state')
      if (command !== captureCommand || closing || resetTail) {
        return Promise.resolve()
      }
      return active.start(providerId)
    },
    async stop() {
      captureCommand += 1
      const result = await session?.stop?.()
      if (!session?.state?.requested) workspace.commitInterim({ literal: true })
      await workspace.settlePending()
      await save()
      return result
    },
    reconnectSpeech(providerId) {
      return session?.reconnect?.(providerId) || false
    },
    switchProvider(providerId) {
      const command = ++captureCommand
      if (closing || resetTail) {
        return Promise.reject(new Error('Workspace is unavailable'))
      }
      workspace.commitInterim({ literal: true })
      if (command !== captureCommand || closing || resetTail) {
        return Promise.resolve()
      }
      const active = ensureSession()
      if (!active?.switchProvider) {
        return Promise.reject(new Error('No speech session'))
      }
      ensureRuntimeState()
      workspace.state.session.providerId = String(providerId || '')
      workspace.publish('session-state')
      if (command !== captureCommand || closing || resetTail) {
        return Promise.resolve()
      }
      return active.switchProvider(providerId)
    },
    async save() {
      await save()
      return workspace.exportState()
    },
    workspaceGeneration: () => workspaceGeneration,
    historyOwner: capturedRepository,
    historyStore() {
      return capturedRepository()?.history?.(workspaceId) || null
    },
    hydrate,
    async refreshExternal() {
      const owner = capturedRepository()
      const idle = () => !disposed && !closing && !resetting && !importTail &&
        !loadBlocked && workspace.state.persistence?.status !== 'error' &&
        !pendingSave && !queuedSave && !writing &&
        !workspace.state.editPending && !workspace.state.composing &&
        !workspace.state.transferring &&
        !['starting', 'listening', 'recovering', 'connecting', 'running']
          .includes(workspace.state.session?.status) &&
        !session?.state?.requested
      if (!owner?.syncRecord || !idle()) return false
      const revision = workspace.state.revision
      const record = await owner.syncRecord(workspaceId)
      if (!record || owner !== capturedRepository() || !idle() ||
          revision !== workspace.state.revision) return false
      externalHydrate = true
      try {
        if (!hydrate(record, { force: true }, true)) return false
        owner.acceptRevision(workspaceId, record.revision, record.state)
        return true
      } finally { externalHydrate = false }
    },
    resetDatabase,
    async importState(text, options = {}) {
      if (closing || resetTail || importTail) {
        throw new Error('Workspace is unavailable')
      }
      const incoming = importRecord(text)
      if (!workspace.canHydrate(incoming)) {
        throw new Error('Unsupported imported workspace')
      }
      await ready
      if (closing || resetTail || importTail) {
        throw new Error('Workspace is unavailable')
      }
      const activeRepository = capturedRepository()
      workspace.flushEdit()
      save()
      workspaceGeneration++
      // Imports share the write queue. Later speech continues immediately,
      // but its old snapshots cannot cross the eventual replacement boundary.
      queuedSave = null
      const importing = saveTail.catch(() => {}).then(async () => {
        const record = activeRepository?.import
          ? await activeRepository.import(text, {
            ...options, id: options.id || workspaceId,
          })
          : incoming
        const cursor = cursorFor(activeRepository)
        if (cursor.expectedRevision !== undefined && record.id === workspaceId)
          cursor.expectedRevision = record.revision
        const replacement = workspace.validateHydration(record)
        if (!replacement) throw new Error('Unsupported imported workspace')
        await workspace.settlePending()
        const current = activeRepository === capturedRepository()
        if (current) workspace.flushEdit()
        replacements.set(activeRepository,
          (replacements.get(activeRepository) || 0) + 1)
        if (pendingSave?.repository === activeRepository) takePendingSave()
        loadBlocked = ''
        const accepted = current && hydrate(record, { force: true }, true)
        const authoritative = captureSave(activeRepository,
          accepted ? undefined : replacement)
        if (pendingSave?.repository === activeRepository) takePendingSave()
        // Originals accepted while import was waiting belong to this new
        // generation and must be durable before import reports success.
        if (activeRepository?.save) await writeSave(authoritative, true)
        return accepted
      }).catch(error => {
        publishSave(activeRepository, 'error',
          error?.message || 'Import failed')
        throw error
      })
      importTail = importing
      saveTail = importing.catch(() => {})
      try {
        return await importing
      } finally {
        if (importTail === importing) importTail = null
      }
    },

    async exportRecord() {
      if (resetTail) throw new Error('Workspace is unavailable')
      await ready
      workspace.flushEdit()
      await save()
      // Export the current draft and separately retained originals, never the
      // rebuildable vectors. History does not enlarge the workspace snapshot.
      const history = capturedRepository()?.history?.(workspaceId)
      return exportRecord(createRecord(workspaceId, persistedState(workspace.projectState())),
        history ? await history.exportAll() : undefined,
        await history?.settings?.get?.())
    },
    close,
    dispose: close,
  }
}
