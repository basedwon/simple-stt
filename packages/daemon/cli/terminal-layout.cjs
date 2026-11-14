// packages/daemon/cli/terminal-layout.cjs

const { version } = require('../package.json')

const ESC = '\x1b'
const ENTER_ALT = `${ESC}[?1049h`
const LEAVE_ALT = `${ESC}[?1049l`
const COLORS = Object.freeze({
  brand: '38;2;145;188;255',
  success: '38;2;155;217;203',
  warning: '38;2;242;202;131',
  error: '38;2;255;171;179',
  link: '38;2;185;167;255',
  value: '38;2;230;237;247',
  muted: '38;2;148;163;184',
  key: '1;38;2;145;188;255',
})
const ANSI = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\)|.)/
const CONTROL = new RegExp(ANSI.source + '|[\\x00-\\x1f\\x7f]', 'g')
const LOG_CONTROL = new RegExp(ANSI.source +
  '|[\\x00-\\x08\\x0b\\x0c\\x0e-\\x1f\\x7f]', 'g')
const MAX_LOGS = 100

function clean(value) {
  return String(value ?? '').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim()
}

function logText(value) {
  return String(value ?? '').replace(/\r\n?/g, '\n')
    .replace(LOG_CONTROL, ' ').replace(/\t/g, '  ')
}

function cellWidth(char) {
  if (/\p{Mark}/u.test(char) || /[\u200d\ufe0e\ufe0f]/u.test(char)) return 0
  const code = char.codePointAt(0)
  return code >= 0x1100 && (code <= 0x115f || code === 0x2329 ||
    code === 0x232a || (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe10 && code <= 0xfe6f) ||
    (code >= 0xff01 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) || code >= 0x1f300) ? 2 : 1
}

function widthOf(value) {
  return [...value].reduce((total, char) => total + cellWidth(char), 0)
}

function fit(value, width) {
  const raw = String(value ?? '')
  if (width <= 0) return ''
  if (/^ +$/.test(raw)) return ' '.repeat(Math.min(width, raw.length))
  const source = raw.replace(CONTROL, ' ')
  if (widthOf(source) <= width) return source
  let text = ''
  let cells = 0
  for (const char of source) {
    const cellsForChar = cellWidth(char)
    if (cells + cellsForChar > width - 1) break
    cells += cellsForChar
    text += char
  }
  return text + '…'
}

function paint(parts, width, color = true) {
  let result = ''
  let consumed = 0
  for (const [value, role] of parts) {
    const remaining = width - consumed
    if (remaining <= 0) break
    const shown = fit(value, remaining)
    consumed += widthOf(shown)
    result += role && color && shown
      ? `${ESC}[${COLORS[role]}m${shown}${ESC}[0m` : shown
  }
  return result
}

function wrapLogText(value, width) {
  const limit = Math.max(1, width)
  return logText(value).split('\n').flatMap(line => {
    if (!line) return ['']
    const lines = []
    let current = ''
    let cells = 0
    for (const char of line) {
      const size = cellWidth(char)
      if (current && cells + size > limit) {
        lines.push(current)
        current = ''
        cells = 0
      }
      current += char
      cells += size
    }
    lines.push(current)
    return lines
  })
}

function logRows(logs, width, wrap = true) {
  return logs.flatMap(entry => {
    const level = clean(entry.level || 'info')
    const role = level === 'error' ? 'error' :
      level === 'warn' ? 'warning' : 'value'
    const stamp = /T(\d\d:\d\d:\d\d)/.exec(entry.at || entry.time)?.[1] || '—'
    const prefix = width >= 48 ? `${stamp} ${level} ` : `${level} `
    const source = fit(entry.type || 'service', width >= 64 ? 18 : 8)
    const details = [entry.text || entry.message, entry.details]
      .filter(value => value != null).join('\n')
    const heading = [[prefix, 'muted'], [source + ' ', 'brand']]
    if (!wrap) return [[...heading, [clean(details), role]]]
    const room = Math.max(1, width - widthOf(prefix + source + ' '))
    const values = logText(details).split('\n')
    const first = wrapLogText(values.shift() || '', room)
    const lines = [[...heading, [first.shift() || '', role]]]
    for (const value of [...first, ...values]) {
      for (const line of wrapLogText(value, Math.max(1, width - 2)))
        lines.push([['  ', null], [line, role]])
    }
    return lines
  })
}

function logRecordText(entry) {
  const level = clean(entry.level || 'info')
  const stamp = /(\d\d:\d\d:\d\d)/.exec(
    entry.at || entry.time)?.[1] || '—'
  const source = clean(entry.type || 'service')
  const details = [entry.text || entry.message, entry.details]
    .filter(value => value != null).map(logText).join('\n')
  return `${stamp} ${level} ${source} ${details}`.trimEnd()
}

function selectableLogRows(logs, width, wrap, cursor, selected = []) {
  const chosen = new Set(selected)
  return logs.flatMap((entry, index) => {
    const marker = index === cursor ? '> ' : chosen.has(index) ? '+ ' : '  '
    const role = index === cursor ? 'key' :
      chosen.has(index) ? 'success' : null
    const rows = logRows([entry], Math.max(1, width - 2), wrap)
    return rows.map((parts, row) => ({
      index,
      parts: [[row ? '  ' : marker, role], ...parts],
    }))
  })
}

function terminalClipboard(value) {
  const text = logText(value).trim()
  const bytes = Buffer.from(text, 'utf8')
  if (!bytes.length) throw new Error('No log text is selected')
  if (bytes.length > 256 * 1024)
    throw new Error('Selected logs exceed terminal clipboard limit')
  return `${ESC}]52;c;${bytes.toString('base64')}\x07`
}

function connectionRows(connection, width, revealed = false) {
  const rows = []
  const add = (label, values, role) => {
    if (rows.length) rows.push([])
    rows.push([[label, 'muted']])
    for (const value of values) {
      for (const line of wrapLogText(value, width)) rows.push([[line, role]])
    }
  }
  if (connection?.error)
    return [[[connection.error, 'warning']]]
  const origins = connection?.allowedOrigins || []
  add('Allowed app origins (' + origins.length + ')',
    origins.length ? origins : ['None configured'], 'value')
  add('Local service URL', [connection?.url || 'Unavailable'], 'link')
  if (connection?.requireClientToken === false)
    add('Authorization', ['Allowed app origins; no token required'], 'value')
  else add('Client token', [revealed ? connection?.token || 'Unavailable' :
    '••••••••  (t show token)'], 'value')
  return rows
}

function formatDuration(milliseconds) {
  const seconds = Math.max(0, Math.floor((Number(milliseconds) || 0) / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

function formatElapsed(value) {
  const elapsed = Math.max(0, value)
  return elapsed < 60000 ? `${(elapsed / 1000).toFixed(2)}s` :
    formatDuration(elapsed)
}

function statusColor(state) {
  if (state === 'ready' || state === 'running') return 'success'
  if (state === 'error' || state === 'failed' || state === 'closed')
    return 'error'
  return 'warning'
}

function displayUrl(value) {
  try {
    const url = new URL(value)
    if (['127.0.0.1', '::1', '[::1]'].includes(url.hostname))
      url.hostname = 'localhost'
    return url.toString().replace(/\/$/, '')
  } catch {
    return clean(value) || 'Starting…'
  }
}

function renderStatus(status, entries = {}) {
  const lines = [
    `◈ Simple STT ${clean(status.kind || 'daemon')} ` +
      `${clean(status.state)} · v${version}`,
    `Local  ${displayUrl(status.url)}`,
    `PID ${status.pid || '—'} · ${formatDuration(status.uptime)} · ` +
      `${status.connections || 0} ` +
      `connection${status.connections === 1 ? '' : 's'} · ` +
      `${status.errorCount || 0} errors`,
    `Data   ${clean(status.dataRoot)}`,
  ]
  if (status.phase) lines.push(`Startup  ${clean(status.phase)}`)
  if (entries.error) lines.push(`Last error  ${clean(entries.error.type)}`)
  lines.push('l logs  i info  ? help  q quit  Ctrl-C shutdown')
  return lines.join('\n')
}

function progressFor(status, options) {
  const now = options.now ?? Date.now()
  const restart = options.restart
  const state = restart?.state === 'restarting' ? 'restarting' :
    clean(status.state || 'starting')
  const busy = ['new', 'starting', 'restarting', 'closing'].includes(state)
  if (restart) {
    const elapsed = formatElapsed(
      (restart.settledAt ?? now) - restart.startedAt)
    if (restart.state === 'restarting') return {
      state, busy, label: 'Restart',
      text: `${status.phase && status.phase !== 'Ready'
        ? status.phase : 'Restart requested'} · ${elapsed}`,
      color: 'warning',
    }
    const complete = restart.state === 'ready'
    return {
      state, busy, label: 'Restart',
      text: complete ? `Complete in ${elapsed}` :
        `Failed after ${elapsed} · ${restart.reason}`,
      color: complete ? 'success' : 'error',
    }
  }
  return {
    state, busy,
    ...(busy ? { label: 'Startup', text: status.phase || state,
      color: 'warning' } : {}),
  }
}

function dashboardParts(status, options, width) {
  const progress = progressFor(status, options)
  const logs = options.logs || []
  const last = logs.at(-1)
  const error = options.error ||
    logs.filter(entry => entry.level === 'error').at(-1)
  const parts = [
    [['Local    ', 'muted'], [displayUrl(status.url), 'link']],
    [['Web app  ', 'muted'], [options.webPending ||
      (status.web?.state === 'ready' ? displayUrl(status.url) : 'Disabled'),
    options.webPending ? 'warning' :
      status.web?.state === 'ready' ? 'link' : 'muted'],
    ...(status.operator ? [
      [' · Auto-start: ' + (status.operator.web ? 'On' : 'Off'), 'muted'],
    ] : [])],
    [['Activity ', 'muted'], [
      `${status.connections || 0} ` +
      `connection${status.connections === 1 ? '' : 's'} · ` +
      `${formatDuration(status.uptime)} uptime`, 'value',
    ]],
    [[`PID ${status.pid || '—'}`, 'muted']],
  ]
  if (progress.label) {
    parts.push([[progress.label.padEnd(9), 'muted'],
      [clean(progress.text), progress.color]])
  }
  if (progress.busy) {
    const stages = status.stages || []
    const complete = status.completedStages || []
    const barWidth = Math.min(32, width)
    const filled = stages.length ? Math.floor(barWidth *
      stages.filter(stage => complete.includes(stage)).length /
      stages.length) : 0
    parts.push([['━'.repeat(filled), 'success'],
      ['─'.repeat(barWidth - filled), 'muted']])
  }
  if (last) parts.push([
    [`${clean(last.type || 'service')} `, 'brand'],
    [clean(last.text || last.message), last.level === 'error' ?
      'error' : 'value'],
  ])
  if (error && error !== last) parts.push([
    ['Last error  ', 'error'], [clean(error.text || error.message), 'error'],
  ])
  return parts
}

function logoLayout(status, options = {}) {
  const { cols = 80, rows = 24, view = 'dashboard' } = options
  if (!options.supported || cols < 18 || rows < 2 || view === 'logs')
    return { size: 0, columns: 0, rows: 1 }
  const cell = options.cell || { width: 9, height: 18 }
  const width = Math.max(1, Math.min(256, cell.width))
  const height = Math.max(1, Math.min(96, cell.height))
  const pad = cols >= 80 ? 3 : cols >= 28 ? 1 : 0
  const contentWidth = Math.max(1, cols - 2 * pad - 1)
  const expanded = Math.round(height * 4 / 3)
  const body = dashboardParts(status, options, contentWidth)
  const grow = view === 'dashboard' && rows >= 6 &&
    rows - 2 >= body.length + 1 + Math.ceil(expanded / height)
  const size = Math.min(128, grow ? expanded : height)
  const columns = Math.ceil(size / width) + 1
  if (columns > cols - 8) return { size: 0, columns: 0, rows: 1 }
  return { size, columns, rows: Math.ceil(size / height) }
}

function shortcutParts(labels) {
  return labels.flatMap((label, index) => {
    const split = label.indexOf(' ')
    return [
      ...(index ? [['  ', null]] : []),
      [split < 0 ? label : label.slice(0, split), 'key'],
      [split < 0 ? '' : label.slice(split), 'muted'],
    ]
  })
}

function placeDashboard(lines, content, options) {
  const { rows, left, width, headerRows = 1 } = options
  const framed = rows >= 6
  const room = rows - (framed ? 2 : 1)
  const reserved = Math.min(headerRows - 1, Math.max(0, room - 1))
  const shown = content.slice(0, Math.max(0, room - reserved))
  if (!framed) {
    shown.forEach((parts, index) => {
      lines[index + (index ? reserved : 0)] = left + paint(parts, width)
    })
    return
  }
  const spare = Math.max(0, room - reserved - shown.length)
  const priority = [...new Set([...(reserved ? [] : [1]), shown.length, 0,
    ...Array.from({ length: Math.max(0, shown.length - 2) },
      (_, index) => index + 2),
  ])]
  const gaps = new Set(priority.slice(0, spare))
  let row = 0
  shown.forEach((parts, index) => {
    if (index === 1) row += reserved
    if (gaps.has(index)) row++
    lines[row++] = left + paint(parts, width)
  })
  lines[rows - 2] = left + paint([['─'.repeat(width), 'muted']], width)
}

module.exports = {
  ESC,
  ENTER_ALT,
  LEAVE_ALT,
  COLORS,
  ANSI,
  CONTROL,
  LOG_CONTROL,
  MAX_LOGS,
  clean,
  logText,
  cellWidth,
  widthOf,
  fit,
  paint,
  wrapLogText,
  logRows,
  logRecordText,
  selectableLogRows,
  terminalClipboard,
  connectionRows,
  formatDuration,
  formatElapsed,
  statusColor,
  displayUrl,
  renderStatus,
  progressFor,
  dashboardParts,
  logoLayout,
  shortcutParts,
  placeDashboard,
}
