// packages/daemon/native/windows-worker-replies.mjs

// Worker messages and exit attestation share their protocol boundary.
import { POST_KILL_TIMEOUT_MS } from '../shared/paste-chunks.mjs'
import {
  windowsLaunch,
  decodeText,
  validPid,
  validStartedAt,
  readyMessage,
  exitMessage,
  preparedMessage,
  pasteMessage,
  errorMessage,
  deliveryNative,
  copyNative,
  deliveryError,
  targetChangedError,
  clipboardChangedError,
  preparationError,
  copyFailedError,
  copyUnconfirmedError,
  readError,
  startupError,
  numericExitCode,
  controlledSignal,
} from './windows-protocol.mjs'

class WindowsWorkerReplies {
  handleMessage(record, line) {
    let message
    try {
      message = JSON.parse(line.toString('utf8'))
    } catch {
      this.failWorker(record, new Error('Bridge protocol failed'))
      return
    }

    if (!record.ready || record.retired) {
      const identity = readyMessage(message, 'worker-identity')
      const ready = readyMessage(message)
      if ((!identity && !ready) || (record.pid &&
          (record.pid !== message.pid ||
           record.workerStartedAt !== message.startedAt))) {
        if (!record.retired)
          this.failWorker(record, new Error('Bridge startup identity invalid'))
        return
      }
      record.pid = message.pid
      record.workerStartedAt = message.startedAt
      if (record.retired) {
        if (record.forceRequested && !record.cleanupSettled)
          this.verifyWindowsExit(record)
        return
      }
      if (identity) return
      record.ready = true
      this.clearTimer(record, 'timer')
      record.resolve(record)
      return
    }

    const pending = this.pending
    if (!pending || pending.record !== record || message?.id !== pending.id) {
      this.failWorker(record, new Error('Bridge response was not correlated'))
      return
    }
    if (message.type === 'response' && message.ok === true) {
      if (pending.operation === 'prepare-paste' &&
          !preparedMessage(message)) {
        this.failWorker(record, new Error('Paste preparation was not verified'))
      } else if (pending.operation === 'copy' &&
          (message.verified !== true || message.deliveryUncertain === true ||
          message.partial === true || message.error)) {
        this.failWorker(record, new Error('Copy was not verified'))
      } else if (pending.operation === 'paste' &&
          !pasteMessage(message, pending.chunkCount, pending.holdMs)) {
        this.failWorker(record,
          new Error('Paste acknowledgement is incomplete'))
      } else if (pending.operation === 'read') {
        try {
          message.text = decodeText(message.text)
          this.finishPending(pending, null, message)
        } catch (error) {
          this.failWorker(record, error)
        }
      } else this.finishPending(pending, null, message)
      return
    }
    if (message.type === 'error' && errorMessage(message, pending)) {
      const native = {
        ...(pending.operation === 'copy'
          ? copyNative(pending, this.now) : deliveryNative(pending, this.now)),
        deliveredChunks: message.deliveredChunks,
        submitted: message.submitted,
        code: message.code,
      }
      if (pending.operation === 'copy') {
        this.finishPending(pending, message.code === 'copy_unconfirmed'
          ? copyUnconfirmedError(native)
          : copyFailedError(native))
      } else if (pending.operation === 'read') {
        this.finishPending(pending, readError(native))
      } else if (!message.submitted) {
        this.finishPending(pending, preparationError(message.code, native))
      } else if (message.code === 'target_changed') {
        this.finishPending(pending, targetChangedError(native))
      } else if (message.code === 'clipboard_changed') {
        this.finishPending(pending, clipboardChangedError(native))
      } else {
        this.finishPending(pending, deliveryError(null, native))
      }
      // The PowerShell worker clears its old target lease on a verified
      // pre-write focus/shortcut rejection. Retain that ready child so the
      // next *explicit* user command does not incur another cold startup.
      // Never reuse a worker after payload submission or protocol failure.
      const reusable = pending.operation === 'prepare-paste' &&
        message.submitted === false && message.deliveredChunks === 0 &&
        ['target_changed', 'target_unavailable', 'input_blocked']
          .includes(message.code)
      if (!reusable) this.retire(record)
      return
    }
    this.failWorker(record, new Error('Bridge response was invalid'))
  }
  retire(record) {
    if (!record) return Promise.resolve()
    if (record.retired) return record.cleanup || Promise.resolve()
    record.retired = true
    this.retained.add(record)
    this.clearTimer(record, 'timer')
    if (this.current === record) this.current = null
    record.cleanup = new Promise(resolve => {
      record.resolveCleanup = resolve
    })
    this.cleanup = record.cleanup
    try { record.child.stdin.end() } catch {}
    if (this.exitConfirmed(record)) {
      this.settleCleanup(record)
    } else {
      // EOF during initialization must allow the real worker to publish
      // its identity and finish startup. Do not kill an unidentified relay.
      const grace = !record.ready && this.disposed && !record.acknowledged
        ? Math.min(record.startupTimeoutMs,
          Math.max(this.shutdownTimeoutMs, 5000)) : this.shutdownTimeoutMs
      record.cleanupTimer = this.setTimeout(() => {
        record.cleanupTimer = null
        this.forceExit(record)
      }, grace)
    }
    return record.cleanup
  }
  forceExit(record) {
    if (this.exitConfirmed(record)) return this.settleCleanup(record)
    record.forceRequested = true
    if (this.platform === 'linux') {
      // Verify/terminate the exact Windows process before releasing its relay.
      this.verifyWindowsExit(record)
    } else {
      try { record.child.kill() } catch {}
    }
    if (record.cleanupSettled) return
    record.postKillTimer = this.setTimeout(() => {
      record.postKillTimer = null
      this.closeAfterUnconfirmedExit(record)
    }, this.platform === 'linux' ? this.windowsExitTimeoutMs
      : POST_KILL_TIMEOUT_MS)
  }
  acknowledge(record) {
    record.acknowledged = true
    if (record.retired && this.exitConfirmed(record)) this.settleCleanup(record)
  }
  exitConfirmed(record) {
    return record.acknowledged &&
      (!record.requiresWindowsExit || record.windowsExited === true) &&
      (!record.verifier || record.verifier.closed)
  }
  closeAfterUnconfirmedExit(record) {
    if (this.exitConfirmed(record)) return this.settleCleanup(record)
    const native = {
      stage: 'shutdown',
      code: record.proof || (!record.pid ? 'identity-unavailable'
        : 'exit-unconfirmed'),
      workerPid: record.pid,
      workerStartedAt: record.workerStartedAt,
      relayPid: record.child.pid,
      relayClosed: record.acknowledged === true,
      exitCode: record.exitCode,
      signal: record.exitSignal,
      verifierPid: record.verifier?.child.pid,
      verifierClosed: record.verifier?.closed === true,
      verifierExitCode: record.verifier?.exitCode,
      verifierStderrBytes: record.verifier?.stderrBytes,
    }
    const error = startupError('NATIVE_BRIDGE_SHUTDOWN_UNCONFIRMED',
      'Windows clipboard worker exit unconfirmed (' + native.code + ')')
    error.native = native
    this.closedError = error
    this.settleCleanup(record)
  }
  settleCleanup(record) {
    if (!record) return
    if (this.exitConfirmed(record)) this.retained.delete(record)
    if (record.cleanupSettled) return
    record.cleanupSettled = true
    this.clearTimer(record, 'cleanupTimer')
    this.clearTimer(record, 'postKillTimer')
    record.resolveCleanup?.()
    if (this.cleanup === record.cleanup) this.cleanup = null
  }
  verifyWindowsExit(record) {
    if (record.verifier || record.cleanupSettled) return
    if (!validPid(record.pid) || !validStartedAt(record.workerStartedAt)) {
      record.proof = 'identity-unavailable'
      return
    }
    let child
    try {
      const args = this.cleanupWorker(record.pid, record.workerStartedAt)
      const launch = windowsLaunch(this.platform, args)
      child = this.spawn(launch.command, launch.args, {
        stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
      })
    } catch {
      record.proof = 'verifier-launch-failed'
      return
    }
    record.requiresWindowsExit = true
    record.proof = 'verification-pending'
    const verifier = { child, output: Buffer.alloc(0), failed: false,
      stderrBytes: 0 }
    record.verifier = verifier
    child.on('error', () => { verifier.failed = true })
    child.stdout.on('data', data => {
      if (verifier.failed) return
      const output = Buffer.from(data)
      if (verifier.output.length + output.length > 2048) {
        verifier.failed = true
        verifier.output = Buffer.alloc(0)
        return
      }
      verifier.output = Buffer.concat([verifier.output, output])
    })
    child.stderr?.on('data', data => {
      // Benign PowerShell CLIXML progress is not an exit attestation.
      // Require the exact positive receipt and clean process exit instead.
      verifier.stderrBytes += data.length
      if (verifier.stderrBytes > 16384) verifier.failed = true
    })
    child.on('close', (code, signal) => {
      verifier.closed = true
      verifier.exitCode = numericExitCode(code)
      verifier.signal = controlledSignal(signal)
      if (!verifier.failed && code === 0 && !signal) {
        try {
          const message = JSON.parse(verifier.output.toString('utf8'))
          record.windowsExited = exitMessage(message, record)
          if (message?.exited === false && message.pid === record.pid &&
              message.startedAt === record.workerStartedAt &&
              ['wait-timeout', 'access-denied', 'identity-unavailable',
                'termination-failed'].includes(message.reason))
            record.proof = message.reason
        } catch {
          record.windowsExited = false
        }
      }
      verifier.output = Buffer.alloc(0)
      if (record.windowsExited) {
        record.proof = 'verified'
        if (!record.acknowledged) {
          try { record.child.kill() } catch {}
        }
      } else if (record.proof === 'verification-pending') {
        record.proof = 'verifier-unconfirmed'
      }
      if (this.exitConfirmed(record)) this.settleCleanup(record)
      else if (!record.windowsExited && !record.cleanupSettled)
        this.closeAfterUnconfirmedExit(record)
    })
  }
}

export { WindowsWorkerReplies }
