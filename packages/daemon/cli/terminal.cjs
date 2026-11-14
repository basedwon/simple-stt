// packages/daemon/cli/terminal.cjs

const readline = require('node:readline')
const { checkedOrigins } = require('../core/protocol.cjs')
const { logoSixel, probeSixel, filterTerminalReplies } =
  require('./logo.cjs')
const { renderFrame } = require('./terminal-frame.cjs')
const TerminalPainter = require('./terminal-painter.cjs')
const {
  ESC,
  ENTER_ALT,
  MAX_LOGS,
  clean,
  logText,
  logRows,
  logRecordText,
  selectableLogRows,
  terminalClipboard,
  formatDuration,
  formatElapsed,
  displayUrl,
  renderStatus,
  logoLayout,
} = require('./terminal-layout.cjs')

class ServiceTerminal extends TerminalPainter {
  constructor(opts = {}) {
    super()
    this.host = opts.host
    this.input = opts.input || process.stdin
    this.output = opts.output || process.stdout
    this.proc = opts.process || process
    this.onQuit = opts.onQuit || (async () => {})
    this.interval = opts.interval ?? 0
    this.onDetach = opts.onDetach
    this.creator = opts.creator || (() => false)
    this.getConnection = opts.getConnection
    this.operatorCursor = 0
    this.operatorTasks = Promise.resolve()
    this.webPending = null
    this.originInput = null
    this.originMode = 'edit'
    this.originReturn = 'connection'
    this.originError = ''
    this.originSaving = false
    this.connectionOwner = ''
    this.connectionOffset = 0
    this.connectionLimit = 0
    this.tokenRevealed = false
    this.imageSupported = false
    this.cell = { width: 9, height: 18 }
    this.cellAbort = null
    this.replies = null
    this.probeAbort = null
    this.logoSize = 0
    this.logoDirty = false
    this.logs = [...(this.host.logs || [])].slice(-MAX_LOGS)
    this.error = this.logs.filter(item => item.level === 'error').at(-1)
    this.interactive = Boolean(this.input.isTTY && this.output.isTTY &&
      typeof this.input.setRawMode === 'function')
    this.view = 'dashboard'
    this.follow = true
    this.logWrap = true
    this.logOffset = 0
    this.logCursor = Math.max(0, this.logs.length - 1)
    this.logAnchor = null
    this.logSelection = new Set()
    this.copyNotice = ''
    this.copyText = opts.copyText || (text => {
      this.output.write(terminalClipboard(text))
    })
    this.lastRecord = null
    this.previous = []
    this.frameSize = ''
    this.closed = false
    this.started = false
    this.alternate = false
    this.quitting = false
    this.restarting = null
    this.restartProgress = null
    this.animationTimer = null
    this.wasRaw = Boolean(this.input.isRaw)
    this.timer = null
    this.repaintTimer = null
    this.keypressData = []
    this.receive = this.receive.bind(this)
    this.key = this.key.bind(this)
    this.refresh = this.refresh.bind(this)
    this.recordLog = this.recordLog.bind(this)
    this.resize = this.resize.bind(this)
    this.onResize = () => {
      this.resize()
      this.measureCell()
    }
    this.restore = this.restore.bind(this)
  }

  start() {
    if (this.started || this.closed) return
    this.started = true
    this.host.on('status', this.refresh)
    this.host.on('log', this.recordLog)
    this.host.on('error-log', this.recordLog)
    if (!this.interactive) {
      this.input.on('data', this.receive)
      this.input.resume?.()
      this.output.write(renderStatus(this.host.status(), {
        error: this.error,
      }) + '\n')
      return
    }
    this.replies = filterTerminalReplies(this.input)
    const listeners = this.input.listeners?.('data') || []
    readline.emitKeypressEvents(this.input)
    this.input.on('keypress', this.key)
    this.keypressData = (this.input.listeners?.('data') || [])
      .filter(item => !listeners.includes(item))
    this.output.on?.('resize', this.onResize)
    this.input.setRawMode(true)
    this.input.resume?.()
    this.proc.once?.('exit', this.restore)
    this.output.write(`${ENTER_ALT}${ESC}[?25l`)
    this.alternate = true
    this.refresh()
    this.measureCell()
    this.probeAbort = new AbortController()
    probeSixel({
      input: this.input,
      write: text => this.output.write(text),
      signal: this.probeAbort.signal,
    }).then(supported => {
      if (this.closed || !supported) return
      this.imageSupported = true
      this.resize()
    })
    if (this.interval > 0) {
      this.timer = setInterval(this.refresh, this.interval)
      this.timer.unref?.()
    }
  }

  recordLog(entry) {
    if (this.closed) return
    if (this.lastRecord === entry) return
    this.lastRecord = entry
    entry = { ...entry, at: entry.at || entry.time,
      text: entry.text || entry.message, type: entry.type || 'service' }
    if (entry.level === 'error') this.error = entry
    this.logs.push(entry)
    if (this.logs.length > MAX_LOGS) {
      this.logs.shift()
      this.logCursor = Math.max(0, this.logCursor - 1)
      this.logSelection = new Set([...this.logSelection]
        .filter(index => index > 0).map(index => index - 1))
      if (this.logAnchor !== null)
        this.logAnchor = Math.max(0, this.logAnchor - 1)
    }
    if (this.follow) {
      this.logCursor = this.logs.length - 1
      this.logAnchor = null
      this.logSelection.clear()
    }
    this.refresh()
    if (!this.interactive) {
      const label = clean(entry.level || 'info')
      const text = logText(entry.text).replace(/\n/g, '\n  ')
      const details = entry.details ? `\n  ${logText(entry.details)
        .replace(/\n/g, '\n  ')}` : ''
      this.output.write(`[${label}] ${clean(entry.type)} ${text}${details}\n`)
    }
  }

  receive(chunk) {
    if (this.quitting) return
    const value = String(chunk)
    if (value === 'q' || value === '\u0003' || value === '\u0004')
      this.quit()
  }

  action(work, webPending = null) {
    if (webPending && this.webPending) return
    if (webPending) this.webPending = webPending
    const result = this.operatorTasks.then(() => {
      if (!this.closed && !this.quitting) return work()
    })
    this.operatorTasks = result.catch(error => {
      if (!this.closed) this.recordLog({ level: 'error', type: 'operator',
        text: error.message })
    }).finally(() => {
      if (webPending) this.webPending = null
      this.refresh()
    })
    if (webPending) this.refresh()
  }
  operatorKey(value, key = {}) {
    const operator = this.host.status().operator
    if (!operator || this.closed || this.quitting ||
        this.replies?.isReplying()) return false
    const shortcut = String(value || '').toLowerCase()
    if (key.ctrl && ['c', 'd'].includes(key.name))
      return false
    if (this.originInput !== null) {
      if (this.originSaving) return
      if (key.name === 'escape') return this.closeOrigins()
      if (key.name === 'return') {
        let origins
        try {
          origins = [...checkedOrigins(this.originInput
            .split(/\s+/).filter(Boolean))]
          if (this.originMode === 'add' && !origins.length)
            throw new Error('Paste an app origin')
        } catch {
          this.originError = 'Enter an exact app origin, including the scheme.'
          return this.refresh()
        }
        this.originSaving = true
        this.originError = ''
        this.action(async () => {
          try {
            if (this.originMode === 'add') await this.host.addOrigins(origins)
            else await this.host.configure({ origins })
            this.closeOrigins()
          } catch (error) {
            this.originError = 'Could not save origins. Check the service log.'
            throw error
          } finally {
            this.originSaving = false
            this.refresh()
          }
        })
        return this.refresh()
      }
      this.originError = ''
      if (key.name === 'backspace')
        this.originInput = this.originInput.slice(0, -1)
      else if (typeof value === 'string' && !key.ctrl && !key.meta &&
          /^[\x20-\x7e]+$/.test(value))
        this.originInput = (this.originInput + value).slice(0, 4096)
      return this.refresh()
    }
    if (shortcut === 'm') {
      this.view = this.view === 'models' ? 'dashboard' : 'models'
      return this.resize()
    }
    if (this.view === 'dashboard' && shortcut === 'w')
      return this.action(() => this.host.toggleWeb(),
        this.host.status().web?.state === 'ready' ? 'Stopping…' : 'Starting…')
    if (this.view === 'dashboard' && shortcut === 'a')
      return this.action(() => this.host.configure({ web: !operator.web }))
    if (this.view === 'connection' && ['a', 'o'].includes(shortcut))
      return this.openOrigins(shortcut === 'a' ? 'add' : 'edit', operator)
    if (this.view !== 'models') return false
    const items = operator.models
    this.operatorCursor = Math.min(this.operatorCursor, items.length - 1)
    const selected = items[this.operatorCursor]
    if (key.name === 'up' || key.name === 'down') {
      const delta = key.name === 'up' ? -1 : 1
      this.operatorCursor = (this.operatorCursor + delta + items.length)
        % items.length
      return this.refresh()
    }
    if (shortcut === 'a' && selected?.browser) return
    if (shortcut === 'a' && selected?.tts) return this.action(() =>
      this.host.configure({ ttsModel: selected.id,
        autoTts: operator.ttsModel === selected.id ? !operator.autoTts : true }))
    if (shortcut === 'g' && selected?.id === 'kokoro-server') {
      const modes = ['auto', 'gpu', 'cpu']
      return this.action(() => this.host.configure({
        kokoroBackend: modes[(modes.indexOf(operator.kokoroBackend) + 1) % 3],
      }))
    }
    if (shortcut === 'a') return this.action(() => this.host.configure({
      model: selected.id,
      autoModel: operator.model === selected.id ? !operator.autoModel : true,
    }))
    if (shortcut === 'b') return this.action(() => this.host.configure({
      web: !operator.web,
    }))
    if (shortcut === 'o') return this.openOrigins('edit', operator)
    if (key.name === 'return' && !operator.installing &&
        operator.modelState !== 'starting' && operator.ttsState !== 'starting')
      return this.action(() => this.host.modelAction(selected.id))
    return false
  }

  openOrigins(mode, operator) {
    this.originMode = mode
    this.originReturn = this.view
    this.originInput = mode === 'add' ? '' : operator.origins.join(' ')
    this.originError = ''
    this.tokenRevealed = false
    this.view = 'origins'
    return this.resize()
  }
  closeOrigins() {
    this.originInput = null
    this.originError = ''
    this.view = this.originReturn
    this.connectionOffset = 0
    return this.resize()
  }
  key(value, key = {}) {
    if (this.operatorKey(value, key) !== false) return
    if (this.closed || this.quitting || this.replies?.isReplying()) return
    const shortcut = String(value || '').toLowerCase()
    if (key.ctrl && (key.name === 'c' || key.name === 'd'))
      return this.quit()
    if (key.name === 'escape' || value === '\x1b' ||
        (shortcut === 'q' && this.view !== 'dashboard')) {
      this.tokenRevealed = false
      this.view = 'dashboard'
      return this.resize()
    }
    if (shortcut === 'q') return this.quit()
    if (shortcut === 'd' && this.onDetach && this.host.status().ready) {
      this.tokenRevealed = false
      this.refresh()
      this.quitting = true
      Promise.resolve(this.onDetach()).catch(() => {
        this.quitting = false
      })
      return
    }
    if (shortcut === 't' && this.view === 'connection' && this.interactive) {
      if (this.getConnection?.({ reveal: false })?.requireClientToken === false)
        return
      this.tokenRevealed = !this.tokenRevealed
      return this.refresh()
    }
    if (shortcut === 'c' && this.view === 'logs')
      return this.copyLogs()
    const previousView = this.view
    if (shortcut === 'c' && this.getConnection && this.interactive)
      this.view = this.view === 'connection' ? 'dashboard' : 'connection'
    else if (shortcut === 'l') {
      this.view = this.view === 'logs' ? 'dashboard' : 'logs'
      if (this.view === 'logs') {
        this.follow = true
        this.logCursor = Math.max(0, this.logs.length - 1)
        this.logAnchor = null
        this.logSelection.clear()
        this.copyNotice = ''
      }
    } else if (shortcut === 'i')
      this.view = this.view === 'info' ? 'dashboard' : 'info'
    else if (value === '?' || shortcut === 'h' || key.sequence === '?')
      this.view = this.view === 'help' ? 'dashboard' : 'help'
    else if (shortcut === 'r' && this.view === 'dashboard')
      return this.restart()
    else if (this.view === 'connection') {
      const room = Math.max(1, (this.output.rows || 24) - 5)
      if (!['up', 'down', 'pageup', 'pagedown'].includes(key.name) &&
          shortcut !== 'j' && shortcut !== 'k') return
      const shift = key.name === 'pageup' ? -room :
        key.name === 'pagedown' ? room :
        key.name === 'up' || shortcut === 'k' ? -1 : 1
      this.connectionOffset = Math.max(0, Math.min(this.connectionLimit,
        this.connectionOffset + shift))
    } else if (this.view === 'logs') {
      const rows = this.output.rows || 24
      const bodyStart = rows >= 5 ? 2 : 1
      const room = Math.max(1,
        rows - bodyStart - (rows >= 4 ? 2 : 1))
      if (!this.logs.length) return
      if (value === ' ' || key.name === 'end') {
        this.follow = true
        this.logCursor = this.logs.length - 1
        this.logAnchor = null
        this.logSelection.clear()
        this.copyNotice = ''
      } else if (key.name === 'home') {
        this.follow = false
        this.moveLogCursor(-this.logs.length, key.shift)
      } else if (shortcut === 't') {
        this.logWrap = !this.logWrap
        this.logOffset = 0
        this.copyNotice = ''
      } else if (['up', 'down', 'pageup', 'pagedown'].includes(key.name) ||
          shortcut === 'j' || shortcut === 'k') {
        this.follow = false
        const amount = key.name === 'pageup' ? -room :
          key.name === 'pagedown' ? room :
          key.name === 'up' || shortcut === 'k' ? -1 : 1
        this.moveLogCursor(amount, key.shift)
      } else return
    } else return
    if (this.view !== previousView) {
      this.tokenRevealed = false
      this.connectionOffset = 0
    }
    this.resize()
  }

  moveLogCursor(amount, extend = false) {
    if (!this.logs.length) return
    const current = Math.max(0, Math.min(this.logs.length - 1,
      Number.isInteger(this.logCursor) ? this.logCursor : this.logs.length - 1))
    const next = Math.max(0, Math.min(this.logs.length - 1, current + amount))
    if (extend) {
      if (this.logAnchor === null) this.logAnchor = current
      const start = Math.min(this.logAnchor, next)
      const end = Math.max(this.logAnchor, next)
      this.logSelection = new Set(Array.from(
        { length: end - start + 1 }, (_, index) => start + index))
    } else {
      this.logAnchor = null
      this.logSelection.clear()
    }
    this.logCursor = next
    this.copyNotice = ''
  }

  copyLogs() {
    if (!this.logs.length) return
    const current = Math.max(0, Math.min(this.logs.length - 1,
      Number.isInteger(this.logCursor) ? this.logCursor : this.logs.length - 1))
    const selected = this.logSelection.size
      ? [...this.logSelection].sort((a, b) => a - b) : [current]
    const text = selected.map(index => logRecordText(this.logs[index]))
      .filter(Boolean).join('\n')
    try {
      this.copyText(text)
      this.copyNotice = `Copied ${selected.length} ` +
        `${selected.length === 1 ? 'log' : 'logs'}`
    } catch (error) {
      this.copyNotice = error?.message || 'Copy failed'
    }
    this.refresh()
  }

  observeOwner(status) {
    const owner = JSON.stringify([status.instanceId, status.generation,
      status.pid, status.url])
    if (owner !== this.connectionOwner || !status.ready) {
      this.tokenRevealed = false
      this.connectionOffset = 0
    }
    this.connectionOwner = owner
  }

  connectionDetails() {
    try {
      return this.getConnection?.({ reveal: this.tokenRevealed }) || {}
    } catch {
      return { error: 'Connection details are unavailable' }
    }
  }

  restart() {
    if (this.restarting) return this.restarting
    if (this.closed || this.quitting ||
        !this.host.status().ready ||
        typeof this.host.restart !== 'function') return
    const progress = {
      state: 'restarting', startedAt: Date.now(), settledAt: null,
    }
    this.restartProgress = progress
    this.restarting = Promise.resolve().then(() => this.host.restart())
      .then(value => {
        progress.state = 'ready'
        progress.settledAt = Date.now()
        this.recordLog({
          at: new Date(progress.settledAt).toISOString(),
          level: 'info',
          type: 'restart-complete',
          text: 'Restart complete in ' + formatElapsed(
            progress.settledAt - progress.startedAt),
        })
        return value
      }, error => {
        progress.state = 'error'
        progress.settledAt = Date.now()
        const retained = this.host.logs?.at(-1)
        const entry = retained?.level === 'error' ? retained : {
          at: new Date(progress.settledAt).toISOString(),
          details: error?.stack,
          level: 'error',
          text: error?.message || String(error),
          type: 'restart-failed',
        }
        progress.reason = entry.text
        this.error = entry
        this.recordLog(entry)
      }).finally(() => {
        this.restarting = null
        this.refresh()
        this.repaint()
      })
    this.refresh()
    this.repaint()
    return this.restarting
  }

  quit() {
    if (this.quitting || this.closed) return
    this.tokenRevealed = false
    this.refresh()
    this.quitting = true
    Promise.resolve().then(() => this.onQuit()).catch(error => {
      this.quitting = false
      this.error = { type: 'shutdown-failed', level: 'error',
        text: error.message }
      this.refresh()
    })
  }

  async close() {
    if (this.closed) return
    this.closed = true
    this.probeAbort?.abort()
    this.probeAbort = null
    this.cellAbort?.abort()
    this.cellAbort = null
    this.replies?.stop()
    this.replies = null
    clearInterval(this.timer)
    clearTimeout(this.repaintTimer)
    clearTimeout(this.animationTimer)
    this.animationTimer = null
    this.proc.off?.('exit', this.restore)
    this.host.off('status', this.refresh)
    this.host.off('log', this.recordLog)
    this.host.off('error-log', this.recordLog)
    this.input.off('data', this.receive)
    this.input.off('keypress', this.key)
    for (const callback of this.keypressData)
      this.input.off('data', callback)
    this.output.off?.('resize', this.onResize)
    this.restore()
    this.input.pause?.()
    this.input.unref?.()
  }
}

module.exports = {
  displayUrl,
  formatDuration,
  ServiceTerminal,
  logRecordText,
  logRows,
  logoLayout,
  logText,
  renderFrame,
  renderStatus,
  selectableLogRows,
  terminalClipboard,
}
