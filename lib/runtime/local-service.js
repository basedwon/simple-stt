// lib/runtime/local-service.js

const ENDPOINT_KEY = 'simple-stt-local-service-endpoint-v1'
const AUTH_ERRORS = new Set([
  'unauthorized', 'origin-required', 'origin-not-allowed',
  'host-permission-denied',
  'capability-not-granted', 'authorization-token-required',
])
const IDENTITY_ERRORS = new Set([
  'host-instance-changed', 'host-generation-changed', 'host-protocol-mismatch',
  'host-update-required',
])

function createLocalService({ attach, probe, detach, requestPermission,
  cancelPendingAttachment, settings, normalizeEndpoint = value => value,
  schedule = setTimeout, cancel = clearTimeout,
  interval = 5000, maximumDelay = 10000 } = {}) {
  const listeners = new Set()
  let state = { status: 'disconnected', url: '', capabilities: [],
    identity: null, error: '' }
  let epoch = 0
  let timer
  let credentials
  let attached = false
  let requested = false
  let disposed = false
  let failures = 0
  let checking
  try {
    const saved = settings?.getItem(ENDPOINT_KEY)
    if (saved) state.url = normalizeEndpoint(saved)
  } catch {}
  const snapshot = () => ({ ...state, capabilities: [...state.capabilities] })
  function publish(value) {
    state = { ...state, ...value }
    for (const listener of listeners) listener(snapshot())
  }
  function clearTimer() {
    if (timer !== undefined) cancel(timer)
    timer = undefined
  }
  function later(command, delay) {
    clearTimer()
    if (disposed || !requested || command !== epoch) return
    timer = schedule(() => {
      timer = undefined
      void check(command).catch(() => {})
    }, delay)
    timer?.unref?.()
  }
  function check(command) {
    if (checking?.command === command) return checking.task
    const task = checkOnce(command)
    checking = { command, task }
    const clear = () => {
      if (checking?.task === task) checking = null
    }
    task.then(clear, clear)
    return task
  }
  async function checkOnce(command) {
    if (disposed || !requested || command !== epoch) return
    try {
      const result = attached ? await probe() :
        await attach({ ...credentials, requireProtocol: true })
      if (disposed || !requested || command !== epoch) return
      attached = true
      failures = 0
      publish({ ...result, status: 'ready', error: '' })
      try {
        if (settings?.getItem(ENDPOINT_KEY) !== result.url)
          settings?.setItem(ENDPOINT_KEY, result.url)
      } catch {}
      later(command, interval)
      return snapshot()
    } catch (error) {
      if (disposed || !requested || command !== epoch) return
      const unauthorized = AUTH_ERRORS.has(error?.code)
      const incompatible = IDENTITY_ERRORS.has(error?.code)
      const status = unauthorized ? 'unauthorized' :
        incompatible ? 'incompatible' : 'unavailable'
      publish({ status, capabilities: [],
        error: error?.code || 'service-unavailable' })
      if (unauthorized || incompatible) {
        requested = false
        credentials = null
      } else if (['host-timeout', 'host-transport-failed', 'host-closing',
        'host-renewal-busy', 'request-aborted']
        .includes(error?.code) || [502, 503, 504].includes(error?.status)) {
        failures = Math.min(failures + 1, 6)
        later(command, Math.min(maximumDelay, 1000 * 2 ** (failures - 1)))
      } else {
        requested = false
        credentials = null
      }
      throw error
    }
  }
  async function connect(options, restore = false) {
    const { token } = options
    let url = options.url
    if (disposed) throw new Error('Local service connection is closed')
    url = normalizeEndpoint(url)
    cancelPendingAttachment?.()
    // Permission requests run directly from the explicit Connect gesture.
    // Restore uses the existing granted host permission, checked by
    // storage.attach. Only an explicit Connect may prompt for a grant.
    const permission = restore ? undefined : requestPermission?.(url)
    const command = ++epoch
    clearTimer()
    requested = true
    attached = false
    credentials = { url, token }
    failures = 0
    publish({ status: 'connecting', url, capabilities: [], identity: null,
      error: '' })
    try {
      await permission
      if (disposed || !requested || command !== epoch) return
      return await check(command)
    } catch (error) {
      if (command === epoch && state.status === 'connecting') {
        requested = false
        credentials = null
        publish({ status: 'unauthorized', error: error?.code ||
          'host-permission-denied' })
      }
      throw error
    }
  }

  return {
    mode: 'client', snapshot,
    refresh: () => requested && !disposed ? check(epoch) : snapshot(),
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    connect: options => connect(options),
    restore: url => connect({ url, token: '' }, true),
    disconnect() {
      // Selection guards run before changing the connection state. Source
      // custody stays explicit; disconnect never switches the user's store.
      detach()
      epoch++
      requested = false
      attached = false
      credentials = null
      clearTimer()
      publish({ status: 'disconnected', capabilities: [], identity: null,
        error: '' })
    },
    dispose() {
      disposed = true
      epoch++
      requested = false
      credentials = null
      clearTimer()
      listeners.clear()
      // The runtime drains its pending saves before disconnecting the host.
    },
  }
}

export { createLocalService }
