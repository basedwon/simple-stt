// packages/daemon/cli/commands.cjs

const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { createServiceHost, loadServiceConfig } = require('../service.cjs')
const {
  Admission,
  exited,
  identity,
  Lifecycle,
  MAX_LOGS,
  publicOwner,
} = require('./lifecycle.cjs')
const { failure, safeText } = require('./client.cjs')

function credentials(settings, options = {}) {
  const file = settings.credentialsFile
  try {
    const stat = fs.lstatSync(file)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 8192)
      throw failure('Service credentials file is invalid', 'CREDENTIALS')
    if (process.platform !== 'win32' && (stat.mode & 0o077))
      throw failure('Service credentials must be private (mode 0600)',
        'CREDENTIALS')
    const value = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (typeof value.sessionToken !== 'string' ||
        value.sessionToken.length < 32)
      throw failure('Service client token is invalid', 'CREDENTIALS')
    return value
  } catch (error) {
    if (error.code !== 'ENOENT' || !options.create) throw error
  }
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const value = { sessionToken: crypto.randomBytes(32).toString('hex') }
  try {
    fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600, flag: 'wx' })
    return value
  } catch (error) {
    if (error.code === 'EEXIST') return credentials(settings)
    throw error
  }
}

function defaultWebRoot(directories) {
  if (!directories) {
    directories = [path.resolve(__dirname, '../web')]
    const source = path.resolve(__dirname, '../../..')
    const development = fs.existsSync(path.join(source, 'scripts/build.cjs'))
      && fs.existsSync(path.join(source, 'apps/web/client/index.html'))
    const consumer = fs.existsSync(path.join(source, '.simple-stt-public.json'))
    if (development || consumer)
      directories.push(path.join(source, 'dist/web'))
  }
  return directories.find(directory => {
    try {
      return fs.lstatSync(path.join(directory, 'index.html')).isFile()
    } catch { return false }
  }) || null
}

async function settingsFor(options = {}, dependencies = {}, action) {
  const load = dependencies.loadServiceConfig || loadServiceConfig
  const web = defaultWebRoot(dependencies.webDirectories)
  const layout = !options.rootDir && !options.config &&
    !dependencies.loadServiceConfig && !dependencies.createLifecycle
    ? require('../config/migrate.cjs').prepareDefaultLayout(action) : {}
  const settings = await load({
    ...layout,
    defaultWebRoot: web,
    defaultCapabilities: ['storage', 'clipboard', 'native-paste'],
    defaultRequireClientToken: false,
    ...(options.requireToken ? { requireClientToken: true } : {}),
    ...(options.rootDir ? { rootDir: options.rootDir } : {}),
    ...(options.config ? { configFile: options.config } : {}),
    ...(options.dataRoot ? { dataRoot: options.dataRoot } : {}),
    ...(options.port ? { port: options.port } : {}),
    ...(options.allowOrigin ? { allowedOrigins: options.allowOrigin } : {}),
    ...(options.grant ? { capabilities: options.grant } : {}),
    ...(options.web === false ? { webRoot: null } : {}),
    ...(options.web ? { webRoot: options.web === true
      ? web || path.resolve(__dirname, '../web')
      : path.resolve(options.web) } : {}),
  })
  if (options.web !== undefined) settings.operatorWebOverride =
    options.web !== false
  return settings
}

function print(output, value, json = false) {
  if (json) return output.write(JSON.stringify(value) + '\n')
  output.write(`Simple STT  ${value.state || 'ready'}\n`)
  if (value.url) output.write(`Local service  ${value.url}\n`)
  if (value.web?.state === 'ready')
    output.write(`Web app  ${value.url}\n`)
  else if (value.web?.enabled)
    output.write('Web app  unavailable; check the prebuilt directory\n')
  if (value.pid) output.write(
    `PID ${value.pid}  generation ${value.generation}\n`,
  )
  if (value.dataRoot) output.write(`Data  ${value.dataRoot}\n`)
  if (value.error) output.write(`Error  ${safeText(value.error)}\n`)
}

class Commands {
  constructor(options = {}) {
    this.output = options.output || process.stdout
    this.errorOutput = options.errorOutput || process.stderr
    this.input = options.input || process.stdin
    this.proc = options.process || process
    this.options = options
    this.makeLifecycle = options.createLifecycle ||
      (settings => new Lifecycle({ settings }))
    this.makeTerminal = options.createTerminal || (settings =>
      new (require('./terminal.cjs').ServiceTerminal)(settings))
  }
  async execute(action, options = {}) {
    if (action === '_serve')
      return serve(options, this.options)
    const settings = await settingsFor(options, this.options, action)
    if (action === 'credentials') {
      const value = credentials(settings)
      this.output.write(value.sessionToken + '\n')
      return
    }
    if (action === 'config') {
      const value = { ...settings }
      delete value.sessionToken
      this.output.write(JSON.stringify(value, null, 2) + '\n')
      return value
    }
    if (action === 'start')
      settings.sessionToken = credentials(settings, { create: true })
        .sessionToken
    const lifecycle = this.makeLifecycle(settings)
    lifecycle.foreground = action === 'start' && !options.detach
    if (action === 'start' || action === 'attach')
      return this.foreground(action, options, lifecycle)
    try {
      if (action === 'restart') {
        const owner = lifecycle.store.read()
        if (owner?.settings && !exited(owner))
          lifecycle.settings = owner.settings
        else settings.sessionToken = credentials(settings, { create: true })
          .sessionToken
        await lifecycle.restart()
      } else if (action === 'stop') await lifecycle.stop()
      else if (action === 'logs') {
        await lifecycle.refresh()
        if (options.follow)
          return await this.foreground('logs', options, lifecycle)
        for (const entry of lifecycle.logs)
          this.output.write(formatLog(entry))
        return
      } else await lifecycle.inspectOwner()
      const status = lifecycle.status()
      print(this.output, status, options.json)
      if (action === 'health' && !status.ready) this.proc.exitCode = 1
      return status
    } finally {
      lifecycle.close()
    }
  }
  async foreground(action, options, lifecycle) {
    let created = false
    let terminal
    let stopping
    let ready = false
    let finish
    const done = new Promise(resolve => { finish = resolve })
    const detach = async () => {
      if (created) lifecycle.detach?.()
      await terminal?.close()
      lifecycle.close()
      finish()
    }
    const stop = async () => {
      if (stopping) return stopping
      stopping = (async () => {
        if (created) await lifecycle.stop()
        await detach()
      })().catch(error => {
        stopping = null
        this.errorOutput.write(safeText(error.message) + '\n')
      })
      return stopping
    }
    let requestedQuit = false
    const quit = () => {
      requestedQuit = true
      if (ready) return stop()
      if (action === 'start') lifecycle.cancelStart?.()
    }
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP']
    const textInput = !options.detach &&
      (options.tui === false || action === 'logs')
    for (const signal of signals) this.proc.on(signal, quit)
    this.input.once?.('end', quit)
    this.input.once?.('close', quit)
    this.output.once?.('close', quit)
    this.output.once?.('error', quit)
    try {
      if (textInput) this.input.resume?.()
      if (options.tui !== false && !options.detach && action !== 'logs') {
        terminal = this.makeTerminal({
          host: lifecycle,
          input: this.input,
          output: this.output,
          process: this.proc,
          onQuit: quit,
          onDetach: detach,
          creator: () => created,
          getConnection: request => {
            const owner = lifecycle.selected
            const settings = owner?.settings || lifecycle.settings
            const requireClientToken = settings.requireClientToken !== false
            return {
              url: owner?.url || '',
              requireClientToken,
              allowedOrigins: [...new Set([
                ...(settings.allowedOrigins || []),
                ...(owner?.operator?.origins || []),
              ])],
              ...(requireClientToken && request?.reveal && owner?.ready ? {
                token: settings.sessionToken || '',
              } : {}),
            }
          },
        })
        terminal.start()
      }
      if (action === 'start' || action === 'attach') {
        const result = await lifecycle[action]()
        created = result.created
        if (!created) lifecycle.foreground = false
      }
      ready = true
      if (requestedQuit) await stop()
      if (options.detach) {
        print(this.output, lifecycle.status(), options.json)
        await detach()
        return lifecycle.status()
      }
      if (action === 'logs') {
        for (const entry of lifecycle.logs)
          this.output.write(formatLog(entry))
        lifecycle.on('log', entry => this.output.write(formatLog(entry)))
      } else if (!terminal || terminal.interactive === false) {
        print(this.output, lifecycle.status(), options.json)
        lifecycle.on('log', entry => this.output.write(formatLog(entry)))
      }
      lifecycle.follow()
      await done
    } finally {
      for (const signal of signals) this.proc.off(signal, quit)
      this.input.off?.('end', quit)
      this.input.off?.('close', quit)
      this.output.off?.('close', quit)
      this.output.off?.('error', quit)
      if (textInput) {
        this.input.pause?.()
        this.input.unref?.()
      }
      await terminal?.close()
      lifecycle.close()
    }
  }
}

function formatLog(entry) {
  return `${safeText(entry.time || entry.at)} ` +
    `[${safeText(entry.level || 'info')}] ` +
    `${safeText(entry.message || entry.text)}\n`
}

async function serve(options, dependencies = {}) {
  const store = dependencies.store || new Admission(options.runtimeRoot)
  let owner = store.read()
  if (!owner || owner.instanceId !== options.instance ||
      store.locked() !== owner.instanceId)
    throw failure('Service child admission is invalid', 'OWNER')
  const proc = dependencies.process || process
  const inspect = dependencies.inspect || identity
  owner = { ...owner, pid: proc.pid, process: inspect(proc.pid),
    startedAt: Date.now(), logs: [] }
  store.write(owner)
  let sequence = 0
  let host
  let manager
  let closing
  let finish
  let closeFailed = false
  let persistenceFailure
  let retained
  let creatorWatch
  const clear = dependencies.clearInterval || clearInterval
  const interval = dependencies.setInterval || setInterval
  const done = new Promise(resolve => { finish = resolve })
  const secrets = [owner.operatorToken, owner.settings.sessionToken]
  const publish = fields => {
    owner = { ...owner, ...fields }
    try { store.write(owner) }
    catch (error) {
      persistenceFailure = error
      proc.exitCode = 1
      if (!closing) queueMicrotask(() => shutdown().catch(() => {}))
    }
  }
  const log = entry => {
    const record = {
      sequence: ++sequence,
      time: new Date().toISOString(),
      level: ['error', 'warn', 'info'].includes(entry.level)
        ? entry.level : 'info',
      message: safeText(entry.message || entry.text, secrets).slice(0, 1024),
    }
    publish({ logs: [...owner.logs, record].slice(-MAX_LOGS) })
  }
  const shutdown = () => {
    if (closing) return closing
    publish({ state: 'closing', phase: 'shutdown', ready: false })
    closing = (async () => {
      await manager?.operator.close()
      await host?.close()
      clear(creatorWatch)
      creatorWatch = null
      publish({ state: 'stopped', phase: 'stopped', ready: false })
      if (!persistenceFailure) store.release(owner)
      finish()
    })().catch(error => {
      closeFailed = true
      log({ level: 'error', message: error.message })
      publish({ state: 'failed', error: 'Service cleanup not confirmed',
        errorCode: 'UNCERTAIN', ready: false })
      proc.exitCode = 1
      // Keep custody when a native worker's exit was not confirmed.
      retained ||= interval(() => { proc.exitCode = 1 }, 30000)
      throw error
    })
    return closing
  }
  const onSignal = () => {
    shutdown().catch(() => {})
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
    proc.on(signal, onSignal)
  try {
    if (store.foreground?.()) creatorWatch = interval(() => {
      let lease
      try { lease = store.foreground() }
      catch { return onSignal() }
      if (!lease) {
        clear(creatorWatch)
        creatorWatch = null
      } else if (lease.instanceId !== owner.instanceId ||
          exited({ process: lease.creator }, inspect)) onSignal()
    }, 1000)
    // Source checkout owns the optional model runtime; packaged service
    // remains usable without Python installers or development sources.
    const modulePath = path.resolve(__dirname,
      '../../../apps/tui/daemon-operator.cjs')
    const installer = path.resolve(__dirname,
      '../../../scripts/install-sherpa.py')
    if (!dependencies.createServiceHost && fs.existsSync(modulePath) &&
        fs.existsSync(installer)) {
      manager = await require(modulePath).createDaemonOperator(
        owner.settings, () => host)
      manager.operator.on('log', log)
      manager.operator.on('status', value => {
        if (!closing && host) publish({
          operator: value.operator, web: host.status().web,
        })
      })
    }
    host = (dependencies.createServiceHost || createServiceHost)({
      ...owner.settings,
      ...(manager ? { webRoot: null, modelAssets: manager.assets,
        modelStatus: origin => manager.operator.modelStatus(origin) } : {}),
      identity: {
        instanceId: owner.instanceId,
        generation: owner.generation,
        kind: 'daemon',
      },
      control: {
        token: owner.operatorToken,
        handle: async input => {
          const status = { ...publicOwner(owner), ...input.status }
          if (input.action === 'logs')
            return { body: { ...status, logs: owner.logs } }
          if (input.action === 'status') return { body: status }
          if (input.action === 'operator') {
            if (!manager) throw new Error('Local model manager unavailable')
            await manager.command(input.body)
            return { body: { ...status, accepted: true } }
          }
          return {
            body: { ...status, accepted: true, action: input.action },
            afterReply: () => shutdown().catch(() => {}),
          }
        },
      },
    })
    host.on('log', log)
    host.on('phase', phase => {
      if (closing) return
      const completed = new Set(owner.completedStages)
      for (const stage of phase.completedStages || []) completed.add(stage)
      publish({ phase: phase.phase, stage: phase.stage,
        completedStages: [...completed] })
    })
    host.on('status', value => {
      if (closing) return
      const status = typeof value === 'object' ? value : host.status()
      const safe = publicOwner(status)
      const completed = new Set(['configuration', 'admission',
        ...(safe.completedStages || [])])
      publish({ ...safe, completedStages: [...completed], ready: false })
    })
    const descriptor = await host.start()
    if (manager && !closing) {
      try { await manager.start() }
      catch (error) { log({ level: 'error', message: error.message }) }
      publish({ operator: manager.operator.status().operator,
        web: host.status().web })
    }
    if (!closing) {
      publish({ ...publicOwner(descriptor), state: 'ready', phase: 'ready',
        ready: true })
      log({ level: 'info', message: 'Local service is ready' })
    }
    await done
  } catch (error) {
    const message = safeText(error.message, secrets)
    publish({ error: message, errorCode: safeText(error.code || 'START',
      secrets) })
    log({ level: 'error', message })
    if (!closeFailed) {
      try { await shutdown() } catch {}
    }
    throw failure(safeText(error.message, secrets), error.code)
  } finally {
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
      proc.off(signal, onSignal)
  }
}

module.exports = {
  Commands,
  credentials,
  formatLog,
  print,
  serve,
  settingsFor,
  defaultWebRoot,
}
