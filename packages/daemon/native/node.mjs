// packages/daemon/native/node.mjs

import { spawn } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import path from 'node:path'
import {
  createWindowsBridge, supportsWindowsBridge,
} from './windows-bridge.mjs'
import { SHUTDOWN_TIMEOUT_MS } from '../shared/paste-chunks.mjs'

class NodeClipboard {
  constructor(options = {}) {
    this.platform = options.platform || process.platform
    this.env = options.env || process.env
    this.launch = options.launch || spawn
    this.windows = options.windows || createWindowsBridge({
      ...options, spawn: options.launch || options.spawn || spawn,
    })
    const explicit = options.readCommand != null ||
      options.writeCommand != null
    const commands = explicit ? {
      read: options.readCommand, write: options.writeCommand,
    } : defaultClipboardCommands(this.platform, this.env,
      options.findExecutable)
    this.commands = Boolean(commands)
    this.readCommand = commands?.read
    this.writeCommand = commands?.write
    this.command = null
    this.busy = false
    this.closed = false
    this.disposal = null
    this.setTimeout = options.setTimeout || setTimeout
    this.clearTimeout = options.clearTimeout || clearTimeout
  }
  get available() {
    return !this.closed && (this.commands ||
      supportsWindowsBridge(this.platform, this.env))
  }
  get supportsPaste() {
    return !this.closed && supportsWindowsBridge(this.platform, this.env)
  }
  warm() {
    if (!this.supportsPaste) return Promise.resolve({ available: false })
    return this.windows.capability()
  }
  read() {
    return this.perform(() => this.commands
      ? this.run(this.readCommand) : this.windows.read())
  }
  write(text) {
    return this.perform(() => this.commands
      ? this.run(this.writeCommand, String(text)) : this.windows.write(text))
  }
  paste(text, options = {}) {
    return this.perform(() => {
      if (!this.supportsPaste) {
        throw clipboardError('Native paste is unavailable on this platform',
          'NATIVE_BRIDGE_UNAVAILABLE', 503)
      }
      return this.windows.paste(text, options)
    })
  }
  async perform(work) {
    if (this.closed) throw clipboardError('Clipboard owner is closed',
      'CLIPBOARD_CLOSED', 503)
    if (this.busy || (this.command && !this.command.closed)) {
      throw clipboardError(
        'Another native clipboard operation is already running',
        'NATIVE_BRIDGE_BUSY', 409)
    }
    this.busy = true
    try {
      return await work()
    } finally {
      this.busy = false
    }
  }
  run(command, input) {
    const [file, ...args] = checked(command)
    return new Promise((resolve, reject) => {
      let child
      try {
        child = this.launch(file, args, {
          shell: false, stdio: ['pipe', 'pipe', 'ignore'], timeout: 5000,
        })
      } catch {
        reject(clipboardError('Clipboard unavailable', 'CLIPBOARD_UNAVAILABLE',
          503))
        return
      }
      const record = { child, closed: false, text: '', failed: false }
      record.exit = new Promise(finish => { record.finish = finish })
      this.command = record
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', chunk => {
        if (record.failed) return
        record.text += chunk
        if (Buffer.byteLength(record.text) > 8 * 1024 * 1024) {
          record.text = ''
          record.failed = true
          child.kill()
        }
      })
      child.once('error', () => {
        record.failed = true
        reject(clipboardError('Clipboard unavailable', 'CLIPBOARD_UNAVAILABLE',
          503, input !== undefined))
      })
      child.once('close', code => {
        record.closed = true
        record.finish()
        if (this.command === record) this.command = null
        if (code === 0 && !record.failed) resolve(record.text)
        else reject(clipboardError('Clipboard command failed',
          'CLIPBOARD_COMMAND_FAILED', 502, input !== undefined))
        record.text = ''
      })
      child.stdin.on('error', () => {
        record.failed = true
        try { child.kill() } catch {}
        reject(clipboardError('Clipboard command input failed',
          'CLIPBOARD_COMMAND_FAILED', 502, input !== undefined))
      })
      child.stdin.end(input)
    })
  }
  dispose() {
    if (!this.disposal) {
      this.closed = true
      this.disposal = this.close()
    }
    return this.disposal
  }
  async close() {
    const results = await Promise.allSettled([
      Promise.resolve().then(() => this.windows.dispose()),
      Promise.resolve().then(() => this.closeCommand(this.command)),
    ])
    const errors = results.filter(result => result.status === 'rejected')
      .map(result => result.reason)
    if (errors.length === 1) throw errors[0]
    if (errors.length) throw new AggregateError(errors,
      'Native clipboard resource cleanup failed')
  }
  async closeCommand(record) {
    if (!record || record.closed) return
    try { record.child.kill() } catch {}
    let timer
    try {
      await Promise.race([
        record.exit,
        new Promise((_, reject) => {
          timer = this.setTimeout(() => reject(clipboardError(
            'Clipboard command did not exit after shutdown',
            'NATIVE_BRIDGE_SHUTDOWN_UNCONFIRMED', 503,
          )), SHUTDOWN_TIMEOUT_MS)
        }),
      ])
    } finally {
      this.clearTimeout(timer)
    }
  }
}

function findExecutable(name, env) {
  for (const directory of String(env.PATH || '').split(path.delimiter)) {
    if (!path.isAbsolute(directory)) continue
    const file = path.join(directory, name)
    try {
      accessSync(file, constants.X_OK)
      if (statSync(file).isFile()) return file
    } catch {}
  }
  return null
}

function defaultClipboardCommands(platform, env, find = findExecutable) {
  if (supportsWindowsBridge(platform, env)) return null
  const pair = (read, write) => {
    const reader = find(read[0], env)
    const writer = find(write[0], env)
    return reader && writer ? {
      read: [reader, ...read.slice(1)],
      write: [writer, ...write.slice(1)],
    } : null
  }
  if (platform === 'darwin') return pair(['pbpaste'], ['pbcopy'])
  if (platform !== 'linux') return null
  if (env.WAYLAND_DISPLAY) {
    const commands = pair(['wl-paste', '--no-newline'],
      ['wl-copy', '--type', 'text/plain;charset=utf-8'])
    if (commands) return commands
  }
  if (env.DISPLAY) {
    return pair(['xclip', '-selection', 'clipboard', '-out'],
      ['xclip', '-selection', 'clipboard', '-in']) ||
      pair(['xsel', '--clipboard', '--output'],
        ['xsel', '--clipboard', '--input'])
  }
  return null
}

function createNodeClipboard(options = {}) {
  return new NodeClipboard(options)
}

function checked(command) {
  if (!Array.isArray(command) || command.length === 0 ||
      command.some(part => typeof part !== 'string' || part.includes('\0')) ||
      !command[0]) {
    throw clipboardError('Clipboard command is not configured',
      'CLIPBOARD_UNAVAILABLE', 503)
  }
  return command
}

function clipboardError(message, code, statusCode, deliveryUncertain = false) {
  const error = new Error(message)
  error.code = code
  error.statusCode = statusCode
  error.deliveryUncertain = deliveryUncertain
  error.native = { stage: code === 'NATIVE_BRIDGE_SHUTDOWN_UNCONFIRMED'
    ? 'shutdown' : deliveryUncertain ? 'copy'
      : code === 'CLIPBOARD_COMMAND_FAILED' ? 'read' : 'admission' }
  return error
}

export { createNodeClipboard, defaultClipboardCommands }
