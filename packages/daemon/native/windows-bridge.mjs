// packages/daemon/native/windows-bridge.mjs

import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  splitPasteText,
  isCompletePasteReceipt,
  validUnicode,
  pasteBudget,
  PASTE_HOLD_MS,
  normalizePasteHold,
  STARTUP_TIMEOUT_MS,
  PREPARATION_TIMEOUT_MS,
  STARTUP_ATTEMPTS,
  SHUTDOWN_TIMEOUT_MS,
  WINDOWS_EXIT_TIMEOUT_MS,
} from '../shared/paste-chunks.mjs'
import { WindowsWorkerReplies } from './windows-worker-replies.mjs'
import {
  supportsWindowsBridge,
  windowsLaunch,
  workerCommand,
  workerCleanupCommand,
  requestPayload,
  requestLimit,
  requestTooLargeError,
  copyBytes,
  unavailable,
  startupError,
  startupNative,
  numericExitCode,
  controlledSignal,
  workerExitError,
  withNative,
  translateStartupFailure,
  pendingFailure,
  preparationError,
  busyError,
  MAX_COPY_BYTES,
  MAX_RESPONSE_BYTES,
  STARTUP_STDERR_BYTES,
} from './windows-protocol.mjs'

class WindowsBridge extends WindowsWorkerReplies {
  constructor(opts = {}) {
    super()
    this.platform = opts.platform || process.platform
    this.env = opts.env || process.env
    this.spawn = opts.spawn || spawn
    this.worker = opts.worker || workerCommand
    this.cleanupWorker = opts.cleanupWorker || workerCleanupCommand
    this.startupTimeoutMs = opts.startupTimeoutMs || STARTUP_TIMEOUT_MS
    this.shutdownTimeoutMs = opts.shutdownTimeoutMs || SHUTDOWN_TIMEOUT_MS
    this.windowsExitTimeoutMs = opts.windowsExitTimeoutMs ||
      WINDOWS_EXIT_TIMEOUT_MS
    this.disposal = null
    this.setTimeout = opts.setTimeout || opts.clock?.schedule || setTimeout
    this.clearTimeout = opts.clearTimeout || opts.clock?.cancel || clearTimeout
    this.now = opts.now || (opts.clock ? () => opts.clock.now : Date.now)
    this.current = null
    this.starting = null
    this.cleanup = null
    this.retained = new Set()
    this.pending = null
    this.busy = false
    this.closedError = null
    this.disposed = false
  }
  async capability() {
    if (!supportsWindowsBridge(this.platform, this.env)) {
      return unavailable(
        'Native clipboard requires Windows or WSL with Windows interop',
      )
    }

    try {
      await this.ensureWorker()
    } catch (err) {
      return unavailable(err.message, err)
    }

    return {
      available: true,
      reason: 'Windows PowerShell bridge is available',
    }
  }
  async read() {
    const result = await this.perform('read')
    return result.text
  }
  async paste(text, opts = {}) {
    const chunks = splitPasteText(text, opts.chunkLimit)
    const holdMs = normalizePasteHold(opts.holdMs)
    const result = await this.perform('paste', chunks, holdMs)
    return {
      timing: result.timing,
      ok: true,
      pasted: true,
      acknowledged: true,
      chunkCount: chunks.length,
      deliveredChunks: chunks.length,
      holdMs: result.holdMs,
      protocol: 2,
      bridge: 'windows-powershell',
    }
  }
  async write(text) {
    const bytes = copyBytes(text)
    await this.perform('copy', text)
    return {
      ok: true,
      verified: true,
      transport: 'windows-powershell',
      bytes,
    }
  }
  async perform(operation, value, holdMs = PASTE_HOLD_MS) {
    if (this.busy) throw busyError()
    this.busy = true
    try {
      const started = this.now()
      const record = await this.requireWorker()
      if (operation === 'paste') {
        const ready = this.now()
        const prepared = await this.request('prepare-paste')
        const preparedAt = this.now()
        if (this.disposed || this.current !== record || record.retired) {
          throw preparationError('request_failed')
        }
        const result = await this.request('paste', value, prepared.lease,
          holdMs)
        return { ...result, timing: {
          workerMs: Math.max(0, ready - started),
          prepareMs: Math.max(0, preparedAt - ready),
          firstDispatchMs: result.firstDispatchMs,
          deliveryMs: Math.max(0, this.now() - preparedAt),
        } }
      }
      return await this.request(operation, value)
    } finally {
      this.busy = false
    }
  }
  dispose() {
    if (!this.disposal) {
      this.disposed = true
      this.disposal = this.close()
    }
    return this.disposal
  }
  async close() {
    const err = startupError(
      'NATIVE_BRIDGE_UNAVAILABLE',
      'Windows clipboard bridge has been disposed',
    )
    const starting = this.starting
    if (this.pending) {
      this.finishPending(this.pending,
        pendingFailure(err, this.pending, this.now))
    }
    if (this.current) {
      if (this.current.ready) this.retire(this.current)
      else this.failWorker(this.current, err)
    }
    if (starting) await starting.catch(() => {})
    await this.waitForCleanup()
    if (this.closedError) throw this.closedError
  }
  async requireWorker() {
    if (!supportsWindowsBridge(this.platform, this.env)) {
      throw startupError('NATIVE_BRIDGE_UNAVAILABLE',
        'Native clipboard requires Windows or WSL with Windows interop')
    }
    return this.ensureWorker()
  }
  ensureWorker() {
    if (this.closedError) return Promise.reject(this.closedError)
    if (this.disposed) {
      return Promise.reject(startupError(
        'NATIVE_BRIDGE_UNAVAILABLE',
        'Windows clipboard bridge has been disposed',
      ))
    }
    if (this.current && this.current.ready) return Promise.resolve(this.current)
    if (this.starting) return this.starting

    this.starting = this.waitForCleanup().then(() => {
      if (this.closedError) throw this.closedError
      if (this.disposed) {
        throw startupError(
          'NATIVE_BRIDGE_UNAVAILABLE',
          'Windows clipboard bridge has been disposed',
        )
      }
      return this.warmWorker()
    }).finally(() => {
      this.starting = null
    })
    return this.starting
  }
  async warmWorker() {
    let failure
    for (let attempt = 0; attempt < STARTUP_ATTEMPTS; attempt += 1) {
      try {
        return await this.startWorker()
      } catch (err) {
        failure = translateStartupFailure(err)
        await this.waitForCleanup()
        if (this.closedError) throw this.closedError
        if (this.disposed || failure.code === 'NATIVE_BRIDGE_ACCESS_DENIED')
          break
      }
    }
    throw translateStartupFailure(failure)
  }
  startWorker() {
    return new Promise((resolve, reject) => {
      let args
      try {
        args = this.worker()
      } catch (err) {
        reject(startupError('NATIVE_BRIDGE_UNAVAILABLE',
          'Windows clipboard bridge worker files could not be loaded', err))
        return
      }

      let child
      try {
        const launch = windowsLaunch(this.platform, args)
        child = this.spawn(launch.command, launch.args, {
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        })
      } catch (err) {
        reject(err)
        return
      }

      const record = {
        child,
        ready: false,
        resolve,
        reject,
        startedAt: this.now(),
        stdout: Buffer.alloc(0),
        stdoutBytes: 0,
        stderrBytes: 0,
        startupStderr: '',
        startupStderrBytes: 0,
        startupTimeoutMs: this.startupTimeoutMs,
        timer: null,
      }
      this.current = record
      record.timer = this.setTimeout(() => {
        this.failWorker(record, startupError(
          'NATIVE_BRIDGE_STARTUP_TIMEOUT',
          'Windows clipboard bridge startup timed out; nothing was sent',
        ))
      }, this.startupTimeoutMs)
      this.listen(record)
    })
  }
  listen(record) {
    const { child } = record
    child.on('error', err => {
      // Node supplies no PID if spawning the relay itself failed.
      if (!child.pid && !record.pid) record.launchFailed = true
      this.failWorker(record, err)
    })
    child.on('exit', (code, signal) => {
      this.recordExit(record, code, signal)
      if (!record.retired) this.failWorker(record, workerExitError(record))
    })
    child.on('close', (code, signal) => {
      this.recordExit(record, code, signal)
      this.acknowledge(record)
      if (!record.retired) this.failWorker(record, workerExitError(record))
    })
    child.stdin.on('error', err => this.failWorker(record, err))
    child.stdout.on('data', data => this.readOutput(record, data))
    if (child.stderr) {
      child.stderr.on('data', data => {
        if (record.retired) return
        const output = Buffer.from(data)
        record.stderrBytes += output.length
        if (!record.ready && !record.payloadSent) {
          this.captureStartupStderr(record, output)
        }
        if (record.stderrBytes > MAX_RESPONSE_BYTES) {
          this.failWorker(record, new Error('Bridge diagnostic limit exceeded'))
        }
      })
    }
  }
  readOutput(record, data) {
    // The identity frame may still be draining after exit/retirement.
    if (record.retired && (record.pid || record.cleanupSettled)) return
    const output = Buffer.from(data)
    record.stdoutBytes += output.length
    if (record.stdoutBytes > MAX_RESPONSE_BYTES) {
      this.failWorker(record, new Error('Bridge protocol limit exceeded'))
      return
    }
    record.stdout = Buffer.concat([record.stdout, output])
    if (record.stdout.length > MAX_RESPONSE_BYTES) {
      this.failWorker(record, new Error('Bridge protocol limit exceeded'))
      return
    }

    let newline
    while ((newline = record.stdout.indexOf(10)) !== -1) {
      const line = record.stdout.subarray(0, newline)
      record.stdout = record.stdout.subarray(newline + 1)
      if (line.length > MAX_RESPONSE_BYTES) {
        this.failWorker(record, new Error('Bridge protocol limit exceeded'))
        return
      }
      this.handleMessage(record, line)
      if (record.retired && record.pid) return
    }
  }
  request(operation, value, lease, holdMs = PASTE_HOLD_MS) {
    if (this.pending) return Promise.reject(busyError())
    const record = this.current
    if (this.disposed || !record || !record.ready || record.retired) {
      return Promise.reject(startupError('NATIVE_BRIDGE_STARTUP_FAILED',
        'Windows clipboard bridge is not ready'))
    }

    const id = randomUUID()
    const line = requestPayload(operation, value, id, lease, holdMs)
    if (line.length > requestLimit(operation)) {
      return Promise.reject(requestTooLargeError())
    }
    const timeoutMs = operation === 'prepare-paste'
      ? PREPARATION_TIMEOUT_MS
      : pasteBudget(operation === 'paste' ? value : [])

    return new Promise((resolve, reject) => {
      const pending = {
        chunkCount: operation === 'paste' ? value.length : 0,
        holdMs,
        id,
        operation,
        payloadSent: false,
        record,
        reject,
        resolve,
        startedAt: this.now(),
        timer: null,
        timeoutMs,
      }
      this.pending = pending
      // Limits and delivery diagnostics are per response, not worker lifetime.
      record.stdoutBytes = 0
      record.stderrBytes = 0
      pending.timer = this.setTimeout(() => {
        this.failWorker(record, new Error('Native operation timed out'))
      }, timeoutMs)
      pending.payloadSent = operation !== 'prepare-paste'
      record.payloadSent ||= pending.payloadSent
      try {
        record.child.stdin.write(line, err => {
          if (err) this.failWorker(record, err)
        })
      } catch (err) {
        this.failWorker(record, err)
      }
    })
  }
  recordExit(record, code, signal) {
    const exitCode = numericExitCode(code)
    const exitSignal = controlledSignal(signal)
    if (exitCode !== undefined) record.exitCode = exitCode
    if (exitSignal) record.exitSignal = exitSignal
    if (this.platform === 'linux' && !record.launchFailed &&
        (exitCode !== 0 || exitSignal)) {
      record.requiresWindowsExit = true
    }
  }
  captureStartupStderr(record, output) {
    const remaining = STARTUP_STDERR_BYTES - record.startupStderrBytes
    if (remaining < 1) return
    const captured = output.subarray(0, remaining)
    record.startupStderr += captured.toString('utf8')
    record.startupStderrBytes += captured.length
  }
  finishPending(pending, err, result) {
    if (this.pending !== pending) return
    this.pending = null
    this.clearTimer(pending, 'timer')
    if (err) pending.reject(err)
    else pending.resolve(result)
  }
  failWorker(record, err) {
    if (!record || record.retired) return
    const wasReady = record.ready
    if (!wasReady) {
      this.clearTimer(record, 'timer')
      record.reject(withNative(err, startupNative(record, this.now)))
    }
    if (this.pending && this.pending.record === record) {
      const pending = this.pending
      this.finishPending(pending, pendingFailure(err, pending, this.now))
    }
    this.retire(record)
  }
  clearTimer(owner, key) {
    if (owner[key] === null || owner[key] === undefined) return
    this.clearTimeout(owner[key])
    owner[key] = null
  }
  waitForCleanup() {
    return this.cleanup || Promise.resolve()
  }
}

function createWindowsBridge(opts = {}) {
  return new WindowsBridge(opts)
}

export {
  MAX_COPY_BYTES,
  createWindowsBridge,
  supportsWindowsBridge,
}
