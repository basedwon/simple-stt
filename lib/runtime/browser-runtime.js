// lib/runtime/browser-runtime.js

import { createSimpleStt } from './create-simple-stt.js'
import { createLocalService } from './local-service.js'
import { browserStorageKey } from '../../adapters/storage/browser-key.js'
import { createCipher, encryptedJournal } from '../storage/encryption.js'
import { createDraftRecovery } from './draft-recovery.js'
import { automaticPasteTarget, createHostDeliverySelection } from './host-delivery-selection.js'
import { createBrowserProviders, providerChoices, requireSherpaReady } from
  './browser-providers.js'
import { createFeatureContext, modelIncluded, runtimeCapabilities } from
  '../features/flags.js'
import { createClipboard } from '../../adapters/platform/clipboard.js'
import { supportsWebSpeech } from '../../adapters/recognition/web-speech.js'
import { connectHost, normalizeHostUrl } from
  '../../adapters/storage/host-client.js'
import { openBrowserRepository } from
  '../../adapters/storage/levelplane-browser.js'
import { createMemoryRepository } from '../../adapters/storage/memory.js'
import { createStorageSelection } from '../storage/selection.js'
import { attachmentChanged, selectionChanged, repositoryForChoice,
  selectedRepository } from './browser-storage.js'
import { switchWorkspaceStorage } from '../storage/switch-workspace.js'

const LIVE_DATABASE = 'simple-stt-live-v1'

async function createBrowserStt({
  databaseName = LIVE_DATABASE,
  openRepository = openBrowserRepository,
  recognitionProviders,
  profile = 'web',
  capabilities,
  featureOverrides = {},
  scope = globalThis,
  workspaceId,
  authorizeHost,
  requestHost,
  connectService = connectHost,
  renewClipboardIdentity = false, automaticNativePaste = false,
  sharedClipboard = null, hostedClipboard = false,
  allowLocalService = !hostedClipboard,
  createHistoryWorker = null, primaryHost = null, semanticEnabled = true,
} = {}) {
  let browser
  let persistenceError = ''
  if (primaryHost) browser = primaryHost.repository
  else try {
    browser = await openRepository({ name: databaseName })
  } catch {
    browser = createMemoryRepository()
    persistenceError = 'Browser storage is unavailable'
  }
  let host = primaryHost
  let attachmentCommand = 0
  let attachmentAbort
  let localService
  let selectionCommand = 0
  let managedModels = host?.models || null
  let modelRefresh
  const modelListeners = new Set()
  function publishModels(value) {
    if (JSON.stringify(value) === JSON.stringify(managedModels)) return
    managedModels = value
    for (const listener of modelListeners) listener(value)
  }
  async function refreshModels() {
    if (closeTail) return null
    if (modelRefresh) return modelRefresh
    const owner = host
    if (!owner) {
      publishModels(null)
      return null
    }
    const work = (async () => {
      try {
        const state = localService?.snapshot().status
        if (['ready', 'connecting', 'unavailable'].includes(state)) {
          const result = await localService.refresh()
          if (result?.status !== 'ready') {
            if (host === owner) publishModels(null)
            return null
          }
        } else if (primaryHost || !localService || state === 'disconnected')
          await probeHost()
        else {
          if (host === owner) publishModels(null)
          return null
        }
        if (host === owner && !closeTail)
          publishModels(owner.models || null)
      } catch {
        if (host === owner) publishModels(null)
      }
      return managedModels
    })()
    modelRefresh = work
    try { return await work }
    finally { if (modelRefresh === work) modelRefresh = null }
  }
  const clipboard = createClipboard({ browser: scope.navigator?.clipboard,
    document: scope.document,
    host: () => host, shared: sharedClipboard,
    automaticPaste: automaticNativePaste ? () =>
      Boolean(primaryHost) || localService?.snapshot().status === 'ready' : null })
  const selection = primaryHost ? {
    current: 'host', choices: ['host'], repository: primaryHost.repository,
  } : createStorageSelection(browser)
  const repository = selectedRepository(selection)
  const features = createFeatureContext({
    profile,
    capabilities: capabilities || runtimeCapabilities(scope),
    overrides: featureOverrides,
  })
  const defaultProvider = ['web', 'extension'].includes(profile) &&
    supportsWebSpeech(scope) && modelIncluded(features, 'web-speech')
    ? 'web-speech' : 'whistle'
  const stt = await createSimpleStt({
    storage: repository, clipboard, workspaceId, defaultProvider,
    transferTrailingSpace: true,
    speechTrailingSpace: true,
    resolveTarget: automaticNativePaste ? state =>
      automaticPasteTarget(state, clipboard) : undefined,
    createHistoryWorker, semanticEnabled,
    schedule: scope.setTimeout.bind(scope),
    cancel: scope.clearTimeout.bind(scope),
    providers: context => {
      async function beforeSherpa() {
        // A manually configured unmanaged loopback model can work without a
        // Simple STT host. When attached, fence each managed model restart.
        const url = new URL(context.preferences.get().sherpaEndpoint)
        if (host?.identity?.kind !== 'daemon' || url.port !== '6006' ||
            url.pathname !== '/') return
        const status = (await refreshModels())?.sherpa
        requireSherpaReady(status, localService?.snapshot().status)
      }
      const engines = recognitionProviders
        ? typeof recognitionProviders === 'function'
          ? recognitionProviders({ ...context, beforeSherpa }) : recognitionProviders
        : createBrowserProviders({ ...context, scope, features, beforeSherpa })
      return engines.filter(engine => modelIncluded(features, engine.id))
    },
  })
  const workspace = stt.workspace
  const recoveryKey = 'simple-stt-draft-recovery-v1:' +
    databaseName + ':' + (workspaceId || 'default')
  let recoveryStorage
  try {
    recoveryStorage = scope.localStorage
    if (scope.indexedDB && recoveryStorage) {
      const key = await browserStorageKey(databaseName, scope, !persistenceError)
      recoveryStorage = encryptedJournal(recoveryStorage,
        createCipher(key, scope.crypto),
        'simple-stt-draft-recovery-v1:' + databaseName + ':')
    } else if (scope === globalThis && scope.document) {
      throw new Error('Secure recovery storage unavailable')
    }
  } catch { recoveryStorage = undefined }
  const recovery = createDraftRecovery(recoveryStorage, recoveryKey)
  const captureKey = 'simple-stt-capture-intent:' + databaseName +
    ':' + (workspaceId || 'default')
  let captureIntent = false
  try {
    const type = scope.performance?.getEntriesByType?.('navigation')?.[0]?.type
    // A duplicated/new tab may inherit sessionStorage from its opener.
    captureIntent = (!type || type === 'reload') &&
      scope.sessionStorage?.getItem(captureKey) === '1'
  }
  catch {}
  Object.defineProperty(stt, 'capturePreferences', {
    value: {
      get: () => ({ captureRequested: captureIntent }),
      set(value) {
        captureIntent = value.captureRequested === true
        try { scope.sessionStorage?.setItem(captureKey,
          captureIntent ? '1' : '0') } catch {}
      },
    },
  })
  const recoverySource = () => selection.current === 'host'
    ? 'Local service ' + (host?.url || '') : 'Browser'
  recovery.enterDraft(recoverySource(), stt.activeDraftId(), stt.state.text)
  const recoveryUnsubscribe = stt.subscribe((state, event) => {
    if (event.type === 'draft-purge') {
      recovery.purgeDrafts(recoverySource(), event.purgedIds, event.purgedTexts)
      return
    }
    if (event.type === 'hydrate' || event.type === 'draft-select') {
      recovery.enterDraft(recoverySource(), stt.activeDraftId(), state.text)
      return
    }
    if (event.background) {
      recovery.captureDraft(recoverySource(), event.draftId,
        stt.draftText(event.draftId))
      return
    }
    recovery.capture(state.text)
  })
  const resetDatabase = stt.resetDatabase
  stt.resetDatabase = async (...args) => {
    const source = recoverySource()
    const result = await resetDatabase(...args)
    recovery.clear(source)
    stt.capturePreferences.set({ captureRequested: false })
    return result
  }
  Object.defineProperty(stt, 'draftRecovery', {
    value: {
      list: () => recovery.list(stt.listDrafts()
        .map(item => stt.draftText(item.id))),
      get available() { return recovery.available },
      restore(id) {
        const value = recovery.restore(id)
        stt.edit(value, { selectionStart: value.length,
          selectionEnd: value.length })
        stt.flushEdit()
        return value
      },
    },
    enumerable: true,
  })
  const selectClipboard = clipboard.select.bind(clipboard)
  clipboard.select = choice => {
    const previous = clipboard.current
    const selected = selectClipboard(choice)
    if (previous !== selected) workspace.publish('native-capabilities')
    return selected
  }
  let closeTail
  let refreshTimer
  const reconnectErrors = new Set([
    'host-instance-changed', 'host-generation-changed',
    'host-transport-failed', 'host-timeout', 'host-closing',
    'host-renewal-busy', 'storage-unavailable',
  ])
  async function refreshStorage() {
    if (closeTail || selection.current !== 'host') return false
    const service = localService
    const persistence = workspace.state.persistence
    if (service && service.snapshot().status !== 'ready') return false
    if ((service || primaryHost) && persistence?.status === 'error' &&
        reconnectErrors.has(persistence.errorCode)) {
      // Revalidate before retrying the current durable snapshot. Never
      // hydrate a peer record over a failed local save.
      const owner = host
      const revision = selectionCommand
      try { await (service ? service.refresh() : probeHost()) }
      catch { return false }
      if (service && service.snapshot().status !== 'ready' || closeTail ||
          selection.current !== 'host' || host !== owner ||
          selectionCommand !== revision) return false
      await workspace.save()
      return workspace.state.persistence.status === 'saved'
    }
    try { return await workspace.refreshExternal() }
    catch (error) {
      if ((service || primaryHost) && reconnectErrors.has(error?.code))
        await (service ? service.refresh() : probeHost()).catch(() => {})
      return false
    }
  }
  // Only real browser documents run a background sync loop.
  function scheduleRefresh() {
    if (closeTail || !scope.document?.visibilityState) return
    refreshTimer = scope.setTimeout(async () => {
      try { await refreshStorage() } catch {}
      scheduleRefresh()
    }, 2000)
  }
  scheduleRefresh()
  function reportVolatile(state) {
    if (selection.current !== 'browser' ||
        state.persistence?.status === 'volatile') return
    workspace.state.persistence = { status: 'volatile', error: persistenceError }
    workspace.publish('persistence-state')
  }
  const unsubscribeVolatile = persistenceError
    ? workspace.subscribe((state, event) => {
      if (event.type === 'persistence-state') reportVolatile(state)
    }) : null
  if (persistenceError) reportVolatile(workspace.state)

  const dispose = stt.dispose
  function ensureOpen() {
    if (stt.state.disposed) throw new Error('Simple STT controller is disposed')
  }
  function close() {
    if (closeTail) return closeTail
    attachmentCommand++
    if (refreshTimer !== undefined) scope.clearTimeout(refreshTimer)
    attachmentAbort?.abort()
    localService?.dispose()
    modelListeners.clear()
    selectionCommand++
    unsubscribeVolatile?.()
    closeTail = (async () => {
      try {
        await dispose()
      } finally {
        recoveryUnsubscribe()
        host?.disconnect()
        await browser.close?.()
      }
    })()
    return closeTail
  }
  Object.defineProperties(stt, {
    providers: {
      value: providerChoices(stt.providers, features), enumerable: true,
    },
    features: { value: features, enumerable: true },
    models: { value: {
      snapshot: () => managedModels,
      subscribe(listener) {
        modelListeners.add(listener)
        return () => modelListeners.delete(listener)
      },
      refresh: refreshModels,
      canWaitForSherpa() {
        if (!managedSherpaEndpoint()) return false
        const state = managedModels?.sherpa?.state
        const service = localService?.snapshot().status
        return ['starting', 'installing'].includes(state) ||
          !state && (Boolean(primaryHost) || ['connecting', 'unavailable']
            .includes(service))
      },
    }, enumerable: true },
    hostedClipboard: { value: hostedClipboard, enumerable: true },
    automaticNativePaste: { value: automaticNativePaste, enumerable: true },
    storage: { value: {
      refresh: refreshStorage,
      get current() { return selection.current },
      get choices() { return selection.choices },
      get capabilities() { return host?.capabilities || [] },
      get url() { return host?.url || '' },
      get ownerId() { return host?.storageId || '' },
      async attach({ url, token, requireProtocol = false }) {
        ensureOpen()
        const command = ++attachmentCommand
        attachmentAbort?.abort()
        const pending = new AbortController()
        attachmentAbort = pending
        if (selection.current === 'host' || clipboard.current === 'host') {
          // An explicit reconnect to the selected endpoint is not a
          // storage switch. Revalidate its existing repository in place.
          if (host?.url === normalizeHostUrl(url) && !token &&
              renewClipboardIdentity && host.identity?.kind === 'daemon') {
            return probeHost()
          }
          throw new Error(
            'Select browser storage and clipboard before changing service',
          )
        }
        if (authorizeHost) await authorizeHost(url)
        ensureOpen()
        if (command !== attachmentCommand) throw attachmentChanged()
        if (selection.current === 'host' || clipboard.current === 'host') {
          throw attachmentChanged()
        }
        let candidate
        try {
          candidate = await connectService({ url, token, requireProtocol,
            beforeRequest: authorizeHost,
            handshakeAuthorized: Boolean(authorizeHost),
            postReads: profile === 'extension' ||
              scope.location?.origin === normalizeHostUrl(url),
            signal: pending.signal, fetch: scope.fetch?.bind(scope) })
        } catch (error) {
          ensureOpen()
          if (command !== attachmentCommand) throw attachmentChanged()
          throw error
        }
        if (stt.state.disposed || command !== attachmentCommand ||
            selection.current === 'host' || clipboard.current === 'host') {
          candidate.disconnect()
          ensureOpen()
          throw attachmentChanged()
        }
        if (!candidate.capabilities.length) {
          candidate.disconnect()
          throw new Error('No supported host capability was granted')
        }
        try {
          if (candidate.capabilities.includes('storage')) {
            selection.attach(candidate.repository)
          } else selection.detach()
        } catch (error) {
          candidate.disconnect()
          throw error
        }
        const previous = host
        host = candidate
        previous?.disconnect()
        publishModels(host.models || null)
        workspace.publish('native-capabilities')
        return { url: host.url, capabilities: host.capabilities,
          identity: host.identity }
      },
      async select(choice, options = {}) {
        ensureOpen()
        if (primaryHost && choice !== 'host')
          throw new Error('This web app uses the server database')
        const command = ++selectionCommand
        const attachment = attachmentCommand
        if (choice === selection.current) return selection.current
        const target = repositoryForChoice(choice, browser, host)
        await switchWorkspaceStorage({
          workspace,
          target,
          workspaceId,
          preserveUnsaved: options.preserveUnsaved === true &&
            choice === 'browser' ? () => recovery.capture(stt.state.text)
            : undefined,
          select: () => {
            ensureOpen()
            if (command !== selectionCommand ||
                attachment !== attachmentCommand ||
                target !== repositoryForChoice(choice, browser, host)) {
              throw selectionChanged()
            }
            selection.select(choice, { decision: 'use-existing' })
          },
        })
        return selection.current
      },
      detach() {
        ensureOpen()
        if (primaryHost) throw new Error('Server storage cannot be detached')
        if (clipboard.current === 'host') {
          throw new Error('Select browser clipboard before disconnecting')
        }
        attachmentCommand++
        attachmentAbort?.abort()
        selectionCommand++
        selection.detach()
        host?.disconnect()
        host = null
        publishModels(null)
        workspace.publish('native-capabilities')
      },
    }, enumerable: true },
    dispose: { value: close },
    close: { value: close },
  })
  function managedSherpaEndpoint() {
    try {
      const url = new URL(stt.preferences.get().sherpaEndpoint)
      return host?.identity?.kind === 'daemon' && url.port === '6006' &&
        url.pathname === '/'
    } catch { return false }
  }
  function managedSherpaCapture() {
    const session = workspace.state.session
    return session?.requested && session.provider === 'sherpa' &&
      managedSherpaEndpoint()
  }
  function reconnectSherpa() {
    if (managedSherpaCapture()) stt.reconnectSpeech('sherpa')
  }
  async function probeHost() {
    ensureOpen()
    if (!host) throw attachmentChanged()
    const owner = host
    const selectionRevision = selectionCommand
    const attachmentRevision = attachmentCommand
    const previousIdentity = JSON.stringify(owner.identity)
    const previousModel = owner.models?.sherpa?.state
    const renew = (renewClipboardIdentity || primaryHost) &&
      (selection.current === 'host' || automaticNativePaste ||
        clipboard.current === 'host' || managedSherpaCapture())
    const result = await owner.probe(renew ? {
      storageSelected: selection.current === 'host',
      canRenew: () => !stt.state.disposed && host === owner &&
        !stt.state.transferring &&
        selectionCommand === selectionRevision &&
        attachmentCommand === attachmentRevision,
    } : {})
    if (host === owner && (previousIdentity !== JSON.stringify(owner.identity) ||
        previousModel === 'ready' && owner.models?.sherpa?.state !== 'ready'))
      reconnectSherpa()
    return result
  }
  if (features.available('ui.localService') || hostedClipboard) {
    Object.defineProperty(stt, 'delivery', {
      value: createHostDeliverySelection(stt), enumerable: true,
    })
    if (allowLocalService && !primaryHost) {
      localService = createLocalService({
        attach: options => stt.storage.attach(options),
        detach: () => stt.storage.detach(),
        probe: probeHost,
        requestPermission: requestHost,
        settings: {
          getItem: key => scope.localStorage?.getItem(key),
          setItem: (key, value) => scope.localStorage?.setItem(key, value),
        },
        normalizeEndpoint: normalizeHostUrl,
        cancelPendingAttachment() {
          attachmentCommand++
          attachmentAbort?.abort()
        },
        schedule: scope.setTimeout.bind(scope),
        cancel: scope.clearTimeout.bind(scope),
      })
      Object.defineProperty(stt, 'localService', {
        value: localService, enumerable: true,
      })
      let previousStatus
      localService.subscribe(state => {
        if (previousStatus === 'ready' && state.status === 'unavailable')
          reconnectSherpa()
        if (state.status === 'ready' && previousStatus !== 'ready')
          stt.history.scheduleIndex()
        previousStatus = state.status
        publishModels(state.status === 'ready' ? host?.models || null : null)
        if (automaticNativePaste) workspace.publish('native-capabilities')
      })
    }
  }
  return stt
}


export { createBrowserStt, LIVE_DATABASE }
