// lib/search/settings.js

const defaultSearchSettings = Object.freeze({
  mode: 'hybrid',
  fuzzy: true,
  semanticWeight: 0.7,
  minSemanticScore: 0.9,
})

function validSetting(name, value) {
  if (name === 'mode') {
    return value === 'lexical' || value === 'semantic' || value === 'hybrid'
  }
  if (name === 'fuzzy') return typeof value === 'boolean'
  return Number.isFinite(value) && value >= 0 && value <= 1
}

function normalizeSearchSettings(value, { strict = false } = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    if (strict) throw new TypeError('Search settings must be an object')
    return { ...defaultSearchSettings }
  }

  const settings = { ...defaultSearchSettings }
  for (const [name, setting] of Object.entries(value)) {
    if (!Object.hasOwn(defaultSearchSettings, name) ||
      !validSetting(name, setting)) {
      if (strict) throw new TypeError(`Invalid search setting: ${name}`)
      continue
    }
    settings[name] = setting
  }
  return settings
}

export { defaultSearchSettings, normalizeSearchSettings }
