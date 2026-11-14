// lib/speech/session.js

import { normalizeEvent } from './provider.js'

const fatalCodes = new Set([
  'permission-denied', 'not-allowed', 'browser-service-unavailable', 'unavailable',
  'model-missing', 'model-checksum',
])

function timeoutFor(provider, name, fallback) {
  const value = provider.timeouts?.[name]
  if (value === null || value === 0) return null
  return Number.isFinite(value) && value > 0 ? value : fallback
}

function createSession({ registry, onEvent = () => {}, onState = () => {},
  schedule = setTimeout, cancel = clearTimeout, startTimeout = 10000,
  resultTimeout = 18000, stopTimeout = 2000,
  identify = () => globalThis.crypto.randomUUID() } = {}) {
  const state = {
    status: 'stopped', provider: null, recording: false,
    permission: 'unknown', error: null, retries: 0, requested: false,
  }
  let generation = 0
  let attempt = null
  let retryTimer = null
  let watchdog = null
  let stopTail = null
  let disposed = false
  let closing = false
  let command = 0
  let captureController = null
  let sequence = 0
  let capture = 0
  const ownerId = identify()
  const finals = new Set()
  const refinements = new Map()
  let overloadStreak = 0
  let lastOverload = 0

  function update(patch) {
    if (!Object.keys(patch).some(key => state[key] !== patch[key])) return
    Object.assign(state, patch)
    onState({ ...state })
  }

  function clearTimers() {
    if (retryTimer !== null) cancel(retryTimer)
    if (watchdog !== null) cancel(watchdog)
    retryTimer = null
    watchdog = null
  }

  function invoke(fn) {
    try {
      return fn?.()
    } catch {
      return null
    }
  }

  function settle(value, timeout) {
    if (!value || typeof value.then !== 'function') {
      return Promise.resolve(value)
    }
    if (!Number.isFinite(timeout) || timeout <= 0) {
      return Promise.resolve(value).catch(() => {})
    }
    return new Promise(resolve => {
      let finished = false
      const finish = () => {
        if (finished) return
        finished = true
        cancel(timer)
        resolve()
      }
      const timer = schedule(finish, timeout)
      Promise.resolve(value).catch(() => {}).then(finish)
    })
  }

  function waitFor(value, signal, retired = () => {}) {
    return new Promise((resolve, reject) => {
      let finished = false
      const finish = (error, result) => {
        if (finished) return
        finished = true
        signal.removeEventListener('abort', aborted)
        if (error) reject(error)
        else resolve(result)
      }
      const aborted = () => finish(
        Object.assign(new Error('Recognition attempt retired'), {
          name: 'AbortError',
        }),
      )
      if (signal.aborted) aborted()
      else signal.addEventListener('abort', aborted, { once: true })
      Promise.resolve(value).then(result => {
        if (finished) {
          if (signal.aborted) retired(result)
          return
        }
        finish(null, result)
      }, error => finish(error))
    })
  }

  function discard() {
    generation += 1
    clearTimers()
    const old = attempt
    attempt = null
    if (!old) return
    old.draining = false
    old.controller.abort()
    void settle(invoke(() => old.engine?.stop()), null)
    void settle(invoke(() => old.engine?.dispose()), null)
  }

  function arm(epoch, delay, code) {
    if (epoch !== generation || !state.requested || disposed || closing) return
    if (watchdog !== null) cancel(watchdog)
    watchdog = null
    if (!Number.isFinite(delay) || delay <= 0) return
    watchdog = schedule(() => {
      if (epoch === generation) recover({ code })
    }, delay)
  }

  function recover(error = {}) {
    if (!state.requested || disposed) return
    const name = error.cause?.name || error.name
    const code = ['NotAllowedError', 'SecurityError'].includes(name)
      ? 'permission-denied'
      : ['NotFoundError', 'NotReadableError', 'OverconstrainedError']
        .includes(name) ? 'audio-capture'
        : name === 'NotSupportedError' ? 'unavailable'
          : typeof error.code === 'string' ? error.code : 'provider-error'
    const timestamp = Date.now()
    if (code === 'overloaded') {
      if (lastOverload && timestamp - lastOverload > 60000)
        overloadStreak = 0
      lastOverload = timestamp
      overloadStreak += 1
    }
    const retries = state.retries + (code === 'no-speech' ? 0 : 1)
    const fatal = fatalCodes.has(code)
    if (fatal) captureController?.abort()
    discard()
    const epoch = generation
    const intent = captureController
    update({
      status: fatal ? 'error' : 'recovering', recording: false,
      permission: code === 'permission-denied' || code === 'not-allowed'
        ? 'denied' : state.permission,
      error: {
        code, retryable: !fatal,
        ...(error.reason ? { reason: String(error.reason).slice(0, 500) } : {}),
      }, retries,
      requested: !fatal,
    })
    if (fatal || epoch !== generation || intent !== captureController ||
        !state.requested || disposed || closing) return
    const base = code === 'network' ? 900 : 400
    // Repeated overloaded-worker restarts must not hammer an already
    // saturated CPU. Keep a separate streak even when interim text resets
    // normal retry counters, with a 30-second capped backoff.
    const attempt = code === 'overloaded' ? overloadStreak : retries
    const delay = Math.min(30000, base * 2 ** Math.min(attempt - 1, 8))
    retryTimer = schedule(() => {
      if (epoch !== generation || intent !== captureController ||
          intent?.signal.aborted || !state.requested || disposed) return
      retryTimer = null
      void launch()
    }, Math.max(base, delay))
  }

  async function launch() {
    if (!state.requested || disposed || closing) return
    discard()
    const epoch = generation
    const intent = captureController
    const provider = registry.get(state.provider)
    const controller = new AbortController()
    const current = {
      controller, engine: null, draining: false, started: false,
    }
    attempt = current
    update({ status: 'loading', recording: false })
    arm(epoch, timeoutFor(provider, 'start', startTimeout), 'start-timeout')
    const live = ({ draining = false } = {}) => epoch === generation &&
      attempt === current && !disposed && (state.requested ||
        (draining && current.draining))
    const context = {
      signal: controller.signal,
      captureSignal: intent.signal,
      onStart () {
        if (!live() || current.started) return
        current.started = true
        update({ status: 'listening', recording: true,
          permission: 'granted' })
        arm(epoch, timeoutFor(provider, 'result', resultTimeout),
          'result-timeout')
      },
      onEvent (raw) {
        if (!live({ draining: true })) return
        if (!state.requested && raw?.type !== 'final') return
        const event = normalizeEvent(raw, {
          provider: provider.id,
          sessionId: `${ownerId}:${provider.id}:${capture}`,
          simulation: provider.simulation, sequence: ++sequence,
        })
        if (!event) return
        const key = `${capture}:${provider.id}:${event.id}`
        if (event.type === 'final') {
          if (finals.has(key)) return
          finals.add(key)
        }
        if (event.type === 'refinement') {
          if (refinements.get(key) === event.text) return
          refinements.set(key, event.text)
        }
        if (state.requested && event.text.trim()) {
          current.started = true
          update({ status: 'listening', recording: true,
            permission: 'granted', retries: 0, error: null })
          arm(epoch, timeoutFor(provider, 'result', resultTimeout),
            'result-timeout')
        }
        if (!live({ draining: true })) return
        if (!state.requested) {
          if (event.type !== 'final') return
          event.literal = true
        }
        onEvent(event)
      },
      onError (error) {
        if (live()) recover(error)
        else if (live({ draining: true })) update({
          error: {
            code: error?.code || 'provider-error', retryable: false,
            ...(error?.reason ? {
              reason: String(error.reason).slice(0, 500),
            } : {}),
          },
        })
      },
      onEnd () {
        if (live()) recover({ code: 'no-speech' })
      },
    }
    if (!live()) return
    try {
      current.engine = await waitFor(provider.create(context),
        controller.signal, engine => {
          void settle(invoke(() => engine?.dispose()), null)
        })
      if (!live()) {
        await settle(invoke(() => current.engine?.dispose()), null)
        return
      }
      await waitFor(current.engine.start(), controller.signal)
    } catch (error) {
      if (live()) recover({
        code: error.code, name: error.name, cause: error.cause,
        reason: error.message,
      })
    }
  }

  async function start(id = state.provider || 'whistle') {
    if (disposed || closing) throw new Error('Session is disposed')
    registry.get(id)
    if (state.requested && state.provider === id) return
    const request = ++command
    captureController?.abort()
    if (request !== command) return
    captureController = new AbortController()
    discard()
    stopTail = null
    overloadStreak = 0
    lastOverload = 0
    capture += 1
    finals.clear()
    refinements.clear()
    update({ provider: id, requested: true, retries: 0, error: null })
    if (request === command) await launch()
  }

  function stop({ drain = true } = {}) {
    const request = ++command
    const current = attempt
    const epoch = generation
    captureController?.abort()
    if (request !== command) return Promise.resolve()
    if (stopTail) return stopTail
    update({ status: 'stopping', requested: false, recording: false })
    if (request !== command || epoch !== generation || attempt !== current) {
      return Promise.resolve()
    }
    clearTimers()
    if (!drain || !current?.engine) {
      discard()
      update({ status: 'stopped' })
      return Promise.resolve()
    }
    current.draining = true
    const timeout = timeoutFor(registry.get(state.provider), 'stop', stopTimeout)
    const stopped = invoke(() => current.engine?.stop())
    if (attempt !== current || generation !== epoch) {
      return settle(stopped, timeout)
    }
    if (!stopped || typeof stopped.then !== 'function') {
      current.draining = false
      attempt = null
      generation += 1
      current.controller.abort()
      void settle(invoke(() => current.engine?.dispose()), null)
      update({ status: 'stopped' })
      return Promise.resolve()
    }
    const stopping = (async () => {
      await settle(stopped, timeout)
      if (attempt !== current || generation !== epoch || disposed) return
      current.draining = false
      attempt = null
      generation += 1
      current.controller.abort()
      await settle(invoke(() => current.engine?.dispose()), timeout)
      if (!disposed && !state.requested && state.status === 'stopping') {
        update({ status: 'stopped' })
      }
    })()
    const tail = stopping.finally(() => {
      if (stopTail === tail) stopTail = null
    })
    stopTail = tail
    return tail
  }

  return {
    state, start, stop,
    reconnect(id) {
      if (!state.requested || state.provider !== id ||
          state.status !== 'listening' || disposed || closing) return false
      if (attempt?.engine?.interrupt?.()) return true
      recover({ code: 'network', reason: 'Recognition service restarted' })
      return true
    },
    async switchProvider(id) {
      registry.get(id)
      if (disposed || closing) throw new Error('Session is disposed')
      const restart = state.requested
      const request = command + 1
      await stop({ drain: false })
      if (command !== request || disposed || closing) return
      update({ provider: id, status: 'ready', error: null })
      if (restart && request === command && !disposed && !closing) {
        await start(id)
      }
    },
    async dispose() {
      closing = true
      await stop()
      disposed = true
    },
  }
}

export { createSession }
