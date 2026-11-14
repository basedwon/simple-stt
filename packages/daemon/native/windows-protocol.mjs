// packages/daemon/native/windows-protocol.mjs

import { readFileSync } from 'node:fs'
import { encodedArguments } from './windows-encoding.mjs'
import {
  splitPasteText,
  isCompletePasteReceipt,
  validUnicode,
  pasteBudget,
  PASTE_HOLD_MS,
  STARTUP_TIMEOUT_MS,
  PREPARATION_TIMEOUT_MS,
  STARTUP_ATTEMPTS,
  SHUTDOWN_TIMEOUT_MS,
  POST_KILL_TIMEOUT_MS,
} from '../shared/paste-chunks.mjs'

const MAX_REQUEST_BYTES = 850000
const MAX_COPY_REQUEST_BYTES = 23 * 1024 * 1024
const MAX_COPY_BYTES = 16 * 1024 * 1024
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024
const STARTUP_STDERR_BYTES = 16 * 1024

function supportsWindowsBridge(platform, env) {
  return platform === 'win32' || (
    platform === 'linux' && Boolean(String(env.WSL_DISTRO_NAME || '').trim())
  )
}

function windowsLaunch(platform, args) {
  if (platform !== 'linux') return { command: 'powershell.exe', args }
  // Let a Linux child enter WSL interop, never the app's spawn handshake.
  return {
    command: '/bin/sh',
    args: ['-c', 'exec "$@"', 'simple-stt-windows', 'powershell.exe', ...args],
  }
}

function workerCommand() {
  const worker = readFileSync(
    new URL('./scripts/windows-paste-worker.ps1', import.meta.url),
    'utf8',
  )
  const sequence = readFileSync(
    new URL('./scripts/paste-sequence.ps1', import.meta.url),
    'utf8',
  )
  const target = readFileSync(
    new URL('./scripts/windows-paste-target.cs', import.meta.url),
    'utf8',
  )
  if (/^'@/m.test(target))
    throw new Error('Windows target source contains a here-string delimiter')
  const script = worker.replace(
    '__PASTE_SEQUENCE_SOURCE__', () => sequence,
  ).replace('__WINDOWS_TARGET_SOURCE__', () => target)
  return encodedArguments(script)
}

function workerCleanupCommand(pid, startedAt) {
  if (!validPid(pid) || !validStartedAt(startedAt)) {
    throw new Error('Windows worker identity is unavailable')
  }
  const script = readFileSync(new URL(
    './scripts/windows-worker-cleanup.ps1', import.meta.url), 'utf8')
    .replace('__WORKER_PID__', String(pid))
    .replace('__WORKER_STARTED_AT__', startedAt)
    .replace('__TERMINATE_WORKER__', '$true')
  return encodedArguments(script)
}

function requestPayload(operation, value, id = 'request-size-check', lease,
  holdMs = PASTE_HOLD_MS) {
  const request = { id, operation }
  if (operation === 'paste') {
    request.lease = lease
    request.holdMs = holdMs
    request.chunks = value.map(chunk =>
      Buffer.from(chunk, 'utf8').toString('base64'))
  }
  if (operation === 'copy') {
    request.text = Buffer.from(value, 'utf8').toString('base64')
  }
  return Buffer.from(`${JSON.stringify(request)}\n`, 'ascii')
}

function requestLimit(operation) {
  return operation === 'copy' ? MAX_COPY_REQUEST_BYTES : MAX_REQUEST_BYTES
}

function requestTooLargeError() {
  return inputError('Native clipboard request is too large')
}

function copyBytes(text) {
  if (typeof text !== 'string' || !validUnicode(text) || text.includes('\0')) {
    throw inputError('Clipboard input must be valid Unicode text')
  }
  const bytes = Buffer.byteLength(text, 'utf8')
  if (bytes > MAX_COPY_BYTES) throw inputError('Clipboard text exceeds 16 MiB')
  return bytes
}

function decodeText(value) {
  if (typeof value !== 'string' ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/
        .test(value)) throw readError()
  const bytes = Buffer.from(value, 'base64')
  const text = bytes.toString('utf8')
  if (bytes.length > MAX_COPY_BYTES ||
      !Buffer.from(text, 'utf8').equals(bytes)) throw readError()
  return text
}

function inputError(message) {
  const error = new Error(message)
  error.code = 'CLIPBOARD_INPUT'
  error.statusCode = 400
  error.deliveryUncertain = false
  error.native = { stage: 'validation' }
  return error
}

function exactKeys(value, keys) {
  return value && !Array.isArray(value) && typeof value === 'object' &&
    Object.keys(value).length === keys.length &&
    keys.every(key => Object.hasOwn(value, key))
}

function validPid(pid) {
  return Number.isSafeInteger(pid) && pid > 0 && pid <= 0x7fffffff
}

function validStartedAt(value) {
  return typeof value === 'string' && /^[1-9][0-9]{0,18}$/.test(value) &&
    BigInt(value) <= 9223372036854775807n
}

function readyMessage(message, type = 'ready') {
  return exactKeys(message, ['type', 'pid', 'protocol', 'startedAt']) &&
    message.type === type && message.protocol === 2 &&
    validPid(message.pid) && validStartedAt(message.startedAt)
}

function exitMessage(message, record) {
  const keys = ['type', 'protocol', 'pid', 'startedAt', 'exited']
  if (message && Object.hasOwn(message, 'reason')) {
    keys.push('reason')
    if (!['absent', 'pid-reused', 'already-exited',
      'terminated'].includes(message.reason)) return false
  }
  return exactKeys(message, keys) &&
    message.type === 'worker-exit' && message.protocol === 2 &&
    message.pid === record.pid &&
    message.startedAt === record.workerStartedAt &&
    message.exited === true
}

function preparedMessage(message) {
  return exactKeys(message, [
    'type', 'id', 'ok', 'protocol', 'lease', 'expiresInMs', 'readyForPaste',
  ]) && message.protocol === 2 && message.readyForPaste === true &&
    message.expiresInMs === PREPARATION_TIMEOUT_MS &&
    typeof message.lease === 'string' && /^[a-f0-9]{32}$/.test(message.lease)
}

function pasteMessage(message, count, holdMs = PASTE_HOLD_MS) {
  const keys = [
    'type', 'id', 'ok', 'protocol', 'pasted', 'acknowledged',
    'chunkCount', 'deliveredChunks', 'holdMs',
  ]
  if (message && Object.hasOwn(message, 'firstDispatchMs')) {
    keys.push('firstDispatchMs')
    if (!Number.isSafeInteger(message.firstDispatchMs) ||
        message.firstDispatchMs < 0) return false
  }
  return exactKeys(message, keys) &&
    message.protocol === 2 && message.holdMs === holdMs &&
    message.deliveredChunks === count && isCompletePasteReceipt(message, count)
}

function errorMessage(message, pending) {
  if (!exactKeys(message, [
    'type', 'id', 'protocol', 'code', 'submitted',
    'deliveryUncertain', 'deliveredChunks',
  ]) || message.protocol !== 2 || typeof message.submitted !== 'boolean' ||
      message.deliveryUncertain !== message.submitted ||
      !Number.isSafeInteger(message.deliveredChunks) ||
      message.deliveredChunks < 0 ||
      message.deliveredChunks > pending.chunkCount ||
      (!message.submitted && message.deliveredChunks !== 0)) return false
  const common = ['access_denied', 'request_failed', 'request_invalid',
    'request_too_large', 'response_too_large']
  if (pending.operation === 'copy') {
    return [...common, 'copy_unconfirmed', 'copy_failed'].includes(message.code)
  }
  if (pending.operation === 'read') {
    return !message.submitted && common.includes(message.code)
  }
  const target = [...common, 'target_unavailable', 'target_changed',
    'clipboard_unavailable', 'clipboard_changed', 'input_blocked']
  if (pending.operation === 'prepare-paste') {
    return !message.submitted && target.includes(message.code)
  }
  return [...target, 'lease_invalid', 'lease_expired', 'input_blocked',
    'input_unconfirmed'].includes(message.code)
}

function unavailable(reason, error = new Error(reason)) {
  const result = { available: false, reason }
  Object.defineProperty(result, 'error', { value: error })
  return result
}

function startupError(code, message, cause) {
  const err = new Error(message, { cause })
  err.code = code
  err.statusCode = 503
  err.native = { stage: 'startup' }
  err.deliveryUncertain = false
  return err
}

function startupNative(record, now) {
  const native = {
    ...exitNative(record),
    elapsedMs: elapsed(record.startedAt, now),
    stage: 'startup',
    stdoutBytes: controlledBytes(record.stdoutBytes),
    timeoutMs: record.ready ? undefined : record.startupTimeoutMs,
  }
  if (record.startupStderr) native.stderr = record.startupStderr
  return native
}

function deliveryNative(pending, now) {
  return {
    ...exitNative(pending.record),
    chunkCount: pending.chunkCount,
    elapsedMs: elapsed(pending.startedAt, now),
    operation: pending.operation,
    stage: pending.operation === 'prepare-paste' ? 'preparation' : 'delivery',
    stdoutBytes: controlledBytes(pending.record.stdoutBytes),
    timeoutMs: pending.timeoutMs,
  }
}

function copyNative(pending, now) {
  return {
    ...exitNative(pending.record),
    elapsedMs: elapsed(pending.startedAt, now),
    operation: 'copy',
    stage: 'copy',
    stdoutBytes: controlledBytes(pending.record.stdoutBytes),
    timeoutMs: pending.timeoutMs,
  }
}

function exitNative(record) {
  const native = {}
  if (record.exitCode !== undefined) native.exitCode = record.exitCode
  if (record.exitSignal) native.signal = record.exitSignal
  return native
}

function numericExitCode(code) {
  return Number.isSafeInteger(code) ? code : undefined
}

function controlledSignal(signal) {
  return typeof signal === 'string' && /^[A-Z0-9_]{1,32}$/.test(signal)
    ? signal
    : undefined
}

function workerExitError(record) {
  const suffix = record.exitCode === undefined
    ? ''
    : ` (${record.exitCode})`
  const err = new Error(`Bridge exited${suffix}`)
  if (record.exitCode !== undefined) err.code = record.exitCode
  if (record.exitSignal) err.signal = record.exitSignal
  return err
}

function elapsed(startedAt, now) {
  return Math.max(0, Number(now()) - Number(startedAt) || 0)
}

function controlledBytes(value) {
  return Math.max(0, Math.min(MAX_RESPONSE_BYTES, Number(value) || 0))
}

function withNative(err, native) {
  if (!err || typeof err !== 'object') return err
  err.native = { ...native, ...err.native }
  return err
}

function translateStartupFailure(err) {
  if (['NATIVE_BRIDGE_STARTUP_TIMEOUT', 'NATIVE_BRIDGE_UNAVAILABLE',
    'NATIVE_BRIDGE_STARTUP_FAILED', 'NATIVE_BRIDGE_ACCESS_DENIED']
    .includes(err?.code)) return err
  const stderr = String(err?.native?.stderr || '')
  const denied = /UnauthorizedAccess|PSSecurityException|Access is denied/i
  if (['EACCES', 'EPERM'].includes(err?.code) || denied.test(stderr) ||
      /\bSecurityError\b/i.test(stderr)) {
    return withNative(startupError('NATIVE_BRIDGE_ACCESS_DENIED',
      'Windows denied access to the clipboard worker; nothing was sent', err),
    { ...err?.native, code: 'access_denied' })
  }
  const missingCommand = err?.native?.exitCode === 127 &&
    /powershell\.exe:.*not found/i.test(stderr)
  if (err?.code === 'ENOENT' || missingCommand) {
    return withNative(startupError('NATIVE_BRIDGE_UNAVAILABLE',
      'powershell.exe was not found for the native paste bridge', err),
    { ...err?.native, code: 'powershell_missing' })
  }

  let message = 'Windows clipboard bridge could not be started'
  const native = { ...err?.native }
  if (/UtilAcceptVsock[^\r\n]*accept4 failed/i.test(stderr)) {
    message += ': WSL interop failed before PowerShell; nothing was sent'
    native.code = 'interop_unavailable'
  } else if (err?.code === 'EPIPE') {
    message += ': input pipe closed before readiness; nothing was sent'
  }
  return withNative(startupError('NATIVE_BRIDGE_STARTUP_FAILED',
    message, err), native)
}

function pendingFailure(cause, pending, now) {
  if (pending.operation === 'prepare-paste') {
    return preparationError('request_failed', deliveryNative(pending, now),
      cause)
  }
  if (pending.operation === 'read') {
    return readError(deliveryNative(pending, now), cause)
  }
  if (pending.operation === 'copy') {
    return copyUnconfirmedError(copyNative(pending, now), cause)
  }
  return deliveryError(cause, deliveryNative(pending, now))
}

function deliveryError(cause, native = {}) {
  const err = new Error(
    'Native paste failed; some chunks may be inserted. ' +
    'Check the destination before retrying.',
    { cause },
  )
  err.code = 'NATIVE_PASTE_UNCONFIRMED'
  err.statusCode = 502
  err.native = { ...native, stage: 'delivery' }
  err.deliveryUncertain = true
  return deliveryProgress(err, native)
}

function targetChangedError(native = {}) {
  const err = new Error(
    'Paste target changed; some chunks may be inserted. ' +
    'Check the destination before retrying.',
  )
  err.code = 'NATIVE_PASTE_TARGET_CHANGED'
  err.statusCode = 502
  err.native = { ...native, stage: 'delivery' }
  err.deliveryUncertain = true
  return deliveryProgress(err, native)
}

function clipboardChangedError(native = {}) {
  const err = deliveryError(null, native)
  err.code = 'NATIVE_PASTE_CLIPBOARD_CHANGED'
  err.message = 'Clipboard changed during paste; check the destination ' +
    'before retrying.'
  return err
}

function deliveryProgress(error, native) {
  error.submitted = native.submitted !== false
  error.deliveredChunks = Number.isSafeInteger(native.deliveredChunks)
    ? native.deliveredChunks : 0
  error.partial = error.deliveredChunks > 0
  return error
}

function preparationError(code, native = {}, cause) {
  const failures = {
    access_denied: ['NATIVE_PASTE_ACCESS_DENIED',
      'Windows denied access to the target; nothing was pasted'],
    input_blocked: ['NATIVE_PASTE_INPUT_BLOCKED',
      'Release shortcut keys before pasting; nothing was pasted'],
    clipboard_unavailable: ['NATIVE_PASTE_PREPARATION_FAILED',
      'The Windows clipboard is unavailable; nothing was pasted'],
    target_unavailable: ['NATIVE_PASTE_TARGET_UNAVAILABLE',
      'Windows could not confirm the focused destination'],
    target_changed: ['NATIVE_PASTE_TARGET_CHANGED',
      'Paste target changed before delivery; nothing was pasted'],
    clipboard_changed: ['NATIVE_PASTE_CLIPBOARD_CHANGED',
      'Clipboard changed before delivery; nothing was pasted'],
  }
  const [name, message] = failures[code] || [
    'NATIVE_PASTE_PREPARATION_FAILED',
    'Native paste could not be prepared; nothing was pasted',
  ]
  const err = new Error(message, { cause })
  err.code = name
  err.statusCode = 409
  err.native = { stage: 'preparation', ...native, code }
  err.deliveryUncertain = false
  return deliveryProgress(err, { submitted: false, deliveredChunks: 0 })
}

function copyFailedError(native = {}) {
  const err = new Error('Clipboard copy failed')
  err.code = 'CLIPBOARD_COPY_FAILED'
  err.statusCode = 502
  err.native = { ...native, operation: 'copy', stage: 'copy' }
  err.deliveryUncertain = true
  return err
}

function copyUnconfirmedError(native = {}) {
  const err = new Error('Clipboard copy could not be confirmed')
  err.code = 'CLIPBOARD_COPY_UNCONFIRMED'
  err.statusCode = 502
  err.native = { ...native, operation: 'copy', stage: 'copy' }
  err.deliveryUncertain = true
  return err
}

function readError(native = {}, cause) {
  const error = new Error('Clipboard read failed', { cause })
  error.code = 'CLIPBOARD_READ_FAILED'
  error.statusCode = 502
  error.deliveryUncertain = false
  error.native = { ...native, operation: 'read', stage: 'read' }
  return error
}

function busyError() {
  const err = new Error('Another native clipboard operation is already running')
  err.code = 'NATIVE_BRIDGE_BUSY'
  err.statusCode = 409
  err.deliveryUncertain = false
  err.native = { stage: 'admission' }
  return err
}

export {
  supportsWindowsBridge,
  windowsLaunch,
  workerCommand,
  workerCleanupCommand,
  encodedArguments,
  requestPayload,
  requestLimit,
  requestTooLargeError,
  copyBytes,
  decodeText,
  inputError,
  exactKeys,
  validPid,
  validStartedAt,
  readyMessage,
  exitMessage,
  preparedMessage,
  pasteMessage,
  errorMessage,
  unavailable,
  startupError,
  startupNative,
  deliveryNative,
  copyNative,
  exitNative,
  numericExitCode,
  controlledSignal,
  workerExitError,
  elapsed,
  controlledBytes,
  withNative,
  translateStartupFailure,
  pendingFailure,
  deliveryError,
  targetChangedError,
  clipboardChangedError,
  deliveryProgress,
  preparationError,
  copyFailedError,
  copyUnconfirmedError,
  readError,
  busyError,
  MAX_REQUEST_BYTES,
  MAX_COPY_REQUEST_BYTES,
  MAX_COPY_BYTES,
  MAX_RESPONSE_BYTES,
  STARTUP_STDERR_BYTES,
}
