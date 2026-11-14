// lib/corrections/text.js

import { createLedger } from './ledger.js'
import { matchVocabulary } from './matcher.js'
import { addManualRule } from './rules.js'
import { words } from './features.js'
import {
  aliases, createVocabulary, importRule, key, migrateVocabulary, saveTerm,
} from './vocabulary.js'

function object(value, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`${name} must be an object`)
  }
  return value
}

function phrase(value) {
  if (typeof value !== 'string' || !value.trim() ||
      !/^[\p{L}\p{M}\p{N}'’ ]+$/u.test(value) ||
      words(value).length > 8) {
    throw new TypeError('Aliases must be words or phrases of up to 8 words')
  }
}

function manualEntry(value) {
  object(value, 'Vocabulary entry')
  if (typeof value.canonical !== 'string') {
    throw new TypeError('Canonical text must be a string')
  }
  if (value.aliases !== undefined && !Array.isArray(value.aliases) &&
      typeof value.aliases !== 'string') {
    throw new TypeError('Aliases must be an array or comma-separated string')
  }
  if (Array.isArray(value.aliases)) {
    for (const alias of value.aliases) phrase(alias)
  }
  const mistakes = aliases(value.aliases)
  mistakes.forEach(phrase)
  // Reuse the editor's validator without retaining an undo snapshot for
  // every earlier batch entry. No caller-owned vocabulary is edited.
  return saveTerm(createVocabulary(), {
    canonical: value.canonical, aliases: mistakes,
    strength: value.strength, enabled: value.enabled,
  })
}

function addEntry(vocabulary, entry) {
  if (vocabulary.entries.length >= 1000) {
    throw new Error('Vocabulary limit reached')
  }
  if (vocabulary.entries.some(item =>
    key(item.canonical) === key(entry.canonical))) {
    throw new Error('This canonical term already exists')
  }
  entry.id = `text-term-${vocabulary.entries.length + 1}`
  vocabulary.entries.push(entry)
  vocabulary.revision += 1
  return entry
}

function addExplicitRule(ledger, value) {
  object(value, 'Correction rule')
  phrase(value.source)
  if (typeof value.replacement !== 'string') {
    throw new TypeError('Rule replacement must be a string')
  }
  for (const field of Object.keys(value)) {
    if (!['source', 'replacement', 'before', 'after'].includes(field)) {
      throw new TypeError(`Unsupported correction rule field: ${field}`)
    }
  }
  for (const field of ['before', 'after']) {
    if (value[field] === undefined) continue
    if (typeof value[field] !== 'string' ||
        value[field] && (words(value[field]).length !== 1 ||
          words(value[field])[0].text !== value[field])) {
      throw new TypeError('Rule context must be one word or an empty string')
    }
  }
  if (key(value.source.trim()) === key(value.replacement.trim())) {
    throw new Error('A rule must change more than capitalization')
  }
  const rule = addManualRule([], value)
  let entry = ledger.vocabulary.entries.find(item =>
    key(item.canonical) === key(rule.replacement))
  if (entry && (!entry.enabled || entry.strength === -2)) {
    throw new Error('A rule cannot override a disabled or suggestion-only term')
  }
  if (!entry) {
    entry = addEntry(ledger.vocabulary, manualEntry({
      canonical: rule.replacement, strength: -1,
    }))
  }
  const combined = aliases([...entry.aliases, rule.source])
  if (combined.length > 20) {
    throw new Error('Use up to 20 aliases of 120 characters each')
  }
  const contextual = Object.hasOwn(value, 'before') ||
    Object.hasOwn(value, 'after')
  if (contextual) {
    const stored = addManualRule(ledger.rules, rule)
    importRule(ledger.vocabulary, stored)
  } else {
    entry.aliases = combined
    entry.confirmedAliases = aliases([...entry.confirmedAliases, rule.source])
  }
}

function correctionLedger(options) {
  object(options, 'Correction options')
  const { corrections, vocabulary, rules } = options
  if (corrections !== undefined) {
    object(corrections, 'Corrections snapshot')
    if (vocabulary !== undefined || rules !== undefined) {
      throw new TypeError('Use corrections or vocabulary/rules, not both')
    }
    const ledger = createLedger(structuredClone(corrections))
    const authority = ledger.vocabulary.entries.map(entry => ({
      entry, enabled: entry.enabled, removed: entry.removed,
      strength: entry.strength,
    }))
    migrateVocabulary(ledger)
    for (const { entry, ...settings } of authority) {
      Object.assign(entry, settings)
    }
    return ledger
  }
  const ledger = createLedger()
  if (vocabulary !== undefined && !Array.isArray(vocabulary)) {
    object(vocabulary, 'Vocabulary')
    if (rules !== undefined) {
      throw new TypeError(
        'A versioned vocabulary cannot be combined with rules')
    }
    ledger.vocabulary = createVocabulary(structuredClone(vocabulary))
    return ledger
  }
  ledger.vocabulary.migrated = true
  for (const entry of vocabulary || []) {
    addEntry(ledger.vocabulary, manualEntry(entry))
  }
  if (rules !== undefined && !Array.isArray(rules)) {
    throw new TypeError('Rules must be an array')
  }
  for (const rule of rules || []) addExplicitRule(ledger, rule)
  return ledger
}

function assertText(text) {
  if (typeof text !== 'string') throw new TypeError('Text must be a string')
}

function createTextCorrector(options = {}) {
  const ledger = correctionLedger(options)
  function correct(original) {
    assertText(original)
    const result = matchVocabulary(ledger, original, { fullText: true })
    return { original, ...result, changed: result.text !== original }
  }
  return {
    correct,
    correctMany (texts) {
      if (!Array.isArray(texts)) {
        throw new TypeError('Texts must be an array of strings')
      }
      for (const text of texts) assertText(text)
      return texts.map(correct)
    },
  }
}

function correctText(text, options = {}) {
  return createTextCorrector(options).correct(text)
}

export { createTextCorrector, correctText }
