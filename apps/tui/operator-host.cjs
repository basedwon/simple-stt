// apps/tui/operator-host.cjs

const { EventEmitter } = require('node:events')
const { spawn } = require('node:child_process')
const { mkdir } = require('node:fs/promises')
const path = require('node:path')
const { hostSettings } = require('../web/server/config')
const { checkedOrigins } = require('../../packages/daemon/core/protocol.cjs')
const { models, modelPaths, installed, browserModels, ttsModels,
  browserModelInstalled } = require('./model-catalog.cjs')

function preferences(value = {}) {
  return {
    web: value.web !== false,
    model: models.some(item => item.id === value.model)
      ? value.model : 'punct',
    autoModel: value.autoModel === true,
    autoTts: value.autoTts === true,
    ttsModel: ttsModels.some(item => item.id === value.ttsModel)
      ? value.ttsModel : 'piper',
    kokoroBackend: ['auto', 'cpu', 'gpu'].includes(value.kokoroBackend)
      ? value.kokoroBackend : 'auto',
    origins: [...checkedOrigins(value.origins || [])],
  }
}

async function openPreferences(settings) {
  const { default: Levelplane } = await import('levelplane')
  await mkdir(settings.dataRoot, { recursive: true, mode: 0o700 })
  const db = await Levelplane.init({
    dir: settings.dataRoot, name: 'operator',
  })
  try {
    return {
      value: preferences(await db.get('settings') || {}),
      save: value => db.put('settings', value),
      close: () => db.close(),
    }
  } catch (error) {
    await db.close()
    throw error
  }
}

async function createOperatorHost(options) {
  const settings = hostSettings(options)
  const store = await (options.openPreferences || openPreferences)(settings)
  return new OperatorHost({ ...options, settings, store })
}

class OperatorHost extends EventEmitter {
  constructor(options) {
    super()
    this.options = options
    this.settings = options.settings
    this.store = options.store
    this.config = options.config
    this.prefs = preferences(options.store.value)
    this.logs = []
    this.started = Date.now()
    this.web = null
    this.webState = 'new'
    this.model = null
    this.installing = null
    this.modelState = 'stopped'
    this.tts = null
    this.ttsState = 'stopped'
    this.closed = false
    this.tasks = Promise.resolve()
    this.controlTasks = Promise.resolve()
    this.spawn = options.spawn || spawn
    this.isInstalled = options.isInstalled || installed
    this.browserInstalled = options.browserInstalled || browserModelInstalled
    this.forwardLog = entry => {
      this.logs.push(entry)
      if (this.logs.length > 100) this.logs.shift()
      this.emit('log', entry)
    }
    this.changed = () => this.emit('status', this.status())
    if (this.settings.mode === 'development')
      this.restart = () => this.queue(async () => {
        if (this.web?.restart) return this.web.restart()
        if (!this.web) return this.startWeb()
      }, 'controlTasks')
  }
  status() {
    const web = this.web?.status() || {}
    const webState = this.webState === 'ready' ? web.state : this.webState
    return {
      ...web,
      mode: this.settings.mode,
      dataRoot: this.settings.dataRoot,
      state: webState === 'disabled' ? 'ready' : webState,
      web: { state: webState },
      phase: web.phase || (webState === 'disabled' ? 'Web disabled' : ''),
      uptime: Date.now() - this.started,
      errorCount: this.logs.filter(entry => entry.level === 'error').length,
      port: web.port || null, url: web.url || null,
      connections: web.connections || 0,
      operator: {
        ...this.prefs, modelState: this.modelState,
        activeModel: this.model?.id || null,
        activeTts: this.tts?.id || null, ttsState: this.ttsState,
        ttsBackend: this.tts?.backend || null,
        installing: this.installing?.id || null,
        models: [...models.filter(item => item.id !== 'compact' ||
          this.model?.id === 'compact' || this.prefs.model === 'compact'), ...ttsModels, ...browserModels].map(item => ({
          id: item.id, title: item.title, size: item.size,
          browser: Boolean(item.browser), tts: Boolean(item.tts),
          installed: item.browser ? this.browserInstalled(this.config, item.id)
            : this.isInstalled(this.config, item.id),
        })),
      },
    }
  }
  log(level, type, message) {
    this.forwardLog({
      at: new Date().toISOString(), level, type,
      text: String(message).slice(0, 400),
    })
  }
  queue(action, lane = 'tasks') {
    const result = this[lane].then(() => {
      if (this.closed) throw new Error('Host is closed')
      return action()
    })
    this[lane] = result.catch(error => {
      if (!this.closed) this.log('error', 'operator', error.message)
    })
    return result
  }
  save(patch) {
    // All preference writes share one short queue, including model changes.
    // A slow model download or startup must not hold web/preferences.
    return this.queue(async () => {
      const changes = typeof patch === 'function' ? patch(this.prefs) : patch
      const next = preferences({ ...this.prefs, ...changes })
      await this.store.save(next)
      this.prefs = next
      this.changed()
    }, 'controlTasks')
  }
  configure(patch) {
    return this.save(patch)
  }
  addOrigins(origins) {
    return this.save(current => ({ origins: [...current.origins, ...origins] }))
  }
  async listen() {
    try {
      const url = this.prefs.web || this.options.forceWeb
        ? await this.queue(() => this.startWeb(), 'controlTasks') : null
      if (!url) {
        this.webState = 'disabled'
        this.changed()
      }
      return url
    } finally {
      if (this.prefs.autoModel)
        this.queue(() => this.startModel(this.prefs.model)).catch(() => {})
      if (this.prefs.autoTts)
        this.queue(() => this.startTts()).catch(() => {})
    }
  }
  async startWeb() {
    if (this.closed) throw new Error('Host is closed')
    if (this.web) return this.web.status().url
    this.webState = 'starting'
    const web = await this.options.createWeb(this.options.webOptions)
    this.web = web
    web.on('status', this.changed)
    web.on('log', this.forwardLog)
    this.changed()
    try {
      const url = await web.listen()
      if (this.closed) throw new Error('Host is closed')
      this.webState = 'ready'
      this.changed()
      return url
    } catch (error) {
      await this.stopWeb()
      this.webState = 'error'
      this.changed()
      throw error
    }
  }
  async stopWeb() {
    if (this.web) {
      const web = this.web
      await web.close()
      web.off('status', this.changed)
      web.off('log', this.forwardLog)
      this.web = null
    }
    this.webState = 'disabled'
    this.changed()
  }
  toggleWeb() {
    return this.queue(() => this.web ? this.stopWeb() : this.startWeb(),
      'controlTasks')
  }
  baseOrigins() {
    const port = this.web?.status().port || this.settings.port
    const local = port ? [
      'http://localhost:' + port, 'http://127.0.0.1:' + port,
      'http://[::1]:' + port,
    ] : []
    return [...checkedOrigins([...local,
      ...(this.options.webOptions.allowedOrigins || [])])]
  }
  origins() {
    return [...checkedOrigins([...this.baseOrigins(), ...this.prefs.origins])]
  }
  modelOriginArgs() {
    const file = this.store.originsFile
    // The daemon persists its additional grants atomically. Its children
    // read that same source for new requests, never a stale CLI snapshot.
    const origins = file ? this.baseOrigins() : this.origins()
    return [
      ...origins.flatMap(origin => ['--origin', origin]),
      ...(file ? ['--origins-file', file] : []),
    ]
  }
  modelStatus(origin) {
    const state = (task, phase, variant, items) => {
      const allowed = this.store.originsFile
        ? this.origins() : task?.origins || this.origins()
      if (!allowed.includes(origin)) return { state: 'unauthorized' }
      if (task) return { state: phase, variant: task.id }
      if (this.installing && items.some(item => item.id === this.installing.id))
        return { state: 'installing', variant: this.installing.id }
      return {
        state: phase === 'error' ? 'error' :
          this.isInstalled(this.config, variant) ? 'stopped' : 'not-installed',
        variant,
      }
    }
    const tts = id => {
      const active = this.tts?.id === id ? this.tts : null
      const result = state(active, active || this.prefs.ttsModel === id
        ? this.ttsState : 'stopped', id, ttsModels.filter(item => item.id === id))
      return active?.backend && result.state === 'ready'
        ? { ...result, backend: active.backend } : result
    }
    return {
      sherpa: state(this.model, this.modelState, this.prefs.model, models),
      piper: tts('piper'), 'kokoro-server': tts('kokoro-server'),
    }
  }
  modelAction(id) {
    return this.queue(async () => {
      if (browserModels.some(item => item.id === id)) {
        if (!this.browserInstalled(this.config, id)) await this.installModel(id)
        else this.log('info', 'model-installed', id +
          ' is available in browser settings')
        return
      }
      if (ttsModels.some(item => item.id === id)) {
        if (this.tts?.id === id) return this.stopTts()
        if (!this.isInstalled(this.config, id)) return this.installModel(id)
        await this.stopTts()
        await this.save({ ttsModel: id })
        return this.startTts(id)
      }
      if (this.model?.id === id) return this.stopModel()
      if (!this.isInstalled(this.config, id)) {
        await this.installModel(id)
        return
      }
      await this.stopModel()
      await this.startModel(id)
    })
  }
  installModel(id) {
    const browserModel = browserModels.find(item => item.id === id)
    const args = id === 'kokoro-server' ? [
      path.join(this.settings.projectRoot, 'scripts/install-kokoro-server.cjs'),
      modelPaths(this.config, id).root,
    ] : browserModel ? [
      path.join(this.settings.projectRoot, 'scripts', browserModel.script),
      this.config.resolve('@@data/models/' + browserModel.folder + '/'),
    ] : id === 'piper' ? [
      path.join(this.settings.projectRoot, 'scripts/install-piper.py'),
      modelPaths(this.config, id).root,
    ] : [
      path.join(this.settings.projectRoot, 'scripts/install-sherpa.py'),
      '--root', modelPaths(this.config, id).root, '--variant', id,
    ]
    const task = this.launch(id, id === 'kokoro-server' ? process.execPath
      : this.options.python || process.env.SIMPLE_STT_PYTHON ||
        (process.platform === 'win32' ? 'python' : 'python3'), args)
    this.installing = task
    this.changed()
    return task.done.then(code => {
      if (code !== 0) throw new Error('Model installation failed')
      this.log('info', 'model-installed', id)
    }).finally(() => {
      if (this.installing === task) this.installing = null
      this.changed()
    })
  }
  async startModel(id) {
    if (this.model) throw new Error('Stop current model first')
    if (!this.isInstalled(this.config, id))
      throw new Error('Install selected model first')
    const { folder, python } = modelPaths(this.config, id)
    const origins = this.origins()
    if (!origins.length) throw new Error('Configure a permitted origin')
    const task = this.launch(id, python, [
      path.join(this.settings.projectRoot, 'scripts/sherpa-local.py'),
      '--model', folder, '--port', '6006',
      '--parent-pid', String(process.pid),
      ...this.modelOriginArgs(),
    ])
    task.origins = origins
    this.model = task
    this.modelState = 'starting'
    this.changed()
    task.done.then(code => {
      if (this.model !== task) return
      this.model = null
      this.modelState = code === 0 ? 'stopped' : 'error'
      if (code && !this.closed)
        this.log('error', 'model-exited', id + ' exited')
      this.changed()
    })
    let timer
    try {
      await Promise.race([
        task.ready,
        task.done.then(() => { throw new Error('Model exited before ready') }),
        new Promise((resolve, reject) => {
          timer = setTimeout(() => reject(new Error('Model startup timed out')),
            30000)
        }),
      ])
      if (this.model !== task || this.closed)
        throw new Error('Model start cancelled')
      this.modelState = 'ready'
      this.changed()
    } catch (error) {
      await this.stopModel()
      throw error
    } finally {
      clearTimeout(timer)
    }
  }
  async startTts(id = this.prefs.ttsModel) {
    const kokoro = id === 'kokoro-server'
    if (this.tts) return
    if (!this.isInstalled(this.config, id))
      throw new Error('Install selected TTS model first')
    const { folder, python } = modelPaths(this.config, id)
    const origins = this.origins()
    if (!origins.length) throw new Error('Configure a permitted origin')
    const task = this.launch(id, kokoro ? process.execPath : python, [
      path.join(this.settings.projectRoot, kokoro
        ? 'scripts/kokoro-local.cjs' : 'scripts/piper-local.py'),
      ...(kokoro ? ['--backend', this.prefs.kokoroBackend] : []),
      '--model', folder, '--port', '6007',
      '--parent-pid', String(process.pid),
      ...this.modelOriginArgs(),
    ])
    task.origins = origins
    this.tts = task
    this.ttsState = 'starting'
    this.changed()
    task.done.then(code => {
      if (this.tts !== task) return
      this.tts = null
      this.ttsState = code === 0 ? 'stopped' : 'error'
      if (code && !this.closed) this.log('error', 'tts-exited', id + ' exited')
      this.changed()
    })
    let timer
    try {
      await Promise.race([
        task.ready,
        task.done.then(() => { throw new Error(id + ' exited before ready') }),
        new Promise((resolve, reject) => {
          timer = setTimeout(() => reject(new Error(id + ' startup timed out')),
            kokoro ? 60000 : 30000)
        }),
      ])
      if (this.tts !== task || this.closed)
        throw new Error(id + ' start cancelled')
      this.ttsState = 'ready'
      this.changed()
    } catch (error) {
      await this.stopTts()
      this.ttsState = 'error'
      this.changed()
      throw error
    } finally { clearTimeout(timer) }
  }
  async stopTts() {
    const task = this.tts
    this.tts = null
    this.ttsState = 'stopped'
    await this.terminate(task)
    this.changed()
  }
  launch(id, command, args) {
    const child = this.spawn(command, args, {
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
      detached: process.platform !== 'win32',
    })
    let ready
    const task = { id, child, ready: new Promise(resolve => { ready = resolve }) }
    let tail = ''
    child.stdout?.on('data', chunk => {
      const lines = (tail + String(chunk)).split('\n')
      tail = lines.pop().slice(-400)
      for (const line of lines) {
        if (line.startsWith('Kokoro ready at ')) {
          task.backend = /\((gpu|cpu)\)$/.exec(line)?.[1]
          ready()
        }
        if (line.startsWith('Sherpa ready at ') ||
            line.startsWith('Piper ready at ')) ready()
        if (line) this.log('info', 'model-' + id, line)
      }
    })
    let errorTail = ''
    const errorLine = line => {
      if (!this.closed && line) this.log('error', 'model-' + id, line)
    }
    child.stderr?.on('data', chunk => {
      const lines = (errorTail + String(chunk)).split('\n')
      errorTail = lines.pop().slice(-400)
      for (const line of lines) errorLine(line)
    })
    child.stderr?.once('end', () => errorLine(errorTail))
    task.done = new Promise(resolve => {
      child.once('error', () => resolve(-1))
      child.once('close', code => resolve(code ?? -1))
    })
    return task
  }
  async terminate(task) {
    if (!task || task.child.exitCode !== null) return task?.done
    const signal = name => {
      try {
        if (process.platform !== 'win32' && task.child.pid)
          process.kill(-task.child.pid, name)
        else task.child.kill(name)
      } catch (error) {
        if (error.code !== 'ESRCH') throw error
      }
    }
    signal('SIGTERM')
    const timer = setTimeout(() => signal('SIGKILL'), 2000)
    try { await task.done } finally { clearTimeout(timer) }
  }
  async stopModel() {
    const task = this.model
    this.model = null
    this.modelState = 'stopped'
    await this.terminate(task)
    this.changed()
  }
  close() {
    if (this.closing) return this.closing
    this.closed = true
    this.closing = (async () => {
      await Promise.allSettled([
        this.terminate(this.installing), this.stopModel(), this.stopTts(),
      ])
      await Promise.all([this.tasks, this.controlTasks])
      try { await this.stopWeb() } finally { await this.store.close() }
    })()
    return this.closing
  }
}

module.exports = { createOperatorHost, preferences, OperatorHost }
