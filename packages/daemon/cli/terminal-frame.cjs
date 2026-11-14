// packages/daemon/cli/terminal-frame.cjs

const { version } = require('../package.json')
const {
  clean,
  wrapLogText,
  widthOf,
  fit,
  paint,
  selectableLogRows,
  connectionRows,
  formatDuration,
  statusColor,
  displayUrl,
  progressFor,
  dashboardParts,
  shortcutParts,
  placeDashboard,
} = require('./terminal-layout.cjs')

function renderFrame(status, options = {}) {
  const cols = Math.max(1, Math.min(4096, options.cols || 80))
  const rows = Math.max(1, Math.min(1024, options.rows || 24))
  const view = options.view || 'dashboard'
  const canDetach = options.canDetach !== false
  const pad = view === 'logs' ? 0 : cols >= 80 ? 3 : cols >= 28 ? 1 : 0
  const width = Math.max(1, cols - 2 * pad - 1)
  const left = ' '.repeat(pad)
  const lines = Array(rows).fill('')
  const logs = options.logs || []
  const put = (row, parts) => {
    if (row >= 0 && row < rows) lines[row] = left + paint(parts, width)
  }
  const progress = progressFor(status, options)
  const { state, busy } = progress
  const marker = busy ? ['⠋', '⠙', '⠹', '⠸'][
    Math.floor((options.now ?? Date.now()) / 120) % 4] : '●'
  const count = Number.isSafeInteger(status.errorCount) ? status.errorCount :
    logs.filter(entry => entry.level === 'error').length
  const errors = count ? `${count} ${count === 1 ? 'error' : 'errors'} · ` : ''
  const badge = `${marker} ${state}`
  const imageColumns = options.logo ? options.logoColumns || 4 : 0
  const titles = [
    `Simple STT  ${version}  ${clean(status.kind || 'daemon')}`,
    `Simple STT  ${version}`, 'Simple STT',
  ].map(value => ' '.repeat(imageColumns) + value)
  const room = Math.max(0, width - widthOf(errors + badge) - 1)
  let title = titles.find(value => widthOf(value) <= room) ||
    fit(titles.at(-1), room)
  let endpoint = ''
  if (rows === 2 && status.url) {
    const url = displayUrl(status.url).replace(/^https?:\/\//, '')
    const candidate = titles.find(value =>
      widthOf(value + '  ' + url) <= room)
    if (candidate) {
      title = candidate
      endpoint = '  ' + url
    }
  }
  const gap = Math.max(0, width -
    widthOf(title + endpoint + errors + badge))
  const header = [
    [title, 'brand'], [endpoint, 'link'], [' '.repeat(gap), null],
    [errors, 'error'], [badge, statusColor(state)],
  ]
  put(0, header)
  if (rows === 1) return lines

  const footer = view === 'dashboard' ? [
    ...(status.operator ? ['m models', 'w web', 'a web auto'] : []),
    ...(options.canRestart ? ['r restart'] : []),
    ...(options.canConnect ? ['c connections'] : []),
    'l logs', 'i info', '?/h help',
    ...(canDetach ? ['d detach'] : []),
    'q ' + (options.creator ? 'stop' : 'detach'),
  ] : view === 'models' ? [
    '↑↓ select', 'Enter action', 'a auto', 'b web auto', 'o edit origins',
    'Esc back',
  ] : view === 'logs' ? [
    '↑↓/j/k move', 'Shift+↑↓ select', 'c copy', 't wrap',
    'End/Space follow', 'l/Esc/q back',
  ] : view === 'origins' ? ['Enter save', 'Esc cancel'] :
    view === 'connection' ? [
    ...(status.operator ? ['a add origin', 'o edit origins'] : []),
    ...(options.connection?.requireClientToken === false ? [] : [
      `t ${options.tokenRevealed ? 'hide' : 'show'} token`,
    ]),
    '↑↓ scroll', 'c/Esc/q back',
    ...(canDetach ? ['d detach'] : []),
  ] : ['Esc/q back', ...(canDetach ? ['d detach'] : [])]
  const tokenControls = options.connection?.requireClientToken === false
    ? [] : ['t token']
  const compact = view === 'dashboard' ? [
    ...(status.operator ? ['m models', 'w web', 'a auto'] : []),
    ...(options.canConnect ? ['c connections'] : []),
    '? help',
    ...(options.canRestart ? ['r restart'] : []),
    'l logs', 'q ' + (options.creator ? 'stop' : 'detach'),
  ] : view === 'logs' ? ['↑↓ move', 'c copy', 'l back'] :
    view === 'connection' ? [
      ...(status.operator ? ['a add', 'o edit'] : []),
      ...tokenControls, 'c back', '↑↓ scroll',
    ] : footer
  const minimum = view === 'dashboard' ? [
    ...(options.canConnect ? ['c connect'] : []),
    'q ' + (options.creator ? 'stop' : 'detach'), '? help',
  ] : view === 'logs' ? ['↑↓ move', 'c copy', 'l back'] :
    view === 'origins' ? ['Enter save', 'Esc cancel'] :
    view === 'connection' ? [
      ...(status.operator ? ['a add', 'o edit'] : tokenControls), 'c back',
    ] : ['q back']
  const essential = view === 'dashboard' ? [
    ...(status.operator ? ['m models', 'w web', 'a auto'] : []),
    ...minimum,
  ] : minimum
  const controls = [footer, compact, essential, minimum].find(labels =>
    widthOf(labels.join('  ')) <= width) || minimum
  put(rows - 1, shortcutParts(controls))
  if (rows === 2) return lines

  if (view === 'models' && status.operator) {
    const operator = status.operator
    put(1, [['Local models', 'brand']])
    operator.models.forEach((model, index) => {
      const selected = index === (options.operatorCursor || 0)
      const state = operator.installing === model.id ? 'Installing' :
        operator.activeModel === model.id ?
          (operator.modelState === 'ready' ? 'Running' : operator.modelState) :
        operator.activeTts === model.id ?
          (operator.ttsState === 'ready' ? 'Running' : operator.ttsState) :
        model.installed ? (model.browser ? 'Browser ready' : 'Installed') :
          'Not installed'
      const auto = model.tts ? operator.autoTts && operator.ttsModel === model.id :
        operator.autoModel && operator.model === model.id
      put(index + 3, [[selected ? '› ' : '  ', 'brand'],
        [model.title + ' · ' + model.size, selected ? 'brand' : 'value'],
        ['  ' + state + (model.id === operator.activeTts && operator.ttsBackend
          ? ' · ' + operator.ttsBackend.toUpperCase() : '') +
          (auto ? ' · Auto-start' : ''), 'muted']])
    })
    const at = operator.models.length + 4
    put(at, [['Web on startup: ', 'muted'],
      [operator.web ? 'On' : 'Off', 'value']])
    put(at + 1, [['Web now: ', 'muted'], [status.web.state, 'value']])
    put(at + 2, [['Sherpa endpoint: ', 'muted'], ['ws://127.0.0.1:6006', 'link']])
    put(at + 3, [['TTS endpoint: ', 'muted'], ['http://127.0.0.1:6007/v1', 'link']])
    const selected = operator.models[options.operatorCursor || 0]
    const active = [operator.activeModel, operator.activeTts].includes(selected?.id)
    const action = !selected?.installed ? 'Install' : selected.browser
      ? 'Browser assets ready' : active ? 'Stop' : 'Start'
    put(at + 4, [['Enter: ' + action + ' · ' +
      (selected?.browser ? 'Browser runs this model' : 'a: toggle auto-start'),
      'muted']])
    put(at + 5, [[selected?.id === 'kokoro-server'
      ? 'g: backend ' + operator.kokoroBackend.toUpperCase() + ' (next start)'
      : 'Only running server models appear enabled in the app.', 'muted']])
    return lines
  }
  if (view === 'origins') {
    const add = options.originMode === 'add'
    put(1, [[add ? 'Add app origin' : 'Edit additional origins', 'brand']])
    put(2, [[add ? 'Paste an exact app origin. Existing origins are kept.'
      : 'Edit space-separated origins. Enter saves the list.', 'muted']])
    const available = Math.max(1, rows - 6)
    const input = wrapLogText(options.originInput || 'Paste here…', width)
    input.slice(-available).forEach((line, index) => {
      put(4 + index, [[line, options.originInput ? 'value' : 'muted']])
    })
    if (options.originSaving || options.originError)
      put(rows - 2, [[options.originSaving ? 'Saving…' : options.originError,
        options.originSaving ? 'warning' : 'error']])
    return lines
  }
  if (view === 'connection') {
    put(1, [['Connections', 'brand']])
    if (status.operator) put(2, [['a add origin · o edit saved origins', 'key']])
    const body = connectionRows(options.connection, width,
      options.tokenRevealed)
    const available = Math.max(0, rows - 5)
    const offset = Math.max(0, Math.min(options.connectionOffset || 0,
      Math.max(0, body.length - available)))
    body.slice(offset, offset + available).forEach((parts, index) => {
      put(index + 4, parts)
    })
    return lines
  }
  if (view === 'help') {
    const daemon = (status.kind || 'daemon') === 'daemon'
    const help = [
      daemon ? 'Simple STT local service' : 'Simple STT web host',
      ...(options.canRestart ? [daemon
        ? 'r   restart this daemon after its previous process exits'
        : 'r   restart the development host'] : []),
      ...(options.canConnect ? status.operator ? [
        'c   Connections: a add origin, o edit saved origins',
        '    Paste origin, Enter save, Esc back',
      ] : ['c   open Connections'] : []),
      ...(status.operator ? [
        'm   manage models and startup preferences',
        'w   start/stop web app',
        'a   toggle web auto-start',
      ] : []),
      'l   toggle recent host logs',
      'i   toggle host and storage information',
      '?/h toggle keyboard help',
      ...(canDetach ? ['d   detach and keep the service running'] : []),
      options.creator ? 'q   stop from dashboard; back from other views' :
        'q   detach from dashboard; back from other views',
      'Esc return to dashboard',
      options.creator ? 'Ctrl-C stops this foreground service' :
        'Ctrl-C detaches from the existing service',
    ]
    help.slice(0, rows - 3).forEach((line, index) => {
      put(index + 2, [[line, 'value']])
    })
    return lines
  }
  if (view === 'info') {
    const info = [
      ['Mode      ', clean(status.kind || 'daemon')],
      ['Status    ', state],
      [progress.label ? progress.label.padEnd(10) : 'Startup   ',
        clean(progress.text || status.phase || state)],
      ['Local     ', displayUrl(status.url)],
      ['Web app   ', status.web?.state === 'ready' ?
        displayUrl(status.url) : 'Disabled'],
      ['Port      ', String(status.port ?? '—')],
      ['Process   ', String(status.pid || '—')],
      ['Uptime    ', formatDuration(status.uptime)],
      ['Clients   ', String(status.connections || 0)],
      ['Errors    ', String(count)],
      ['Data      ', clean(status.dataRoot)],
    ]
    info.slice(0, rows - 3).forEach(([label, value], index) => {
      put(index + 2, [[label, 'muted'],
        [value, label.trim() === 'Local' ? 'link' : 'value']])
    })
    return lines
  }
  if (view === 'logs') {
    const selection = options.logSelection || []
    put(0, [['Logs', 'brand'],
      [` · ${options.logWrap === false ? 'Truncate' : 'Wrap'}`, 'muted'],
      [` · Follow ${options.follow === false ? 'off' : 'on'}`,
        options.follow === false ? 'muted' : 'success'],
      [` · ${logs.length} records`, 'muted'],
      ...(selection.length > 1
        ? [[` · ${selection.length} selected`, 'success']] : []),
      ...(options.copyNotice
        ? [[` · ${clean(options.copyNotice)}`, 'success']] : [])])
    const bodyStart = rows >= 5 ? 2 : 1
    const available = Math.max(0, rows - bodyStart -
      (rows >= 4 ? 2 : 1))
    const displayed = selectableLogRows(logs, width,
      options.logWrap !== false, options.logCursor, selection)
    const maxOffset = Math.max(0, displayed.length - available)
    let offset = options.follow === false
      ? Math.max(0, Math.min(maxOffset, options.logOffset || 0)) : maxOffset
    if (options.follow === false && Number.isInteger(options.logCursor) &&
        available > 0) {
      const first = displayed.findIndex(row => row.index === options.logCursor)
      const last = displayed.findLastIndex?.(
        row => row.index === options.logCursor) ??
        displayed.map(row => row.index).lastIndexOf(options.logCursor)
      if (first >= 0 && first < offset) offset = first
      else if (last >= offset + available)
        offset = Math.max(0, last - available + 1)
    }
    displayed.slice(offset, offset + available).forEach((row, index) => {
      put(index + bodyStart, row.parts)
    })
    if (!displayed.length && available)
      put(bodyStart, [['No host activity yet', 'muted']])
    if (rows >= 4) put(rows - 2, [['─'.repeat(width), 'muted']])
    return lines
  }
  const footerLine = lines[rows - 1]
  lines.fill('')
  placeDashboard(lines, [header, ...dashboardParts(status, options, width)], {
    rows, left, width, headerRows: options.logoRows || 1,
  })
  lines[rows - 1] = footerLine
  return lines
}

module.exports = { renderFrame }
