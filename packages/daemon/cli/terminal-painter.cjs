// packages/daemon/cli/terminal-painter.cjs

const { createHash } = require('node:crypto')
const { logoSixel, probeCellSize } = require('./logo.cjs')
const { renderFrame } = require('./terminal-frame.cjs')
const {
  ESC,
  LEAVE_ALT,
  ANSI,
  connectionRows,
  logoLayout,
} = require('./terminal-layout.cjs')

class TerminalPainter {
  measureCell() {
    if (this.closed || !this.interactive) return
    this.cellAbort?.abort()
    const abort = new AbortController()
    this.cellAbort = abort
    probeCellSize({
      input: this.input,
      write: value => this.output.write(value),
      signal: abort.signal,
    }).then(cell => {
      if (this.closed || abort.signal.aborted || !cell) return
      if (cell.width === this.cell.width && cell.height === this.cell.height)
        return
      this.cell = cell
      this.resize()
    })
  }

  resize() {
    this.previous = []
    this.frameSize = ''
    this.logoDirty = true
    this.refresh()
  }

  animate() {
    const active = !this.closed && this.interactive &&
      (this.restartProgress?.state === 'restarting' ||
        ['new', 'starting', 'restarting', 'closing']
          .includes(this.host.status().state))
    if (!active) {
      clearTimeout(this.animationTimer)
      this.animationTimer = null
      return
    }
    if (this.animationTimer) return
    this.animationTimer = setTimeout(() => {
      this.animationTimer = null
      this.refresh()
    }, 120)
    this.animationTimer.unref?.()
  }
  refresh() {
    this.observeOwner(this.host.status())
    this.animate()
    if (this.closed || !this.interactive || this.repaintTimer) return
    this.repaintTimer = setTimeout(() => {
      this.repaintTimer = null
      this.repaint()
    }, 0)
    this.repaintTimer.unref?.()
  }
  repaint() {
    if (this.closed || !this.interactive) return
    const cols = Math.max(1, Math.min(4096, this.output.columns || 80))
    const rows = Math.max(1, Math.min(1024, this.output.rows || 24))
    const status = this.host.status()
    this.observeOwner(status)
    const connection = this.view === 'connection'
      ? this.connectionDetails() : null
    const pad = cols >= 80 ? 3 : cols >= 28 ? 1 : 0
    const width = Math.max(1, cols - 2 * pad - 1)
    this.connectionLimit = connection ? Math.max(0,
      connectionRows(connection, width, this.tokenRevealed).length -
      Math.max(0, rows - 5)) : 0
    const image = logoLayout(status, {
      supported: this.imageSupported,
      cell: this.cell, cols, rows, view: this.view,
      logs: this.logs, restart: this.restartProgress,
    })
    const size = image.size
    const logo = size ? logoSixel(size) : null
    const lines = renderFrame(status, {
      creator: this.creator(),
      connection,
      tokenRevealed: this.tokenRevealed,
      connectionOffset: this.connectionOffset,
      canConnect: typeof this.getConnection === 'function',
      canDetach: Boolean(this.onDetach),
      logo: Boolean(logo),
      logoColumns: image.columns,
      logoRows: image.rows,
      canRestart: status.ready &&
        typeof this.host.restart === 'function',
      cols, rows, view: this.view, logs: this.logs, error: this.error,
      logOffset: this.logOffset, follow: this.follow,
      logWrap: this.logWrap,
      logCursor: this.logCursor,
      logSelection: [...this.logSelection],
      copyNotice: this.copyNotice,
      restart: this.restartProgress,
      operatorCursor: this.operatorCursor, originInput: this.originInput,
      originMode: this.originMode, originError: this.originError,
      originSaving: this.originSaving,
      webPending: this.webPending,
    })
    const frame = this.view === 'connection' ? lines.map(line =>
      createHash('sha256').update(line).digest('hex')) : lines
    const geometry = `${cols}:${rows}:${size}:${this.view}`
    const redraw = geometry !== this.frameSize
    let update = redraw ? `${ESC}[2J` : ''
    for (let i = 0; i < rows; i++) {
      if (!redraw && frame[i] === this.previous[i]) continue
      update += `${ESC}[${i + 1};1H${ESC}[2K${lines[i] || ''}`
    }
    if (logo && (update || this.logoDirty)) {
      const top = lines.findIndex(line =>
        line.replace(new RegExp(ANSI.source, 'g'), '').trim())
      if (top >= 0) update += `${ESC}7${ESC}[${top + 1};${pad + 1}H` +
        logo + `${ESC}8`
    }
    if (update) this.output.write(
      `${ESC}[?2026h${update}${ESC}[?2026l`)
    this.previous = frame
    this.frameSize = geometry
    this.logoDirty = false
  }

  restore() {
    this.tokenRevealed = false
    this.previous = []
    if (!this.interactive || !this.started) return
    try {
      this.input.setRawMode(this.wasRaw)
      if (this.alternate) {
        this.alternate = false
        this.output.write(`${ESC}[2J${ESC}[H${ESC}[?25h${LEAVE_ALT}`)
      }
    } catch {
      // Terminal may already have closed.
    }
  }
}

module.exports = TerminalPainter
