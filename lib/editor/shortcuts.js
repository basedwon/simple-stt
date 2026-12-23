// lib/editor/shortcuts.js

// Factory Speech editor shortcuts and Simple STT's existing capture toggle.
// Matching and custom bindings are shared SDK behavior.
const platform = typeof globalThis.Window === 'function'
  ? globalThis.navigator?.userAgentData?.platform ||
    globalThis.navigator?.platform || '' : ''
const SHORTCUT_ACTIONS = Object.freeze([
  { id: 'selectAll', label: 'Select all', scope: 'editor',
    defaultKey: 'Ctrl+A' },
  { id: 'copy', label: 'Copy page (without a selection)', scope: 'editor',
    defaultKey: 'Ctrl+C' },
  { id: 'cut', label: 'Cut page (without a selection)', scope: 'editor',
    defaultKey: 'Ctrl+X' },
  { id: 'undo', label: 'Undo', scope: 'editor',
    defaultKey: 'Ctrl+Z' },
  { id: 'redo', label: 'Redo', scope: 'editor',
    defaultKey: 'Ctrl+Shift+Z' },
  { id: 'clear', label: 'Clear page', scope: 'editor',
    defaultKey: 'Ctrl+Shift+Backspace', once: true },
  { id: 'clearAlternate', label: 'Clear page (alternate; browser may intercept)',
    action: 'clear', scope: 'editor',
    defaultKey: 'Ctrl+Shift+Delete', once: true },
  { id: 'insertAside', label: 'Insert clipboard as aside', scope: 'editor',
    defaultKey: 'Ctrl+Alt+I', once: true },
  { id: 'sendDraft', label: 'Send entire page', scope: 'editor',
    defaultKey: 'Ctrl+Enter', once: true },
  { id: 'sendParagraph', label: 'Send latest paragraph', scope: 'editor',
    defaultKey: 'Ctrl+Shift+Enter', once: true },
  { id: 'togglePages', label: 'Pages',
    scope: 'global', defaultKey: 'Ctrl+Alt+P', once: true },
  { id: 'newDraft', label: 'New page',
    scope: 'global', defaultKey: 'Ctrl+Alt+N', once: true },
  { id: 'previousDraft', label: 'Previous page',
    scope: 'global', defaultKey: 'Ctrl+Alt+ArrowUp', once: true },
  { id: 'previousDraftAlternate', label: 'Previous page (alternate)',
    action: 'previousDraft', scope: 'global',
    defaultKey: 'Ctrl+Alt+ArrowLeft', once: true },
  { id: 'nextDraft', label: 'Next page',
    scope: 'global', defaultKey: 'Ctrl+Alt+ArrowDown', once: true },
  { id: 'nextDraftAlternate', label: 'Next page (alternate)',
    action: 'nextDraft', scope: 'global',
    defaultKey: 'Ctrl+Alt+ArrowRight', once: true },
  { id: 'toggleCapture', label: 'Start or stop dictation',
    scope: 'global', defaultKey: 'Alt+Shift+R', once: true },
  { id: 'toggleShortcuts', label: 'Keyboard shortcuts',
    scope: 'global', defaultKey: 'Alt+/', once: true },
  { id: 'toggleHistory', label: 'History search',
    scope: 'global', defaultKey: 'Ctrl+K', once: true },
  { id: 'toggleCorrections', label: 'Corrections',
    scope: 'global', defaultKey: 'Ctrl+Alt+C', once: true },
  { id: 'toggleSettings', label: 'Settings', scope: 'global', once: true,
    defaultKey: /Mac|iPhone|iPad/i.test(platform) ? 'Meta+,' : 'Ctrl+,' },
].map(Object.freeze))

const DEFAULT_SHORTCUTS = Object.freeze(Object.fromEntries(
  SHORTCUT_ACTIONS.map(item => [item.id, item.defaultKey]),
))
const known = new Set(SHORTCUT_ACTIONS.map(item => item.id))
const commandAliases = new Set(['selectAll', 'copy', 'cut'])
const modifiers = ['Ctrl', 'Alt', 'Shift', 'Meta']
const special = new Map([
  ['enter', 'Enter'], ['delete', 'Delete'], ['backspace', 'Backspace'],
  ['space', 'Space'], [' ', 'Space'],
  ['arrowup', 'ArrowUp'], ['arrowdown', 'ArrowDown'],
  ['arrowleft', 'ArrowLeft'], ['arrowright', 'ArrowRight'],
  ['escape', 'Escape'], ['/', '/'], [',', ','],
])

function keyName(input) {
  if (input === ' ') return 'Space'
  const key = String(input || '').trim()
  if (!key) return null
  const lowered = key.toLowerCase()
  if (special.has(lowered)) return special.get(lowered)
  if (/^[a-z0-9]$/i.test(key)) return key.toUpperCase()
  if (/^f(?:[1-9]|1[0-2])$/i.test(key)) return key.toUpperCase()
  return null
}

function canonicalShortcut(value) {
  if (typeof value !== 'string' || value.length > 70) return null
  const parts = value.split('+').map(item => item.trim())
  const keys = parts.filter(item => !modifiers.some(mod =>
    mod.toLowerCase() === item.toLowerCase() ||
    item.toLowerCase() === 'control' && mod === 'Ctrl' ||
    item.toLowerCase() === 'command' && mod === 'Meta',
  ))
  if (keys.length !== 1) return null
  const key = keyName(keys[0])
  if (!key) return null
  const mods = parts.slice(0, -1).map(item =>
    item.toLowerCase() === 'control' ? 'Ctrl' :
      item.toLowerCase() === 'command' ? 'Meta' :
        modifiers.find(mod => mod.toLowerCase() === item.toLowerCase()))
  if (keys[0] !== parts.at(-1) || mods.some(mod => !mod) ||
      new Set(mods).size !== mods.length ||
      !mods.some(mod => ['Ctrl', 'Alt', 'Meta'].includes(mod))) return null
  return [...modifiers.filter(mod => mods.includes(mod)), key].join('+')
}

function shortcutFromEvent(event) {
  if (!event || event.isComposing || event.keyCode === 229 ||
      event.getModifierState?.('AltGraph')) return null
  const mods = modifiers.filter(mod => event[
    { Ctrl: 'ctrlKey', Alt: 'altKey', Shift: 'shiftKey',
      Meta: 'metaKey' }[mod]])
  if (!mods.some(mod => ['Ctrl', 'Alt', 'Meta'].includes(mod))) return null
  const key = keyName(event.key)
  if (!key) return null
  return [...mods, key].join('+')
}

function normalizeShortcuts(value = {}) {
  const result = { ...DEFAULT_SHORTCUTS }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return result
  for (const [id, raw] of Object.entries(value)) {
    if (!known.has(id)) continue
    if (raw === '' || raw === null) result[id] = ''
    else {
      const key = canonicalShortcut(raw)
      if (key) result[id] = key
    }
  }
  const used = new Set()
  for (const action of SHORTCUT_ACTIONS) {
    const binding = result[action.id]
    if (binding && used.has(binding)) {
      const fallback = DEFAULT_SHORTCUTS[action.id]
      result[action.id] = used.has(fallback) ? '' : fallback
    }
    if (result[action.id]) used.add(result[action.id])
  }
  return result
}

function changeShortcut(current, action, key) {
  if (!known.has(action)) throw new Error('Unknown shortcut action')
  const binding = key === '' ? '' : canonicalShortcut(key)
  if (binding === null) throw new Error(
    'Use Ctrl, Alt or Meta together with a letter or supported key')
  const previous = normalizeShortcuts(current)
  const taken = SHORTCUT_ACTIONS.find(item =>
    item.id !== action && binding && previous[item.id] === binding)
  if (taken) throw new Error('Already used by ' + taken.label)
  return normalizeShortcuts({ ...previous, [action]: binding })
}

function resolveShortcut(event, bindings, {
  editorFocused = false, overlayOpen = false, selection = false,
  shortcutsOpen = false, historyOpen = false, settingsOpen = false,
  correctionsOpen = false, pagesOpen = false,
} = {}) {
  if (event?.defaultPrevented) return null
  const pressed = shortcutFromEvent(event)
  if (!pressed) return null
  if (selection && /^(Ctrl|Meta)\+[CX]$/.test(pressed)) return null
  const keys = normalizeShortcuts(bindings)
  const direct = SHORTCUT_ACTIONS.find(item => keys[item.id] === pressed)
  const action = direct || SHORTCUT_ACTIONS.find(item =>
    commandAliases.has(item.id) && keys[item.id] === item.defaultKey &&
    item.defaultKey.replace(/^Ctrl\+/, 'Meta+') === pressed)
  if (!action || action.once && event.repeat ||
      action.scope !== 'global' && !editorFocused) return null
  const id = action.action || action.id
  if (overlayOpen &&
      !(shortcutsOpen && id === 'toggleShortcuts' ||
        historyOpen && id === 'toggleHistory' ||
        settingsOpen && id === 'toggleSettings' ||
        correctionsOpen && id === 'toggleCorrections' ||
        pagesOpen && ['togglePages', 'newDraft', 'previousDraft', 'nextDraft']
          .includes(id))) return null
  if (selection && ['copy', 'cut'].includes(id)) return null
  return id
}

// The SDK owns event matching and listener cleanup; the consumer supplies
// application actions and chooses whether a focused control is eligible.
function bindShortcutKeys(target, {
  bindings = DEFAULT_SHORTCUTS, context = {}, accept, onAction, before,
} = {}) {
  if (!target?.addEventListener || !target?.removeEventListener ||
      typeof onAction !== 'function')
    throw new TypeError('Shortcut target and action callback are required')
  const read = value => typeof value === 'function' ? value() : value
  const listener = event => {
    if (before?.(event) === true) return
    const action = resolveShortcut(event, read(bindings),
      readContext(context, event))
    if (!action || accept?.(action, event) === false) return
    event.preventDefault()
    onAction(action, event)
  }
  target.addEventListener('keydown', listener)
  return () => target.removeEventListener('keydown', listener)
}

function readContext(context, event) {
  return typeof context === 'function' ? context(event) : context
}

export {
  SHORTCUT_ACTIONS, DEFAULT_SHORTCUTS, canonicalShortcut,
  shortcutFromEvent, normalizeShortcuts, changeShortcut, resolveShortcut,
  bindShortcutKeys,
}
