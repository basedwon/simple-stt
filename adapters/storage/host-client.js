// adapters/storage/host-client.js

import { createLedger } from '../../lib/corrections/ledger.js'
import { cloneState, workspaceId } from '../../lib/storage/schema.js'
import {
  isCompletePasteReceipt,
  normalizeChunkLimit,
  requestBudget,
  splitPasteText,
} from '../platform/paste-chunks.js'

const publicErrors = new Set([
  'origin-required', 'origin-not-allowed', 'unauthorized',
  'capability-not-granted',
  'method-not-allowed', 'body-too-large', 'invalid-json', 'text-required',
  'request-aborted', 'host-instance-changed', 'host-generation-changed',
  'host-protocol-mismatch',
  'invalid-paste', 'native-paste-unavailable', 'native-paste-busy',
  'native-paste-shutdown-unconfirmed', 'native-paste-failed',
  'native-paste-uncertain', 'clipboard-unavailable', 'host-closing',
  'workspace-conflict', 'storage-unavailable',
])
const admissionErrors = new Set([
  'origin-required', 'origin-not-allowed', 'unauthorized',
  'capability-not-granted',
  'method-not-allowed', 'body-too-large', 'invalid-json', 'text-required',
  'request-aborted', 'host-instance-changed', 'host-generation-changed',
  'host-protocol-mismatch',
  'invalid-paste', 'native-paste-busy', 'host-closing',
])

async function connectHost(opts = {}) {
  const base = new URL(normalizeHostUrl(opts.url))
  let token = opts.token ?? ''
  const request = opts.fetch || globalThis.fetch
  const postReads = !token || opts.postReads === true
  if (typeof token !== 'string' || token && (token.length < 16 ||
      token.length > 256 || /\s/.test(token))) {
    throw hostError('authorization-token-required')
  }
  let detached = false
  let identity = null
  const requests = new Set()
  async function send(path, method = 'GET', value, options = {}) {
    if (detached) throw hostError('host-detached')
    const controller = new AbortController()
    requests.add(controller)
    const externalAbort = () => controller.abort()
    options.signal?.addEventListener('abort', externalAbort, { once: true })
    if (options.signal?.aborted) controller.abort()
    let rejectAbort
    const aborted = new Promise((resolve, reject) => { rejectAbort = reject })
    const abort = () => rejectAbort(new Error('Host request aborted'))
    controller.signal.addEventListener('abort', abort, { once: true })
    const timer = setTimeout(() => controller.abort(),
      opts.timeout ?? options.timeout ?? 5000)
    const race = work => Promise.race([work, aborted])
    try {
      if (controller.signal.aborted) throw hostError('host-detached')
      if (opts.beforeRequest && !options.authorized) {
        try { await race(opts.beforeRequest(base.origin)) }
        catch (error) {
          if (controller.signal.aborted)
            throw hostError(detached ? 'host-detached' : 'host-timeout')
          throw error
        }
      }
      if (detached || controller.signal.aborted)
        throw hostError('host-detached')
      let response
      try {
        response = await race(request(new URL(path, base), {
          method, credentials: 'omit', redirect: 'error',
          signal: controller.signal,
          headers: {
            ...(token ? { authorization: 'Bearer ' + token } : {}),
            ...(identity && !options.handshake ? {
              'x-simple-stt-instance': identity.instanceId,
              'x-simple-stt-generation': String(identity.generation),
              'x-simple-stt-protocol': String(identity.protocolVersion),
            } : {}),
            ...(value === undefined ? {} :
              { 'content-type': 'application/json' }),
          },
          ...(value === undefined ? {} : { body: JSON.stringify(value) }),
        }))
      } catch {
        throw hostError(detached ? 'host-detached' :
          controller.signal.aborted ? 'host-timeout' : 'host-transport-failed',
        { uncertain: options.mayDeliver })
      }
      if (detached || controller.signal.aborted)
        throw hostError(detached ? 'host-detached' : 'host-timeout',
          { uncertain: options.mayDeliver })
      if (!response || typeof response.status !== 'number' ||
          typeof response.ok !== 'boolean') {
        throw hostError('host-response-invalid',
          { uncertain: options.mayDeliver })
      }
      let body
      if (response.status !== 204) {
        try {
          body = await race(response.json())
        } catch {
          const code = detached ? 'host-detached' :
            controller.signal.aborted ? 'host-timeout' : 'host-response-invalid'
          throw hostError(code, { status: response.status,
            uncertain: options.mayDeliver })
        }
      }
      if (detached || controller.signal.aborted)
        throw hostError(detached ? 'host-detached' : 'host-timeout',
          { uncertain: options.mayDeliver })
      if (!response.ok) {
        // Only known protocol codes cross the boundary, never arbitrary
        // response text, native diagnostics or private clipboard content.
        // Some local hosts deny foreign origins on undeclared paths. Recognize only
        // its exact read-only capability probe failure, never a denied write.
        const discoveryDenied = path === '/api/capabilities' && !identity &&
          response.status === 403 && body?.error?.code === 'ORIGIN_DENIED'
        const code = discoveryDenied ? 'host-discovery-route-denied'
          : publicErrors.has(body?.error)
            ? body.error : 'host-operation-failed'
        const notDelivered = publicErrors.has(code) &&
          (body?.deliveryUncertain === false || admissionErrors.has(code))
        throw hostError(code, {
          status: response.status,
          uncertain: options.mayDeliver && !notDelivered,
          native: ['native-paste-unavailable', 'native-paste-busy',
            'native-paste-shutdown-unconfirmed', 'native-paste-failed',
            'native-paste-uncertain', 'clipboard-unavailable'].includes(code)
            ? nativeDiagnostic(body?.native) : null,
        })
      }
      return response.status === 204 ? null : body
    } finally {
      clearTimeout(timer)
      controller.signal.removeEventListener('abort', abort)
      options.signal?.removeEventListener('abort', externalAbort)
      requests.delete(controller)
    }
  }
  // Extension and same-origin GET requests may omit Origin. Fixed POST
  // read routes let the browser supply it without weakening host admission.
  async function read(path, options) {
    const route = postReads && path !== '/api/capabilities'
      ? path + '/read' : path
    try {
      return await send(route, postReads ? 'POST' : 'GET', undefined, options)
    } catch (error) {
      if (postReads && [404, 405].includes(error.status) &&
          ['method-not-allowed', 'host-operation-failed'].includes(error.code))
        throw hostError('host-update-required', { status: error.status })
      throw error
    }
  }
  const declared = await read('/api/capabilities',
    { signal: opts.signal, authorized: opts.handshakeAuthorized })
  identity = serviceIdentity(declared, opts.requireProtocol)
  let storageId = workspaceOwner(declared)
  let models = managedModelStatus(declared?.models)
  const capabilities = Array.isArray(declared?.capabilities)
    ? [...new Set(declared.capabilities.filter(name =>
      ['storage', 'clipboard', 'native-paste'].includes(name)))] : []
  function requireCapability(name) {
    if (detached) throw hostError('host-detached')
    if (!capabilities.includes(name))
      throw hostError('capability-not-granted')
  }
  function disconnect() {
    detached = true
    token = ''
    for (const controller of requests) controller.abort()
  }
  const revisions = new Map()
  const correctionBases = new Map()
  const correctionSync = declared?.correctionFieldSync === 1
  const correctionFields = ['enabled', 'vocabulary', 'rules', 'learner',
    'entries']
  function correctionShape(state) {
    const ledger = createLedger(state?.corrections)
    return Object.fromEntries(correctionFields.map(key =>
      [key, JSON.stringify(ledger[key])]))
  }
  function rememberCorrections(id, state) {
    if (correctionSync) correctionBases.set(id, correctionShape(state))
  }
  function preserveFields(id, state) {
    const before = correctionBases.get(id)
    if (!correctionSync || !before || !state?.corrections) return []
    const next = correctionShape(state)
    return correctionFields.filter(key => before[key] === next[key])
  }
  function rememberSave(id, state, result, preserved = []) {
    rememberCorrections(id, state)
    // If a newer peer's corrections survived this save, do not acknowledge
    // the new revision until the idle client actually hydrates that record.
    const changed = result?.correctionFieldsPreserved ||
      (result?.state && preserved.some(key =>
        JSON.stringify(result.state.corrections?.[key]) !==
        JSON.stringify(state.corrections?.[key])))
    if (!changed) rememberRevision(id, result?.revision)
    else revisions.delete(id)
  }
  const latestWrites = declared?.workspaceSync === 1
  function rememberRevision(id, value) {
    if (Number.isSafeInteger(value) && value >= 0) revisions.set(id, value)
  }
  const repository = {
    identity: 'host:' + base.origin,
    ...(latestWrites ? {
      commitHistory: true,
      async syncRecord(id = 'default') {
        requireCapability('storage')
        const route = '/api/workspaces/' + workspaceId(id)
        const head = await read(route + '/revision')
        if (head.revision === revisions.get(id)) return null
        const record = await read(route)
        return { state: cloneState(record.state || {}), revision: record.revision }
      },
      acceptRevision(id, revision, state) {
        rememberRevision(id, revision)
        if (state) rememberCorrections(id, state)
      },
    } : {}),
    async load (id = 'default') {
      requireCapability('storage')
      const result = await read('/api/workspaces/' + workspaceId(id))
      rememberRevision(id, result.revision)
      rememberCorrections(id, result.state)
      return result.state === null ? null : cloneState(result.state)
    },
    async save (id, state, options = {}) {
      requireCapability('storage')
      const expectedRevision = options.expectedRevision ?? (latestWrites ? undefined : revisions.get(id))
      const preserved = preserveFields(id, state)
      const result = await send('/api/workspaces/' + workspaceId(id), 'PUT', {
        state: cloneState(state),
        ...(latestWrites ? { writePolicy: 'latest',
          ...(options.retained?.length ? { retained: options.retained } : {}),
          ...(options.checkpoint ? { checkpoint: true } : {}),
          ...(preserved.length ? { preserveCorrectionFields: preserved } : {}),
        } : {}),
        ...(expectedRevision === undefined ? {} : { expectedRevision }),
      })
      rememberSave(id, state, result, preserved)
    },
    close: disconnect,
  }
  const invoke = async (id, action, ...args) => {
    requireCapability('storage')
    const body = await send('/api/workspaces/' + workspaceId(id) + '/ops',
      'POST', { action, args }, { timeout: 30000 })
    return body.value
  }
  if (opts.fullStorage) {
    repository.loadRecord = async (id = 'default') => {
      const result = await invoke(id, 'loadRecord')
      rememberRevision(id, result?.revision ?? 0)
      rememberCorrections(id, result?.state)
      return result
    }
    repository.save = async (id, state, options = {}) => {
      const expectedRevision = options.expectedRevision ?? (latestWrites ? undefined : revisions.get(id))
      const preserved = preserveFields(id, state)
      const result = await invoke(id, 'save', cloneState(state), {
        ...options, ...(preserved.length ? { preserveCorrectionFields: preserved } : {}), ...(expectedRevision === undefined ? {} : { expectedRevision }),
      })
      rememberSave(id, state, result, preserved)
      return result
    }
    repository.export = id => invoke(id, 'export')
    repository.import = async (value, options = {}) => {
      const id = options.id || 'default'
      const result = await invoke(id, 'import', value, options)
      correctionBases.delete(id)
      rememberRevision(id, result?.revision)
      return result
    }
    repository.remove = async id => {
      const result = await invoke(id, 'remove')
      correctionBases.delete(id)
      rememberRevision(id, 0)
      return result
    }
    repository.reset = async options => {
      const result = await invoke('default', 'reset', options)
      revisions.clear()
      correctionBases.clear()
      return result
    }
  }
  if (opts.fullStorage || declared?.historyApi === 1) {
    repository.history = (id = 'default') => {
      const call = (action, ...args) => {
        while (args.length && args[args.length - 1] === undefined) args.pop()
        return invoke(id, 'history.' + action, ...args)
      }
      const methods = (prefix, names) => Object.fromEntries(names.map(name =>
        [name, (...args) => call(prefix + name, ...args)]))
      return {
        ...methods('', ['get', 'put', 'update', 'remove', 'list', 'exportAll']),
        settings: methods('settings.', ['get', 'put']),
        projection: {
          ...methods('projection.', ['clear']),
          async get(key) {
            const result = await call('projection.get', key)
            if (result?.chunks) for (const chunk of result.chunks) {
              if (Array.isArray(chunk.vector))
                chunk.vector = Float32Array.from(chunk.vector)
            }
            return result
          },
          put(key, value, text) {
            const captured = value?.chunks ? { ...value,
              chunks: value.chunks.map(chunk => ({ ...chunk,
                vector: chunk.vector instanceof Float32Array
                  ? Array.from(chunk.vector) : chunk.vector,
              })) } : value
            return call('projection.put', key, captured, text)
          },
        },
        async *scan(options = {}) {
          let offset = 0
          do {
            const page = await call('scan', options, offset)
            yield* page.items
            offset = page.next
          } while (offset !== null)
        },
      }
    }
  }
  return {
    url: base.origin, capabilities, repository,
    get identity() { return identity },
    get storageId() { return storageId },
    get models() { return models },
    async probe(options = {}) {
      // Discovery is authenticated at the same authorized endpoint.
      // Only an idle caller may renew its process fence; an attached
      // workspace additionally requires the same durable database ID.
      const renew = !token && identity?.kind === 'daemon' &&
        typeof options.canRenew === 'function'
      const current = await read('/api/capabilities', {
        handshake: renew,
      })
      const next = serviceIdentity(current, opts.requireProtocol)
      if (!Array.isArray(current?.capabilities) ||
          capabilities.some(name => !current.capabilities.includes(name)))
        throw hostError('capability-not-granted')
      if (options.storageSelected && storageId &&
          workspaceOwner(current) !== storageId)
        throw hostError('host-instance-changed')
      if (JSON.stringify(next) !== JSON.stringify(identity)) {
        if (!renew || next?.kind !== identity.kind ||
            (options.storageSelected && (!storageId ||
              workspaceOwner(current) !== storageId)))
          throw hostError('host-instance-changed')
        if (requests.size || !options.canRenew())
          throw hostError('host-renewal-busy')
        // Adopt only a validated new descriptor, never a pending write.
        // Do not acquire any additional capabilities on renewal.
        identity = next
        const nextStorageId = workspaceOwner(current)
        if (nextStorageId !== storageId) correctionBases.clear()
        storageId = nextStorageId
        revisions.clear()
      }
      models = managedModelStatus(current.models)
      return { url: base.origin, capabilities: [...capabilities], identity,
        ...(models ? { models } : {}) }
    },
    clipboard: {
      get supportsPaste() {
        return !detached && capabilities.includes('clipboard') &&
          capabilities.includes('native-paste')
      },
      async read () {
        requireCapability('clipboard')
        const result = await read('/api/clipboard',
          { timeout: requestBudget() })
        if (typeof result?.text !== 'string')
          throw hostError('host-response-invalid')
        return result.text
      },
      async write (text) {
        requireCapability('clipboard')
        await send('/api/clipboard', 'PUT', { text: String(text) },
          { timeout: requestBudget(), mayDeliver: true })
      },
      async paste (text, options = {}) {
        requireCapability('clipboard')
        requireCapability('native-paste')
        if (typeof text !== 'string' || !text.trim())
          throw hostError('invalid-paste')
        const chunkLimit = normalizeChunkLimit(options.chunkLimit)
        const chunks = splitPasteText(text, chunkLimit)
        const result = await send('/api/clipboard/paste', 'POST',
          { text, chunkLimit },
          { timeout: requestBudget(chunks), mayDeliver: true })
        if (!isCompletePasteReceipt(result, chunks.length))
          throw hostError('host-response-invalid', { uncertain: true })
        return {
          ok: true, pasted: true, acknowledged: true,
          chunkCount: result.chunkCount,
        }
      },
    },
    disconnect,
  }
}

function workspaceOwner(value) {
  return /^[a-f0-9-]{36}$/.test(value?.storageId || '')
    ? value.storageId : null
}

function managedModelStatus(value) {
  if (!value || typeof value !== 'object') return null
  const states = ['ready', 'starting', 'stopped', 'not-installed',
    'installing', 'error', 'unauthorized']
  const result = {}
  for (const [name, variants] of [
    ['sherpa', ['compact', 'punct']], ['piper', ['piper']],
    ['kokoro-server', ['kokoro-server']],
  ]) {
    const item = value[name]
    if (!states.includes(item?.state)) continue
    if (item.state === 'unauthorized') result[name] = { state: item.state }
    else if (variants.includes(item.variant))
      result[name] = { state: item.state, variant: item.variant,
        ...(name === 'kokoro-server' && item.state === 'ready' &&
          ['gpu', 'cpu'].includes(item.backend) ? { backend: item.backend } : {}) }
  }
  return result
}

function serviceIdentity(value, required = false) {
  if (!required && value?.service === undefined) return null
  if (value?.service !== 'simple-stt-local-service' ||
      value.protocolVersion !== 1 ||
      !['daemon', 'desktop'].includes(value.kind) ||
      !/^[a-zA-Z0-9_-]{8,128}$/.test(value.instanceId || '') ||
      !Number.isSafeInteger(value.generation) || value.generation < 1) {
    throw hostError('host-protocol-mismatch')
  }
  return Object.freeze({ service: value.service,
    protocolVersion: value.protocolVersion, instanceId: value.instanceId,
    generation: value.generation, kind: value.kind })
}

function normalizeHostUrl(value) {
  const url = new URL(value)
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]']
    .includes(url.hostname) || url.username || url.password ||
    url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Host connection requires an explicit loopback origin')
  }
  return url.origin
}

const nativeMessages = Object.freeze({
  'access-denied': 'Windows denied the native operation',
  'interop-unavailable': 'The Windows bridge is unavailable from WSL',
  'powershell-missing': 'Windows PowerShell was not found',
  'startup-timeout': 'The Windows worker did not become ready in time',
  'startup-failed': 'The Windows worker could not start',
  'target-unavailable': 'Windows could not identify the destination window',
  'target-changed': 'The foreground window changed during paste',
  'clipboard-unavailable': 'Windows clipboard access is unavailable',
  'clipboard-changed': 'Another app changed the clipboard during paste',
  'input-blocked': 'The shortcut keys are still held',
  'input-unconfirmed': 'Windows did not confirm the paste keystroke',
  'preparation-failed': 'The Windows worker could not prepare the paste',
  'delivery-unconfirmed': 'The native paste was not confirmed',
  'shutdown-unconfirmed': 'Exit of the previous Windows worker is unconfirmed',
  'busy': 'A native operation is already in progress',
  'copy-failed': 'Windows could not copy the text',
  'copy-unconfirmed': 'Windows did not confirm the copy',
  'read-failed': 'Windows could not read the clipboard',
})

function nativeDiagnostic(value) {
  if (!value || typeof value !== 'object' ||
      !Object.hasOwn(nativeMessages, value.code) ||
      !['startup', 'preparation', 'delivery', 'shutdown', 'admission',
        'copy', 'read'].includes(value.stage)) return null
  const result = { code: value.code, stage: value.stage }
  for (const key of ['exitCode', 'elapsedMs', 'timeoutMs', 'deliveredChunks']) {
    if (Number.isSafeInteger(value[key]) && value[key] >= 0 &&
        value[key] <= (key === 'deliveredChunks' ? 500 : 0xffffffff))
      result[key] = value[key]
  }
  if (typeof value.submitted === 'boolean')
    result.submitted = value.submitted
  return Object.freeze(result)
}

function hostError(code, options = {}) {
  const messages = {
    'authorization-token-required':
      'Enter a valid local service authorization token',
    'host-instance-changed': 'Local service owner changed; connect again',
    'host-generation-changed': 'Local service restarted; connect again',
    'host-protocol-mismatch': 'Local service protocol is incompatible',
    'host-update-required':
      'Update the local service to support this app, then connect again',
    'unauthorized': 'Local service authorization required',
    'origin-required': 'The browser sent no app origin; reload the updated app' +
      ' and connect again',
    'origin-not-allowed': 'Allow this app origin in the local service',
    'host-transport-failed': 'Local service is unavailable',
    'host-detached': 'Host connection is detached',
    'workspace-conflict': 'Workspace changed in another client. ' +
      'Your draft was not overwritten; recover or switch storage before retrying.',
    'host-renewal-busy': 'Waiting for current local service operation',
    'host-timeout': 'Host operation timed out',
    'host-response-invalid': 'Host returned an invalid acknowledgement',
    'host-discovery-route-denied': 'Service discovery route denied this origin',
    'capability-not-granted': 'Host capability not granted',
    'invalid-paste': 'Native paste requires nonempty text',
    'native-paste-unavailable': 'Native paste is unavailable; see service logs (L)',
    'native-paste-busy': 'A native operation is already in progress',
    'native-paste-shutdown-unconfirmed':
      'Windows worker exit is unconfirmed; see service logs (L)',
    'native-paste-failed': 'Native paste failed; see service logs (L)',
    'native-paste-uncertain':
      'Paste was not confirmed; check the destination and service logs (L)',
    'clipboard-unavailable': 'Clipboard is unavailable; see service logs (L)',
  }
  const native = options.native
  const detail = native ? nativeMessages[native.code] +
    '; see service logs (L)' : messages[code]
  const error = new Error(detail || (options.status
    ? 'Host operation failed (HTTP ' + options.status + ')'
    : 'Host operation failed'))
  error.code = code
  if (native) error.native = native
  if (options.status) error.status = options.status
  error.deliveryUncertain = Boolean(options.uncertain)
  return error
}

export { connectHost, normalizeHostUrl }
