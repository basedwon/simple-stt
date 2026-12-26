// lib/runtime/create-simple-stt.js

import { createWorkspace } from './create-workspace.js'
import { createRegistry } from '../speech/registry.js'
import { createSession } from '../speech/session.js'
import { visibleText } from '../core/transcript.js'
import { normalizePreferences } from './preferences.js'
import { portableRepository } from '../storage/portable-repository.js'
import { createHistorySearch } from '../search/history-search.js'
import { clipboardDelivery } from './delivery.js'

const speechEvents = new Set([
  'interim', 'final', 'refinement', 'interim-commit',
])

// No platform resources are acquired here. Providers are constructed lazily
// by the session on explicit Start; injected repositories are caller-owned.
async function createSimpleStt({
  providers = [], storage, clipboard, deliver, resolveTarget,
  state, defaultProvider, workspaceId = 'default', schedule, cancel, now,
  closeStorage = false, semanticEnabled = true,
  createHistoryWorker = null, transferTrailingSpace = false,
  speechTrailingSpace = false,
} = {}) {
  let workspace
  let history
  let remoteKey = ''
  const streamingKeys = new Map()
  let speechRevision = 0
  let captureCommand = 0
  let disposed = false
  let activeFile = null
  let fileSequence = 0
  let closeTail
  let resetTail
  const listeners = new Set()
  const notifications = []
  let publishing = false
  let projectedState = null
  let projectedSnapshot = null
  const preferences = {
    get() {
      return normalizePreferences(workspace?.state.preferences)
    },
    set(patch) {
      ensureOpen()
      const value = normalizePreferences({ ...preferences.get(), ...patch })
      workspace.updateSettings({ preferences: value })
      return value
    },
  }
  const engines = typeof providers === 'function'
    ? providers({
      preferences, remoteKey: () => remoteKey,
      streamingKey: id => streamingKeys.get(id) || '',
      corrections: () => workspace?.state.corrections,
    }) : providers
  const registry = createRegistry(engines)
  workspace = createWorkspace({
    repository: storage ? portableRepository(storage) : undefined,
    registry, createSession, defaultProvider,
    state: state ?? (defaultProvider
      ? { preferences: { provider: defaultProvider } } : undefined),
    workspaceId, schedule, cancel, now,
    resolveTarget, transferTrailingSpace, speechTrailingSpace,
    deliver: deliver || (clipboard ? clipboardDelivery(clipboard) : undefined),
  })

  function ensureOpen() {
    if (disposed) throw new Error('Simple STT is disposed')
  }

  function snapshot() {
    const value = workspace.projectState()
    if (value === projectedState &&
        projectedSnapshot?.disposed === disposed &&
        projectedSnapshot.speechRevision === speechRevision)
      return projectedSnapshot
    projectedState = value
    projectedSnapshot = Object.freeze({
      ...value, text: visibleText(value), disposed,
      changeRevision: value.revision, speechRevision,
    })
    return projectedSnapshot
  }

  let historyOwner
  const unsubscribe = workspace.subscribe((_state, event) => {
    if (event.type === 'hydrate') {
      const owner = workspace.historyOwner()
      history?.changed({ storageChanged: owner !== historyOwner })
      historyOwner = owner
    }
    if (event.type === 'persistence-state' && event.historyIds?.length &&
        workspace.state.persistence?.status === 'saved') {
      history?.saved(event.historyIds)
    }
    if (speechEvents.has(event.type) && !event.background) speechRevision = workspace.state.revision
    if (!listeners.size) return
    notifications.push([snapshot(), { ...event }, [...listeners]])
    if (publishing) return
    publishing = true
    try {
      while (notifications.length) {
        const [value, change, recipients] = notifications.shift()
        for (const subscription of recipients) {
          if (listeners.has(subscription)) subscription.listener(value, change)
        }
      }
    } finally {
      publishing = false
    }
  })
  await workspace.ready
  historyOwner = workspace.historyOwner()
  history = createHistorySearch({
    getStore: () => workspace.historyStore(), semanticEnabled,
    ...(createHistoryWorker ? { createWorker: createHistoryWorker } : {}),
  })
  // History storage and the Emlet model remain untouched until History opens
  // or a newly persisted Send creates an explicit indexed original.

  function subscribe(listener) {
    ensureOpen()
    if (typeof listener !== 'function') throw new TypeError('Listener required')
    const subscription = { listener }
    listeners.add(subscription)
    listener(snapshot(), { type: 'snapshot' })
    return () => listeners.delete(subscription)
  }

  function selectProvider(id) {
    ensureOpen()
    registry.get(id) // Reject unknown IDs without altering settings/session.
    preferences.set({ provider: id })
    return id
  }

  async function start(id = preferences.get().provider) {
    const command = ++captureCommand
    selectProvider(id)
    if (command !== captureCommand || disposed) return
    return workspace.start(id)
  }

  async function switchProvider(id) {
    const command = ++captureCommand
    selectProvider(id)
    if (command !== captureCommand || disposed) return
    return workspace.switchProvider(id)
  }

  function stop() {
    captureCommand += 1
    // Repeated teardown (including legacy aliases) never reopens a session.
    if (disposed) return closeTail || Promise.resolve()
    return workspace.stop()
  }

  function setSelection({ selectionStart, selectionEnd,
    start = selectionStart, end = selectionEnd } = {}) {
    ensureOpen()
    if (workspace.state.selectionStart === start &&
        workspace.state.selectionEnd === end) return
    workspace.edit(visibleText(workspace.state), {
      selectionStart: start, selectionEnd: end,
      composing: workspace.state.composing,
    })
    workspace.publish('selection')
  }

  function setRemoteKey(value) {
    ensureOpen()
    remoteKey = String(value || '').slice(0, 2048)
  }

  function setStreamingKey(id, value) {
    ensureOpen()
    if (!['deepgram', 'soniox'].includes(id))
      throw new Error('Unknown streaming API')
    streamingKeys.set(id, String(value || '').slice(0, 2048))
  }

  const recoveryProvider = () => engines.find(item =>
    item.id === preferences.get().provider)
  function hasRecoveryAudio() {
    return recoveryProvider()?.hasRecovery?.() || false
  }
  function takeRecoveryAudio() {
    return recoveryProvider()?.takeRecovery?.() || null
  }

  function readDiagnostics() {
    return recoveryProvider()?.readDiagnostics?.() || null
  }

  function readSignal() {
    const session = workspace.state.session
    if (!session?.recording || !session.providerId) return null
    return engines.find(item => item.id === session.providerId)
      ?.readSignal?.() || null
  }

  // A replacement can reuse the same draft ID, and a backend switch can
  // leave the current in-memory generation unchanged.
  function captureWorkspace() {
    const generation = workspace.workspaceGeneration()
    const owner = workspace.historyOwner()
    return () => !resetTail && generation === workspace.workspaceGeneration()
      && workspace.historyOwner() === owner
  }

  async function transcribeFile(file, {
    providerId = preferences.get().provider, signal, onProgress,
  } = {}) {
    ensureOpen()
    if (activeFile) throw new Error('File transcription already active')
    const provider = registry.get(providerId)
    if (provider.capabilities?.file !== true ||
        typeof provider.transcribeFile !== 'function') {
      throw new Error('Selected model cannot transcribe audio files')
    }
    if (workspace.state.session?.recording ||
        workspace.state.composing || workspace.state.interimText) {
      throw new Error('Finish recording or editing before transcribing a file')
    }
    const draftId = workspace.activeDraftId()
    const stillCurrent = captureWorkspace()
    const controller = new AbortController()
    const cancel = () => controller.abort()
    signal?.addEventListener?.('abort', cancel, { once: true })
    if (signal?.aborted) cancel()
    activeFile = controller
    try {
      if (controller.signal.aborted) return ''
      const text = await provider.transcribeFile(file, {
        signal: controller.signal, onProgress,
      })
      if (controller.signal.aborted) return ''
      const value = String(text || '').trim()
      if (!value) return ''
      onProgress?.({ phase: 'saving', completed: 0, total: 0 })
      if (controller.signal.aborted) return ''
      if (!stillCurrent())
        throw new Error('Workspace changed. Try the file again.')
      const saved = workspace.appendFileTranscript(value, {
        provider: providerId, draftId,
        id: 'file-' + Date.now() + '-' + ++fileSequence,
      })
      if (!saved) throw new Error('Finish editing and try the file again.')
      return value
    } finally {
      signal?.removeEventListener?.('abort', cancel)
      if (activeFile === controller) activeFile = null
    }
  }

  async function importState(text, options = {}) {
    ensureOpen()
    const accepted = await workspace.importState(text, options)
    if (accepted) {
      history.changed({ storageChanged: true })
      await history.settingsReady
    }
    return accepted
  }

  async function resetDatabase(options = {}) {
    ensureOpen()
    if (options?.confirmed !== true) {
      throw new Error('Database reset requires confirmation')
    }
    if (resetTail) return resetTail
    resetTail = (async () => {
      await history.unloadModel()
      try {
        await workspace.resetDatabase(options)
        remoteKey = ''
        streamingKeys.clear()
        engines.forEach(engine => engine.clearRecovery?.())
        history.reset()
        return snapshot()
      } catch (error) {
        history.changed()
        throw error
      }
    })().finally(() => {
      resetTail = null
    })
    return resetTail
  }

  function dispose() {
    if (closeTail) return closeTail
    captureCommand += 1
    disposed = true
    activeFile?.abort()
    closeTail = (async () => {
      try {
        await workspace.close()
      } finally {
        remoteKey = ''
        streamingKeys.clear()
        engines.forEach(engine => engine.clearRecovery?.())
        history.dispose()
        unsubscribe()
        listeners.clear()
        if (closeStorage) await storage?.close?.()
      }
    })()
    return closeTail
  }

  const actions = Object.fromEntries(Object.entries(workspace)
    .filter(([name, value]) => name !== 'projectState' &&
      name !== 'workspaceGeneration' && typeof value === 'function')
    .map(([name, action]) => [name, (...args) => {
      ensureOpen()
      return action(...args)
    }]))
  const controller = {
    ...actions,
    get state() { return snapshot() },
    clipboard,
    history,
    preferences,
    providers: registry.list(),
    subscribe, start, stop, switchProvider, resetDatabase, importState,
    selectProvider, setSelection, setRemoteKey, setStreamingKey,
    readSignal, readDiagnostics, hasRecoveryAudio, takeRecoveryAudio, transcribeFile,
    async insertClipboardAside() {
      ensureOpen()
      if (!clipboard?.read) throw new Error('No clipboard reader configured')
      const id = workspace.activeDraftId()
      const stillCurrent = captureWorkspace()
      const text = await clipboard.read()
      if (workspace.activeDraftId() !== id || !stillCurrent())
        throw new Error('Draft changed while reading clipboard')
      return workspace.insertAside(text)
    },
    dispose, close: dispose,
  }
  controller.ready = Promise.resolve(controller)
  // Legacy raw state view for existing adapters/tests, but all actions and
  // lifecycle aliases pass through the controller. No second state owner.
  controller.workspace = {
    ...actions,
    get state() { return workspace.state },
    ready: controller.ready,
    subscribe, start, stop, switchProvider, resetDatabase, importState,
    close: () => controller.dispose(),
    dispose: () => controller.dispose(),
  }
  // Older browser clients use this namespace; it delegates, never owns state.
  controller.speech = {
    start, stop: controller.stop, switchProvider, setRemoteKey, setStreamingKey,
    readSignal, readDiagnostics, hasRecoveryAudio, takeRecoveryAudio,
    subscribe(listener) {
      let previous
      return subscribe(value => {
        if (value.session === previous) return
        previous = value.session
        listener(previous || {})
      })
    },
  }
  return controller
}

export { createSimpleStt }
