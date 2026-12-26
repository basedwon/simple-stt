// packages/daemon/cli/lifecycle.cjs

const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { EventEmitter } = require('node:events')
const { spawn } = require('node:child_process')
const {
  failure,
  matches,
  requestControl,
  safeText,
  SERVICE,
} = require('./client.cjs')

const MAX_RECORD = 256 * 1024
const MAX_LOGS = 100
const STAGES = ['configuration', 'admission', 'storage', 'native', 'listener']
const delay = milliseconds => new Promise(resolve =>
  setTimeout(resolve, milliseconds))

function identity(pid, options = {}) {
  const proc = options.process || process
  try { proc.kill(pid, 0) }
  catch (error) {
    if (error.code === 'ESRCH') return null
    return { pid, platform: proc.platform, unknown: true }
  }
  if (proc.platform !== 'linux') return { pid, platform: proc.platform }
  try {
    const source = fs.readFileSync(`/proc/${pid}/stat`, 'utf8')
    const fields = source.slice(source.lastIndexOf(')') + 2).split(' ')
    if (fields[0] === 'Z') return null
    return { pid, platform: proc.platform, started: fields[19] }
  } catch {
    return { pid, platform: proc.platform, unknown: true }
  }
}

function exited(owner, inspect = identity) {
  if (owner.exitConfirmed) return true
  const saved = owner.process || owner.launch
  if (!saved?.pid) return false
  const current = inspect(saved.pid)
  if (!current) return true
  return Boolean(saved.started && current.started &&
    saved.started !== current.started)
}

function settingsKey(settings) {
  const keys = ['host', 'port', 'dataRoot', 'webRoot', 'sessionToken',
    'allowedOrigins', 'capabilities', 'requireClientToken',
    'allowExtensionClipboard']
  const relevant = Object.fromEntries(keys.map(key => [key, settings[key]]))
  return crypto.createHash('sha256').update(JSON.stringify(relevant))
    .digest('hex')
}

function publicOwner(owner) {
  if (!owner) return { service: SERVICE, state: 'stopped', ready: false }
  const fields = ['service', 'protocolVersion', 'instanceId', 'generation',
    'kind', 'url', 'ready', 'state', 'phase', 'pid', 'startedAt', 'updatedAt',
    'web', 'capabilities', 'stages', 'completedStages', 'dataRoot', 'error',
    'errorCode', 'uptime', 'connections', 'errorCount', 'port', 'stage',
    'operator']
  return Object.fromEntries(fields.filter(key => owner[key] !== undefined)
    .map(key => [key, owner[key]]))
}

class Admission {
  constructor(root, options = {}) {
    this.root = path.resolve(root)
    this.file = path.join(this.root, 'owner.json')
    this.lock = path.join(this.root, 'admission')
    this.inspect = options.inspect || identity
    this.now = options.now || Date.now
  }
  read() {
    try {
      const stat = fs.lstatSync(this.file)
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_RECORD)
        throw failure('Service ownership file is invalid', 'OWNER')
      return JSON.parse(fs.readFileSync(this.file, 'utf8'))
    } catch (error) {
      if (error.code === 'ENOENT') return null
      throw error
    }
  }
  locked() {
    try {
      return fs.readFileSync(path.join(this.lock, 'instance'), 'utf8').trim()
    } catch (error) {
      if (error.code === 'ENOENT' && !fs.existsSync(this.lock)) return null
      throw failure('Service admission is incomplete; owner retained', 'OWNER')
    }
  }
  write(owner) {
    if (this.locked() !== owner.instanceId)
      throw failure('Service admission changed', 'CONFLICT')
    const temporary = path.join(this.root,
      `owner.${owner.instanceId}.${process.pid}.tmp`)
    const text = JSON.stringify({ ...owner, updatedAt: this.now() })
    if (Buffer.byteLength(text) > MAX_RECORD)
      throw failure('Service ownership record exceeded its limit', 'OWNER')
    fs.writeFileSync(temporary, text, { mode: 0o600, flag: 'w' })
    fs.chmodSync(temporary, 0o600)
    fs.renameSync(temporary, this.file)
  }
  claim(settings, options = {}) {
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 })
    const previous = this.read()
    const locked = this.locked()
    if (previous && !exited(previous, this.inspect))
      throw failure('The selected service still owns its process', 'BUSY')
    if (locked) {
      if (!previous || previous.instanceId !== locked ||
          !exited(previous, this.inspect))
        throw failure('Service exit is unconfirmed; owner retained', 'OWNER')
      this.release(previous)
    }
    try { fs.mkdirSync(this.lock, { mode: 0o700 }) }
    catch (error) {
      if (error.code === 'EEXIST')
        throw failure('Another start owns service admission', 'BUSY')
      throw error
    }
    const instanceId = options.instanceId || crypto.randomUUID()
    const owner = {
      service: SERVICE,
      protocolVersion: 1,
      instanceId,
      generation: (previous?.generation || 0) + 1,
      kind: 'daemon',
      operatorToken: crypto.randomBytes(32).toString('hex'),
      configKey: settingsKey(settings),
      settings,
      dataRoot: settings.dataRoot,
      state: 'starting',
      phase: 'admission',
      ready: false,
      stages: [...STAGES, ...(settings.webRoot ? ['web'] : [])],
      completedStages: ['configuration', 'admission'],
      launch: this.inspect(process.pid) || { pid: process.pid },
      createdAt: this.now(),
      logs: [],
    }
    fs.writeFileSync(path.join(this.lock, 'instance'), instanceId, {
      mode: 0o600,
      flag: 'wx',
    })
    this.write(owner)
    if (options.foreground) fs.writeFileSync(
      path.join(this.lock, 'foreground.json'),
      JSON.stringify({ instanceId, creator: owner.launch }),
      { mode: 0o600, flag: 'wx' },
    )
    return owner
  }
  foreground() {
    try {
      return JSON.parse(fs.readFileSync(
        path.join(this.lock, 'foreground.json'), 'utf8',
      ))
    } catch (error) {
      if (error.code === 'ENOENT') return null
      throw failure('Foreground ownership is invalid', 'OWNER')
    }
  }
  detach(owner) {
    const lease = this.foreground()
    if (!lease) return
    if (lease.instanceId !== owner.instanceId ||
        this.locked() !== owner.instanceId)
      throw failure('Foreground ownership changed', 'CONFLICT')
    fs.unlinkSync(path.join(this.lock, 'foreground.json'))
  }
  release(owner) {
    if (this.locked() !== owner.instanceId)
      throw failure('Service admission changed', 'CONFLICT')
    this.detach(owner)
    fs.unlinkSync(path.join(this.lock, 'instance'))
    fs.rmdirSync(this.lock)
  }
}

class Lifecycle extends EventEmitter {
  constructor(options = {}) {
    super()
    this.settings = options.settings
    this.foreground = options.foreground ?? true
    const runtimeRoot = options.runtimeRoot || this.settings.runtimeDir ||
      path.join(this.settings.dataRoot, 'runtime')
    this.store = options.store || new Admission(runtimeRoot, options)
    this.spawn = options.spawn || spawn
    this.request = options.request || requestControl
    this.inspect = options.inspect || identity
    this.wait = options.wait || delay
    this.now = options.now || Date.now
    this.startTimeout = options.startTimeout ?? 30000
    this.stopTimeout = options.stopTimeout ?? 15000
    this.pollInterval = options.pollInterval ?? 100
    this.executable = options.executable || process.execPath
    this.script = options.script ||
      path.resolve(__dirname, '../bin/simple-stt-cli.js')
    this.child = null
    this.selected = null
    this.createdOwner = null
    this.snapshot = { state: 'new', phase: 'configuration', ready: false,
      dataRoot: this.settings.dataRoot, stages: [...STAGES],
      completedStages: [] }
    this.logs = []
    this.closed = false
    this.polling = null
    this.pollTimer = null
    this.operation = null
    this.cancelled = false
    this.timers = options.timers || { setTimeout, clearTimeout }
  }
  status() {
    return this.snapshot
  }
  publish(owner) {
    if (!owner || this.closed) return
    const sameOwner = this.selected?.instanceId === owner.instanceId
    this.selected = owner
    const next = publicOwner(owner)
    const changed = JSON.stringify(next) !== JSON.stringify(this.snapshot)
    this.snapshot = next
    const last = sameOwner ? this.logs.at(-1)?.sequence || 0 : 0
    const added = (owner.logs || []).filter(entry => entry.sequence > last)
    this.logs = (owner.logs || this.logs).slice(-MAX_LOGS)
    for (const entry of added) this.emit('log', entry)
    if (changed) this.emit('status', this.snapshot)
  }
  async inspectOwner(options = {}) {
    const owner = this.store.read()
    if (!owner || exited(owner, this.inspect)) {
      if (owner) this.publish({ ...owner, state: 'stopped', ready: false })
      return null
    }
    const sameReadyOwner = this.selected && matches(owner, this.selected) &&
      owner.ready && this.snapshot.ready && owner.state === this.snapshot.state
    if (!sameReadyOwner) this.publish(owner)
    if (!owner.url) {
      if (options.allowStarting) return owner
      throw failure('Service has not reached listener readiness', 'STARTING')
    }
    const status = await this.request(owner, 'status')
    if (!matches(status, owner))
      throw failure('Service identity does not match admission', 'OWNER')
    this.publish({ ...owner, ...status })
    return this.selected
  }
  async start() {
    if (this.operation) return this.operation
    this.operation = this.startOnce().finally(() => { this.operation = null })
    return this.operation
  }
  async startOnce() {
    if (this.cancelled) throw failure('Startup cancelled', 'ABORTED')
    const current = this.store.read()
    if (current && !exited(current, this.inspect)) {
      if (current.configKey !== settingsKey(this.settings))
        throw failure('A service with different settings is running',
          'CONFLICT')
      this.publish(current)
      await this.untilReady(current)
      return { owner: this.selected, created: false }
    }
    let owner
    try {
      owner = this.store.claim(this.settings, { foreground: this.foreground })
    }
    catch (error) {
      if (!['BUSY', 'OWNER'].includes(error.code)) throw error
      const concurrent = await this.awaitAdmission()
      await this.untilReady(concurrent)
      return { owner: this.selected, created: false }
    }
    this.publish(owner)
    try {
      this.childExited = false
      this.spawnError = null
      this.cancelSent = false
      const child = this.spawn(this.executable, [
        this.script, '_serve', '--runtime-root', this.store.root,
        '--instance', owner.instanceId,
      ], { detached: true, stdio: 'ignore', windowsHide: true })
      this.child = child
      this.childIdentity = this.child.pid ?
        this.inspect(this.child.pid) : null
      child.once('error', error => {
        if (this.child === child)
          this.spawnError = failure(safeText(error.message), 'SPAWN')
      })
      child.once('exit', () => {
        if (this.child === child) this.childExited = true
      })
      this.child.unref()
      await this.untilReady(owner)
      // Polling can follow a replacement. Only our own launch grants custody.
      this.createdOwner = publicOwner(owner)
      return { owner: this.selected, created: true }
    } catch (error) {
      const latest = this.store.read()
      if (latest?.instanceId === owner.instanceId &&
          (this.childExited || this.spawnError || !this.child?.pid) &&
          this.store.locked() === owner.instanceId) {
        this.store.write({ ...latest, state: 'failed', ready: false,
          error: safeText(error.message), errorCode: error.code || 'START',
          launch: null, process: null, exitConfirmed: true })
        this.store.release(latest)
      }
      throw error
    }
  }
  async awaitAdmission() {
    const deadline = this.now() + this.startTimeout
    while (this.now() < deadline) {
      const owner = this.store.read()
      let lock
      try { lock = this.store.locked() } catch {}
      if (owner && lock === owner.instanceId &&
          !exited(owner, this.inspect)) {
        if (owner.configKey !== settingsKey(this.settings))
          throw failure('Concurrent start uses different settings', 'CONFLICT')
        return owner
      }
      if (this.cancelled) throw failure('Startup cancelled', 'ABORTED')
      await this.wait(this.pollInterval)
    }
    throw failure('Service admission incomplete; owner retained', 'OWNER')
  }
  async untilReady(owner) {
    const deadline = this.now() + this.startTimeout
    let last
    while (this.now() < deadline) {
      if (this.spawnError) throw this.spawnError
      if (this.cancelled) {
        await this.confirmCancelled()
        throw failure('Startup cancelled', 'ABORTED')
      }
      const current = this.store.read()
      if (!current || current.instanceId !== owner.instanceId)
        throw failure('Service admission changed during startup', 'OWNER')
      this.publish(current)
      if (this.childExited || current.state === 'failed' ||
          exited(current, this.inspect))
        throw failure(current.error || 'Service exited during startup',
          current.errorCode || 'START')
      if (current.url) {
        try {
          const value = await this.request(current, 'status')
          if (!matches(value, current))
            throw failure('Service identity changed', 'OWNER')
          this.publish({ ...current, ...value })
          if (value.ready) return this.selected
        } catch (error) {
          if (['OWNER', 'DENIED'].includes(error.code)) throw error
          last = error
        }
      }
      await this.wait(this.pollInterval)
    }
    throw failure('Service readiness deadline exceeded; owner retained' +
      (last ? `: ${last.message}` : ''), 'TIMEOUT')
  }
  async operatorAction(body) {
    const owner = await this.inspectOwner()
    if (!owner?.operator) throw failure('Model manager unavailable', 'OFFLINE')
    const reply = await this.request(owner, 'operator', { body })
    if (!matches(reply, owner))
      throw failure('Operator reply identity changed', 'OWNER')
    await this.refresh()
  }
  configure(patch) {
    return this.operatorAction({ type: 'configure', patch })
  }
  addOrigins(origins) {
    return this.operatorAction({ type: 'add-origins', origins })
  }
  modelAction(id) {
    return this.operatorAction({ type: 'model', id })
  }
  toggleWeb() {
    return this.operatorAction({ type: 'web' })
  }
  async attach() {
    const owner = await this.inspectOwner()
    if (!owner) throw failure('No running Simple STT service', 'OFFLINE')
    return { owner, created: false }
  }
  async refresh() {
    const owner = await this.inspectOwner()
    if (!owner) return this.snapshot
    const result = await this.request(owner, 'logs')
    if (!matches(result, owner))
      throw failure('Service log identity changed', 'OWNER')
    this.publish({ ...this.selected, logs: result.logs || [] })
    return this.snapshot
  }
  follow(interval = 1000) {
    if (this.polling || this.closed) return
    const polling = {}
    this.polling = polling
    const refresh = async () => {
      if (this.closed || this.polling !== polling) return
      try { await this.refresh() }
      catch (error) {
        if (!this.closed)
          this.emit('connection-error', safeText(error.message))
      }
      if (!this.closed && this.polling === polling)
        this.pollTimer = this.timers.setTimeout(refresh, interval)
    }
    refresh().catch(error => {
      if (!this.closed) this.emit('connection-error', error.message)
    })
  }
  cancelStart() {
    this.cancelled = true
    if (!this.child?.pid || this.childExited || this.cancelSent) return
    const current = this.inspect(this.child.pid)
    if (!current || current.unknown || (this.childIdentity?.started &&
        this.childIdentity.started !== current.started)) return
    this.cancelSent = true
    this.child.kill('SIGTERM')
  }
  async confirmCancelled() {
    if (!this.child?.pid) return
    const deadline = this.now() + this.stopTimeout
    while (this.now() < deadline) {
      if (this.childExited || !this.inspect(this.child.pid)) return
      await this.wait(this.pollInterval)
    }
    throw failure('Startup cancellation exit unconfirmed; owner retained',
      'UNCERTAIN')
  }
  async stop(action = 'stop') {
    if (this.operation) return this.operation
    this.operation = this.stopOnce(action)
      .finally(() => { this.operation = null })
    return this.operation
  }
  async stopOnce(action, expected = this.createdOwner) {
    const done = { stopped: true, alreadyStopped: true }
    const restarting = action === 'restart'
    if (!restarting && expected) {
      const active = this.store.read()
      if (active?.kind === 'daemon' && !matches(active, expected)) return done
    }
    const owner = await this.inspectOwner()
    if (restarting && expected && !matches(owner, expected))
      throw failure('Service changed before restart', 'CONFLICT')
    if (!owner) return done
    if (owner.kind !== 'daemon')
      throw failure('The desktop application owns this service', 'EMBEDDED')
    if (expected && !matches(owner, expected)) return done
    let acknowledged = false
    let commandError
    try {
      const reply = await this.request(owner, action)
      if (!matches(reply, owner))
        throw failure('Lifecycle reply identity changed', 'OWNER')
      acknowledged = true
    } catch (error) {
      if (['DENIED', 'OWNER', 'EMBEDDED'].includes(error.code)) throw error
      commandError = error
    }
    const deadline = this.now() + this.stopTimeout
    while (this.now() < deadline) {
      if (exited(owner, this.inspect)) {
        this.publish({ ...owner, state: 'stopped', ready: false })
        return { stopped: true, acknowledged }
      }
      await this.wait(this.pollInterval)
    }
    throw failure('Service exit not confirmed; no command was replayed' +
      (commandError ? `: ${commandError.message}` : ''), 'UNCERTAIN')
  }
  async restart() {
    if (this.operation) return this.operation
    this.operation = (async () => {
      const current = this.store.read()
      if (this.selected && !matches(current, this.selected))
        throw failure('Service changed before restart', 'CONFLICT')
      if (current && !exited(current, this.inspect)) {
        if (!current.settings)
          throw failure('Running service settings are missing', 'OWNER')
        this.settings = current.settings
        await this.stopOnce('restart', current)
      } else if (this.selected) {
        throw failure('Selected service stopped before restart', 'OFFLINE')
      }
      return this.startOnce()
    })().finally(() => { this.operation = null })
    return this.operation
  }
  detach() {
    if (this.createdOwner && matches(this.store.read(), this.createdOwner))
      this.store.detach?.(this.createdOwner)
  }
  close() {
    this.closed = true
    this.timers.clearTimeout(this.pollTimer)
    this.pollTimer = null
    this.polling = null
    this.removeAllListeners()
  }
}

module.exports = {
  Admission,
  exited,
  identity,
  Lifecycle,
  MAX_LOGS,
  publicOwner,
  settingsKey,
  STAGES,
}
