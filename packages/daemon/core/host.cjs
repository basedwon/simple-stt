// packages/daemon/core/host.cjs

const { EventEmitter } = require('node:events')
const { randomBytes, randomUUID } = require('node:crypto')
const { createServer } = require('node:http')
const path = require('node:path')
const { mkdir, readFile, writeFile } = require('node:fs/promises')
const { createApi, json } = require('./api.cjs')
const { createControl } = require('./control.cjs')
const { prepareWeb, serveWeb } = require('./static.cjs')
const { resolveServiceSettings } = require('../config/settings.cjs')
const {
  serviceIdentity,
  checkedCapabilities,
  checkedOrigins,
  loopbackRequest,
} = require('./protocol.cjs')

class ServiceHost extends EventEmitter {
  constructor(options = {}) {
    super()
    this.options = options
    this.settings = resolveServiceSettings(options)
    this.identity = serviceIdentity({
      ...options.identity,
      instanceId: options.identity?.instanceId || randomUUID(),
    })
    this.sessionToken = checkedToken(options.sessionToken ||
      randomBytes(32).toString('base64url'))
    if (options.control) {
      checkedToken(options.control.token)
      if (options.control.token === this.sessionToken)
        throw new Error('Operator and client tokens must be different')
      if (typeof options.control.handle !== 'function')
        throw new Error('Control requires an explicit operator handler')
    }
    this.capabilities = checkedCapabilities(options.capabilities)
    this.baseOrigins = checkedOrigins(options.allowedOrigins)
    this.origins = new Set(this.baseOrigins)
    this.now = options.now ||
      (options.clock ? () => options.clock.now : Date.now)
    this.clipboard = options.clipboard || null
    this.api = null
    this.control = null
    this.server = null
    this.sockets = new Set()
    this.web = { enabled: Boolean(this.settings.webRoot), state: 'disabled' }
    this.state = 'new'
    this.phase = 'Waiting'
    this.stage = null
    this.completedStages = new Set()
    this.url = null
    this.startedAt = null
    this.starting = null
    this.closing = null
    this.cleanup = null
    this.closeRequested = false
    this.errorCount = 0
  }
  start() {
    if (this.closeRequested)
      return Promise.reject(new Error('Service owner is closed'))
    if (this.state === 'ready') return Promise.resolve(this.descriptor())
    if (this.starting) return this.starting
    if (this.state !== 'new')
      return Promise.reject(new Error('Service owner cannot be restarted'))
    this.state = 'starting'
    this.startedAt = this.now()
    this.starting = Promise.resolve().then(() => this.startOwner())
    return this.starting
  }
  listen() {
    return this.start()
  }
  async startOwner() {
    try {
      this.requireOpen()
      this.progress('Opening listener', 'listener')
      this.requireOpen()
      this.server = (this.options.createServer || createServer)(
        (req, res) => this.handle(req, res),
      )
      this.server.requestTimeout = 30000
      this.server.headersTimeout = 10000
      this.server.keepAliveTimeout = 5000
      this.server.on('connection', socket => {
        this.sockets.add(socket)
        socket.once('close', () => this.sockets.delete(socket))
      })
      await bind(this.server, this.settings.port,
        this.settings.host === 'localhost' ? '127.0.0.1' : this.settings.host)
      this.requireOpen()
      const port = this.server.address().port
      const host = this.settings.host.includes(':')
        ? '[' + this.settings.host + ']' : this.settings.host
      this.url = new URL('http://' + host + ':' + port).origin
      this.origins.add(this.url)
      this.progress('Listener ready', 'listener', true)
      this.requireOpen()

      if (this.capabilities.has('clipboard') && !this.clipboard) {
        this.progress('Preparing native clipboard', 'native')
        this.requireOpen()
        const create = this.options.createClipboard || defaultClipboard
        this.clipboard = await create(this.options.clipboardOptions || {})
        this.requireOpen()
      }
      this.selectCapabilities()
      if (this.capabilities.has('native-paste') && this.clipboard.warm) {
        // Start the retained worker before the first shortcut, not at import.
        // The optional helper cannot block unrelated service readiness.
        void this.clipboard.warm().then(result => {
          if (this.closeRequested) return
          this.log(result.available ? 'info' : 'warn', result.available
            ? 'Native paste worker ready' : 'Native paste worker not ready')
        }).catch(() => {})
      }
      if (this.capabilities.has('clipboard'))
        this.progress('Native clipboard owner ready', 'native', true)
      this.requireOpen()
      this.api = createApi({
        capabilities: this.capabilities,
        clipboard: this.clipboard,
        sessionToken: this.sessionToken,
        requireClientToken: this.options.requireClientToken !== false,
        allowExtensionClipboard: this.options.allowExtensionClipboard === true,
        origins: this.origins,
        ownWebOrigin: req => this.web.state === 'ready' &&
          req.headers.origin === 'http://' + req.headers.host,
        identity: this.identity,
        storageIdentity: this.options.openRepository ?
          this.options.storageIdentity : () => this.storageIdentity(),
        maxBodyBytes: this.options.maxBodyBytes,
        health: () => this.health(),
        modelStatus: this.options.modelStatus,
        log: (...args) => this.log(...args),
        openRepository: this.capabilities.has('storage')
          ? () => this.openRepository() : null,
      })
      if (this.capabilities.has('storage'))
        this.progress('Storage API ready (opens on demand)', 'storage', true)
      if (this.options.control) {
        this.control = createControl({
          ...this.options.control,
          identity: this.identity,
          url: this.url,
          status: () => this.status(),
          log: (...args) => this.log(...args),
        })
      }
      if (this.settings.webRoot) {
        this.progress('Checking prebuilt web client', 'web')
        this.requireOpen()
        this.web = await (this.options.prepareWeb || prepareWeb)(
          this.settings.webRoot,
        )
        if (this.web.state !== 'ready')
          this.log('warn', 'Prebuilt web client is unavailable')
        else this.progress('Prebuilt web client ready', 'web', true)
        this.requireOpen()
      }
      this.requireOpen()
      this.state = 'ready'
      this.progress('Ready')
      this.requireOpen()
      const descriptor = this.descriptor()
      this.emit('ready', descriptor)
      return descriptor
    } catch (error) {
      if (!this.closeRequested) this.log('error', 'Service startup failed', error)
      try {
        await this.cleanupOwner()
      } catch (cleanup) {
        this.state = 'error'
        throw new AggregateError([error, cleanup],
          'Service startup failed and cleanup was not confirmed')
      }
      this.state = this.closeRequested ? 'closed' : 'error'
      throw error
    }
  }
  requireOpen() {
    if (!this.closeRequested) return
    const error = new Error('Service startup cancelled by Stop')
    error.code = 'SERVICE_START_CANCELLED'
    throw error
  }
  selectCapabilities() {
    if (!this.clipboard || this.clipboard.available === false ||
        typeof this.clipboard.read !== 'function' ||
        typeof this.clipboard.write !== 'function')
      this.capabilities.delete('clipboard')
    if (!this.capabilities.has('clipboard') ||
        this.clipboard?.supportsPaste !== true ||
        typeof this.clipboard.paste !== 'function')
      this.capabilities.delete('native-paste')
  }
  async storageIdentity() {
    const dir = path.join(this.settings.dataRoot, 'storage')
    const file = path.join(dir, 'workspace-owner-v1')
    await mkdir(dir, { recursive: true, mode: 0o700 })
    try {
      await writeFile(file, randomUUID(), { flag: 'wx', mode: 0o600 })
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
    const id = await readFile(file, 'utf8')
    if (!/^[a-f0-9-]{36}$/.test(id))
      throw new Error('Invalid workspace owner identity')
    return id
  }
  async openRepository() {
    const options = { dir: path.join(this.settings.dataRoot, 'storage') }
    if (this.options.openRepository)
      return this.options.openRepository(options)
    const storage = await import('../storage/levelplane.mjs')
    return storage.openRepository(options)
  }
  async handle(req, res) {
    try {
      if (!loopbackRequest(req, this.server))
        return json(res, 421, { error: 'loopback-host-required' })
      const url = new URL(req.url, 'http://simple-stt.invalid')
      if (url.pathname === '/api/health' && req.method === 'GET')
        return json(res, 200, this.health())
      if (this.control && await this.control.handler(req, res, url)) return
      if (this.state !== 'ready')
        return json(res, 503, {
          error: this.closeRequested ? 'host-closing' : 'host-starting',
          deliveryUncertain: false,
        })
      if (await this.api.handler(req, res, url)) return
      if (this.web.state === 'ready' && this.options.modelAssets) {
        for (const assets of this.options.modelAssets)
          if (await assets.handler(req, res, url, this.web.root)) return true
      }
      return serveWeb(this.web, url.pathname, res, req.method)
    } catch (error) {
      this.log('error', 'Service request failed', error)
      return json(res, 500, { error: 'request-failed' })
    }
  }
  setAllowedOrigins(additional) {
    this.requireOpen()
    const next = checkedOrigins([
      ...this.baseOrigins, ...additional,
    ])
    if (this.url) next.add(this.url)
    // The API retains the Set, so live policy changes must mutate it in place.
    this.origins.clear()
    for (const origin of next) this.origins.add(origin)
  }
  async setWeb(root) {
    this.requireOpen()
    const web = await (this.options.prepareWeb || prepareWeb)(root)
    this.requireOpen()
    if (root && web.state !== 'ready')
      throw new Error('Prebuilt web client is unavailable: ' + root)
    this.web = web
    return web
  }
  descriptor() {
    return {
      ...this.identity,
      url: this.url,
      ready: this.state === 'ready',
      capabilities: [...this.capabilities].sort(),
      pid: process.pid,
    }
  }
  health() {
    return {
      ...this.identity,
      status: this.state,
      uptime: this.startedAt === null ? 0 : this.now() - this.startedAt,
    }
  }
  status() {
    return {
      ...this.descriptor(),
      state: this.state,
      phase: this.phase,
      stage: this.stage,
      completedStages: [...this.completedStages],
      port: this.server?.address()?.port || this.settings.port,
      dataRoot: this.settings.dataRoot,
      connections: this.sockets.size,
      uptime: this.startedAt === null ? 0 : this.now() - this.startedAt,
      errorCount: this.errorCount,
      web: { enabled: this.web.enabled, state: this.web.state,
        ...(this.web.error ? { error: this.web.error } : {}) },
    }
  }
  progress(phase, stage = null, completed = false) {
    this.phase = phase
    this.stage = stage
    if (completed && stage) this.completedStages.add(stage)
    const status = this.status()
    this.emit('phase', { ...this.identity, phase, stage, state: this.state,
      completedStages: [...this.completedStages] })
    this.emit('status', status)
    this.log('info', phase)
  }
  log(level, message, error) {
    const detail = error?.message ? ': ' + error.message : ''
    const secrets = [this.sessionToken, this.options.control?.token]
      .filter(Boolean)
    let text = String(message || '') + detail
    for (const secret of secrets) text = text.split(secret).join('[redacted]')
    const entry = {
      time: new Date(this.now()).toISOString(),
      level,
      message: text.slice(0, 2000),
    }
    if (level === 'error') this.errorCount += 1
    this.emit('log', entry)
    if (typeof this.options.logger === 'function') this.options.logger(entry)
  }
  close() {
    if (this.closing) return this.closing
    this.closeRequested = true
    this.state = 'closing'
    this.phase = 'Closing'
    this.closing = Promise.resolve().then(async () => {
      this.progress('Closing')
      await this.starting?.catch(() => {})
      await this.cleanupOwner()
      this.state = 'closed'
      this.progress('Closed')
      this.emit('closed')
    }).catch(error => {
      this.state = 'error'
      this.progress('Cleanup unconfirmed')
      throw error
    })
    return this.closing
  }
  dispose() {
    return this.close()
  }
  cleanupOwner() {
    if (!this.cleanup) {
      this.cleanup = (async () => {
        const results = await Promise.allSettled([
          Promise.resolve().then(() => this.api
            ? this.api.close() : this.clipboard?.dispose?.()),
          closeServer(this.server, this.sockets),
        ])
        const errors = results.filter(result => result.status === 'rejected')
          .map(result => result.reason)
        if (errors.length)
          throw new AggregateError(errors, 'Service cleanup was not confirmed')
      })()
    }
    return this.cleanup
  }
}

async function defaultClipboard(options) {
  const adapter = await import('../native/node.mjs')
  return adapter.createNodeClipboard(options)
}

function checkedToken(token) {
  if (typeof token !== 'string' || token.length < 16 ||
      token.length > 256 || /\s/.test(token))
    throw new Error('Authorization tokens must be 16–256 nonspace characters')
  return token
}

function bind(server, port, host) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      server.off('error', reject)
      resolve()
    })
  })
}

function closeServer(server, sockets) {
  for (const socket of sockets) socket.destroy()
  if (!server?.listening) return Promise.resolve()
  return new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve())
  })
}

function createServiceHost(options = {}) {
  return new ServiceHost(options)
}

module.exports = { ServiceHost, createServiceHost }
