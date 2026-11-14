// lib/runtime/preferences.js

import { DEFAULT_PREFERENCES, supportedLanguages, languagesForProvider,
  normalizePreferences, legacyCommandUpgrade } from '../core/preferences.js'

const PREFERENCE_KEY = 'simple-stt-preferences-v1'

function loadPreferences(storage, key = PREFERENCE_KEY) {
  try {
    return normalizePreferences(JSON.parse(storage?.getItem(key) || '{}'))
  } catch {
    return { ...DEFAULT_PREFERENCES }
  }
}

function savePreferences(storage, value, key = PREFERENCE_KEY) {
  const preferences = normalizePreferences(value)
  try {
    storage?.setItem(key, JSON.stringify(preferences))
  } catch {}
  return preferences
}

function clipboardTargets() {
  return [{ id: 'clipboard', name: 'Clipboard', channel: 'clipboard' }]
}

function validChunkLimit(value) {
  const number = Number(value)
  return Number.isInteger(number) && number >= 1 && number <= 9999
}

export {
  PREFERENCE_KEY,
  DEFAULT_PREFERENCES,
  supportedLanguages,
  languagesForProvider,
  normalizePreferences,
  legacyCommandUpgrade,
  loadPreferences,
  savePreferences,
  clipboardTargets,
  validChunkLimit,
}
