// lib/core/preferences.js

import { DEFAULT_SHORTCUTS, normalizeShortcuts, canonicalShortcut } from
  '../editor/shortcuts.js'
import { keywordText } from '../speech/keywords.js'

const DEFAULT_PREFERENCES = Object.freeze({
  provider: 'whistle',
  captureRequested: false,
  language: 'en-US',
  scenario: 'normal',
  runnerEndpoint: '',
  runnerModel: '',
  runnerApi: 'openai',
  remoteEndpoint: '',
  remoteModel: '',
  sherpaEndpoint: 'ws://127.0.0.1:6006',
  whistleKeywords: '',
  voiceActivity: 'rms',
  ttsProvider: 'auto',
  ttsPlaybackMode: 'continuous',
  ttsCodeBlocks: 'omit',
  kokoroVoice: 'af_heart',
  ttsApiEndpoint: '',
  ttsApiModel: '',
  ttsApiVoice: '',
  ttsApiFormat: 'wav',
  ttsLanguage: 'en-US',
  ttsVoice: '',
  ttsRate: 1,
  shortcutRevision: 5,
  shortcuts: DEFAULT_SHORTCUTS,
})

const supportedLanguages = [
  { title: 'Auto', value: 'auto' },
  { title: 'English (US)', value: 'en-US' },
  { title: 'English (UK)', value: 'en-GB' },
  { title: 'Spanish', value: 'es-ES' },
  { title: 'German', value: 'de-DE' },
  { title: 'French', value: 'fr-FR' },
  { title: 'Italian', value: 'it-IT' },
  { title: 'Dutch', value: 'nl-NL' },
  { title: 'Polish', value: 'pl-PL' },
]

// Real local model support comes from the Local Whistle language selector.
// Other providers expose a language setting only when we know a usable list.
const providerLanguages = Object.freeze({
  deepgram: supportedLanguages.map(item => item.value),
  soniox: supportedLanguages.map(item => item.value),
  sherpa: ['en-US'],
  whistle: ['auto', 'en-US', 'es-ES', 'de-DE', 'fr-FR',
    'it-IT', 'nl-NL', 'pl-PL'],
  'web-speech': ['en-US', 'en-GB', 'es-ES', 'de-DE', 'fr-FR',
    'it-IT', 'nl-NL', 'pl-PL'],
})

function languagesForProvider(id) {
  const allowed = providerLanguages[id] || []
  return supportedLanguages.filter(item => allowed.includes(item.value))
}

const scenarioNames = new Set([
  'normal', 'permission', 'network', 'unavailable', 'duplicates', 'silence',
])

function legacyCommandUpgrade(commands = {}) {
  // Retain the exported compatibility hook without rewriting user phrases.
  return null
}

function normalizePreferences(value = {}) {
  const language = supportedLanguages.some(item => item.value === value.language)
    ? value.language : DEFAULT_PREFERENCES.language
  return {
    provider: typeof value.provider === 'string' && value.provider
      ? value.provider.slice(0, 80) : DEFAULT_PREFERENCES.provider,
    captureRequested: value.captureRequested === true,
    language,
    scenario: scenarioNames.has(value.scenario)
      ? value.scenario : DEFAULT_PREFERENCES.scenario,
    runnerEndpoint: preferenceText(value.runnerEndpoint, 2048),
    runnerModel: preferenceText(value.runnerModel, 256),
    runnerApi: ['whisper-inference', 'whisper-openai']
      .includes(value.runnerApi) ? value.runnerApi : 'openai',
    remoteEndpoint: preferenceText(value.remoteEndpoint, 2048),
    remoteModel: preferenceText(value.remoteModel, 256),
    sherpaEndpoint: preferenceText(value.sherpaEndpoint, 2048) ||
      DEFAULT_PREFERENCES.sherpaEndpoint,
    whistleKeywords: keywordText(value.whistleKeywords),
    voiceActivity: value.voiceActivity === 'silero' ? 'silero' : 'rms',
    ttsProvider: ['auto', 'browser', 'local', 'device', 'kokoro', 'piper', 'piper-wasm',
      'kokoro-server'].includes(value.ttsProvider)
      ? value.ttsProvider : value.ttsProvider ? 'browser'
        : DEFAULT_PREFERENCES.ttsProvider,
    ttsPlaybackMode: ['progressive', 'paragraph', 'complete'].includes(value.ttsPlaybackMode)
      ? value.ttsPlaybackMode : 'continuous',
    ttsCodeBlocks: value.ttsCodeBlocks === 'read' ? 'read' : 'omit',
    kokoroVoice: ['af_heart', 'af_bella', 'am_adam', 'bf_emma']
      .includes(value.kokoroVoice) ? value.kokoroVoice : 'af_heart',
    ttsApiEndpoint: preferenceText(value.ttsApiEndpoint, 2048),
    ttsApiModel: preferenceText(value.ttsApiModel, 256),
    ttsApiVoice: value.ttsApiVoice === 'alloy' &&
      !value.ttsApiEndpoint && !value.ttsApiModel ? ''
      : preferenceText(value.ttsApiVoice, 128),
    ttsApiFormat: ['wav', 'mp3'].includes(value.ttsApiFormat)
      ? value.ttsApiFormat
      : value.ttsApiEndpoint || value.ttsApiModel ? 'mp3' : 'wav',
    ttsLanguage: typeof value.ttsLanguage === 'string' &&
      /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}$/.test(value.ttsLanguage)
      ? value.ttsLanguage : DEFAULT_PREFERENCES.ttsLanguage,
    ttsVoice: preferenceText(value.ttsVoice, 256),
    ttsRate: Number.isFinite(Number(value.ttsRate))
      ? Math.max(0.5, Math.min(2, Number(value.ttsRate)))
      : 1,
    shortcutRevision: 5,
    shortcuts: migratedShortcuts(value),
  }
}

function migratedShortcuts(value) {
  const shortcuts = { ...value.shortcuts }
  if (!(value.shortcutRevision >= 1) &&
      shortcuts.toggleCorrections === 'Alt+Shift+C')
    shortcuts.toggleCorrections = 'Ctrl+Alt+C'
  if (!(value.shortcutRevision >= 3)) {
    const legacy = {
      togglePages: 'Alt+Shift+N',
      newDraft: value.shortcutRevision >= 2 ? '' : 'Alt+Shift+N',
      previousDraft: 'Alt+Shift+ArrowUp',
      nextDraft: 'Alt+Shift+ArrowDown',
    }
    const migrate = Object.keys(legacy).filter(id =>
      shortcuts[id] === undefined || shortcuts[id] === legacy[id])
    for (const id of migrate) delete shortcuts[id]
    for (const [alternate, primary] of [
      ['previousDraftAlternate', 'previousDraft'],
      ['nextDraftAlternate', 'nextDraft'],
    ]) {
      if (shortcuts[alternate] === undefined) {
        if (shortcuts[primary] === '' || shortcuts[primary] === null)
          shortcuts[alternate] = ''
        else migrate.push(alternate)
      }
    }
    for (const id of migrate) {
      const key = DEFAULT_SHORTCUTS[id]
      const occupied = Object.entries(shortcuts).some(([other, binding]) =>
        other !== id && canonicalShortcut(binding) === key)
      shortcuts[id] = occupied ? '' : key
    }
  }
  if (!(value.shortcutRevision >= 4)) {
    const previous = shortcuts.clear
    if (previous === undefined || previous === 'Ctrl+Shift+Delete') {
      const available = !Object.entries(shortcuts).some(([other, binding]) =>
        !['clear', 'clearAlternate'].includes(other) &&
        canonicalShortcut(binding) === DEFAULT_SHORTCUTS.clear)
      if (available) shortcuts.clear = DEFAULT_SHORTCUTS.clear
    }
    if (shortcuts.clearAlternate === undefined) {
      const enabled = previous === undefined || previous === 'Ctrl+Shift+Delete'
      const occupied = Object.entries(shortcuts).some(([other, binding]) =>
        other !== 'clearAlternate' &&
        canonicalShortcut(binding) === DEFAULT_SHORTCUTS.clearAlternate)
      shortcuts.clearAlternate = enabled && !occupied
        ? DEFAULT_SHORTCUTS.clearAlternate : ''
    }
  }
  if (!(value.shortcutRevision >= 5)) {
    // Sending is explicit by default; retire the two previous defaults
    // without disturbing deliberate custom bindings.
    if (canonicalShortcut(shortcuts.sendDraft) === 'Ctrl+Enter')
      shortcuts.sendDraft = ''
    if (canonicalShortcut(shortcuts.sendParagraph) === 'Ctrl+Shift+Enter')
      shortcuts.sendParagraph = ''
  }
  return normalizeShortcuts(shortcuts)
}

function preferenceText(value, max) {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

export { DEFAULT_PREFERENCES, supportedLanguages, languagesForProvider,
  normalizePreferences, legacyCommandUpgrade }
