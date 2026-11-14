// lib/corrections/vocabulary.js

const key = value => String(value || '').normalize('NFC').toLowerCase()
const copy = value => JSON.parse(JSON.stringify(value))
const MAX_TERMS = 1000
const MAX_ALIASES = 20
const MAX_LENGTH = 120

function aliases(value) {
  const items = Array.isArray(value) ? value : String(value || '').split(',')
  return [...new Map(items.map(item => {
    const text = String(item || '').normalize('NFC').trim()
    return [key(text), text]
  }).filter(([name]) => name)).values()]
}

function validateEntries(entries) {
  if (!Array.isArray(entries)) throw new TypeError('Invalid vocabulary entries')
  const ids = new Set()
  for (const entry of entries) {
    if (!entry || typeof entry.id !== 'string' || !entry.id ||
        ids.has(entry.id) || typeof entry.canonical !== 'string' ||
        !entry.canonical.trim() || !Array.isArray(entry.aliases) ||
        !entry.aliases.every(alias => typeof alias === 'string') ||
        !Array.isArray(entry.confirmedAliases) ||
        !entry.confirmedAliases.every(alias => typeof alias === 'string') ||
        entry.excludedAliases !== undefined &&
          (!Array.isArray(entry.excludedAliases) ||
            !entry.excludedAliases.every(alias => typeof alias === 'string')) ||
        !Array.isArray(entry.bindings) || entry.bindings.some(binding =>
          !binding || typeof binding !== 'object') ||
        !Array.isArray(entry.evidenceIds) ||
        !entry.evidenceIds.every(id => typeof id === 'string') ||
        typeof entry.enabled !== 'boolean' ||
        typeof entry.removed !== 'boolean' ||
        !['manual', 'learned'].includes(entry.source) ||
        !Number.isInteger(entry.strength) || Math.abs(entry.strength) > 2 ||
        !Number.isFinite(entry.revision)) {
      throw new TypeError('Invalid vocabulary entry')
    }
    ids.add(entry.id)
  }
  return entries
}

function createVocabulary(value) {
  if (value && value.version !== 1) {
    throw new TypeError('Unsupported vocabulary version')
  }
  const history = value?.history || []
  if (!Array.isArray(history)) throw new TypeError('Invalid vocabulary history')
  for (const item of history) validateEntries(item?.entries)
  return {
    version: 1,
    migrated: Boolean(value?.migrated),
    biasEnabled: value?.biasEnabled !== false,
    entries: copy(validateEntries(value?.entries || [])),
    history: history.slice(-30).map(item => ({
      entries: copy(item.entries), biasEnabled: item.biasEnabled !== false,
    })),
    revision: Number(value?.revision || 0),
  }
}

function remember(vocabulary) {
  vocabulary.history.push(copy({
    entries: vocabulary.entries,
    biasEnabled: vocabulary.biasEnabled,
  }))
  vocabulary.history = vocabulary.history.slice(-30)
  vocabulary.revision += 1
}

function findTerm(vocabulary, canonical) {
  return vocabulary.entries.find(entry => key(entry.canonical) ===
    key(canonical))
}

function insertTerm(vocabulary, canonical, source = 'learned') {
  let id
  do {
    id = `term-${++vocabulary.revision}`
  } while (vocabulary.entries.some(entry => entry.id === id))
  const entry = {
    id,
    canonical, aliases: [], confirmedAliases: [], excludedAliases: [], source,
    strength: 0, enabled: true, removed: false, revision: 1,
    confirmationRevision: 0,
    bindings: [], evidenceIds: [],
  }
  vocabulary.entries.push(entry)
  return entry
}

// Preserve the legacy ledger/rules verbatim. Bindings retain their contexts
// and disabled state; merging a canonical spelling never broadens a rule.
function migrateVocabulary(ledger, keywords = []) {
  const vocabulary = ledger.vocabulary
  if (vocabulary.migrated) return vocabulary
  for (const raw of keywords) {
    const canonical = String(raw || '').normalize('NFC').trim()
    if (!canonical) continue
    const entry = findTerm(vocabulary, canonical) ||
      insertTerm(vocabulary, canonical, 'manual')
    entry.source = 'manual'
  }
  for (const rule of ledger.rules) importRule(vocabulary, rule)
  for (const evidence of ledger.entries) {
    if (evidence.type !== 'positive' || !evidence.candidate?.replacement) {
      continue
    }
    const entry = findTerm(vocabulary, evidence.candidate.replacement) ||
      insertTerm(vocabulary, evidence.candidate.replacement)
    entry.aliases = aliases([...entry.aliases, evidence.candidate.source])
    if (typeof evidence.id === 'string' &&
        !entry.evidenceIds.includes(evidence.id)) {
      entry.evidenceIds.push(evidence.id)
    }
  }
  for (const example of ledger.learner.examples) {
    if (!example?.replacement || !example?.source) continue
    const entry = findTerm(vocabulary, example.replacement) ||
      insertTerm(vocabulary, example.replacement)
    entry.aliases = aliases([...entry.aliases, example.source])
    entry.legacyLearnerKeys = [...new Set([
      ...(entry.legacyLearnerKeys || []), String(example.key || ''),
    ])]
  }
  vocabulary.migrated = true
  return vocabulary
}

function importRule(vocabulary, rule) {
  if (!rule.replacement || !rule.source) return
  const existing = findTerm(vocabulary, rule.replacement)
  const entry = existing || insertTerm(vocabulary, rule.replacement,
    rule.manual ? 'manual' : 'learned')
  if (!existing) entry.enabled = !rule.disabled
  else if (!vocabulary.migrated && !rule.disabled) entry.enabled = true
  if (rule.manual) entry.source = 'manual'
  entry.aliases = aliases([...entry.aliases, rule.source])
  entry.bindings.push({ ...copy(rule), alias: rule.source })
}

function ruleDisabled(entry, rule) {
  const binding = entry.bindings.find(item =>
    ['source', 'replacement', 'before', 'after'].every(field =>
      key(item[field]) === key(rule[field])))
  return binding ? binding.disabled : rule.disabled
}

function learnTerm(ledger, evidence) {
  if (!evidence) return
  const candidate = evidence.candidate
  const vocabulary = ledger.vocabulary
  const existing = findTerm(vocabulary, candidate.replacement)
  if (!existing && vocabulary.entries.length >= MAX_TERMS) return
  const entry = existing || insertTerm(vocabulary, candidate.replacement)
  // A removed or disabled term is never silently re-enabled by learning.
  if (entry.aliases.length < MAX_ALIASES &&
      !entry.excludedAliases?.some(alias =>
        key(alias) === key(candidate.source)) &&
      !entry.aliases.some(alias => key(alias) === key(candidate.source))) {
    entry.aliases.push(candidate.source)
  }
  entry.evidenceIds = [...entry.evidenceIds, evidence.id].slice(-500)
  entry.revision += 1
}

function saveTerm(vocabulary, value, id = '') {
  const old = id && vocabulary.entries.find(entry => entry.id === id)
  if (id && !old) throw new Error('Vocabulary entry not found')
  const canonical = String(value.canonical ?? old?.canonical ?? '')
    .normalize('NFC').trim()
  const mistakes = aliases(value.aliases ?? old?.aliases ?? [])
  const strength = Number(value.strength ?? old?.strength ?? 0)
  if (!canonical || canonical.length > MAX_LENGTH ||
      !/[\p{L}\p{N}]/u.test(canonical) || /[\r\n]/.test(canonical)) {
    throw new Error('Enter a word or phrase of 1–120 characters')
  }
  if (mistakes.length > MAX_ALIASES || mistakes.some(alias =>
    alias.length > MAX_LENGTH || /[\r\n]/.test(alias))) {
    throw new Error('Use up to 20 aliases of 120 characters each')
  }
  if (!Number.isInteger(strength) || strength < -2 || strength > 2) {
    throw new Error('Strength must be between -2 and 2')
  }
  if (value.enabled !== undefined && typeof value.enabled !== 'boolean') {
    throw new Error('Enabled must be a boolean')
  }
  if (vocabulary.entries.some(entry => entry !== old &&
      !entry.removed && key(entry.canonical) === key(canonical))) {
    throw new Error('This canonical term already exists')
  }
  if (!old && vocabulary.entries.length >= MAX_TERMS) {
    throw new Error('Vocabulary limit reached')
  }
  remember(vocabulary)
  const entry = old || insertTerm(vocabulary, canonical, 'manual')
  const changedAliases = Object.hasOwn(value, 'aliases') &&
    JSON.stringify(mistakes) !== JSON.stringify(old?.aliases || [])
  const changedCanonical = old && canonical !== old.canonical
  if (changedAliases) entry.excludedAliases = aliases([
    ...(entry.excludedAliases || []),
    ...entry.aliases.filter(alias => !mistakes.some(item =>
      key(item) === key(alias))),
  ]).filter(alias => !mistakes.some(item => key(item) === key(alias)))
  Object.assign(entry, {
    canonical, aliases: mistakes, strength,
    enabled: value.enabled ?? entry.enabled,
    removed: false,
    revision: entry.revision + 1,
  })
  if (value.enabled === true) {
    entry.bindings = entry.bindings.map(binding => ({
      ...binding, disabled: false,
    }))
  }
  // Only explicitly authored aliases are global confirmations. Merely
  // moving the slider or toggling a learned row must not confirm its aliases.
  if (changedCanonical) entry.source = 'manual'
  if (!old || changedAliases || value.confirmAliases === true) {
    entry.confirmedAliases = mistakes.slice()
    entry.confirmationRevision = entry.revision
    entry.source = 'manual'
  }
  return entry
}

function removeTerm(vocabulary, id) {
  const entry = vocabulary.entries.find(item => item.id === id && !item.removed)
  if (!entry) return false
  remember(vocabulary)
  entry.removed = true
  entry.revision += 1
  return true
}

function undoVocabulary(vocabulary) {
  const before = vocabulary.history.pop()
  if (!before) return false
  const current = vocabulary.entries
  for (const entry of before.entries) {
    const live = current.find(item => item.id === entry.id)
    if (!live) continue
    entry.revision = Math.max(entry.revision, live.revision) + 1
    const addedEvidence = live.evidenceIds.filter(id =>
      !entry.evidenceIds.includes(id))
    entry.evidenceIds = [...entry.evidenceIds, ...addedEvidence].slice(-500)
    if (addedEvidence.length) entry.aliases = aliases([
      ...entry.aliases, ...live.aliases.filter(alias =>
        !live.confirmedAliases.includes(alias)),
    ])
  }
  before.entries.push(...current.filter(entry => entry.evidenceIds.length &&
    !before.entries.some(item => item.id === entry.id)).map(entry => ({
    ...entry, source: 'learned', confirmedAliases: [],
  })))
  Object.assign(vocabulary, before)
  vocabulary.revision += 1
  return true
}

function orderedTerms(vocabulary) {
  return vocabulary.entries.filter(entry => !entry.removed).slice()
    .sort((left, right) => Number(right.source === 'manual') -
      Number(left.source === 'manual'))
}

export {
  key, aliases, createVocabulary, migrateVocabulary, learnTerm, saveTerm,
  removeTerm, undoVocabulary, orderedTerms, importRule, ruleDisabled, remember,
}
