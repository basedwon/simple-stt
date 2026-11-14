// lib/corrections/matcher.js

import { words } from './features.js'
import { key, orderedTerms, ruleDisabled } from './vocabulary.js'

// Bounded edit distance is an ordinal spelling heuristic, not a probability.
function levenshtein(left, right, limit = 2) {
  const a = Array.from(key(left))
  const b = Array.from(key(right))
  if (Math.abs(a.length - b.length) > limit) return limit + 1
  let row = b.map((_, index) => index + 1)
  row.unshift(0)
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i]
    for (let j = 1; j <= b.length; j += 1) {
      next[j] = Math.min(next[j - 1] + 1, row[j] + 1,
        row[j - 1] + Number(a[i - 1] !== b[j - 1]))
    }
    if (Math.min(...next) > limit) return limit + 1
    row = next
  }
  return row[b.length]
}

function contextMatches(candidate, context) {
  return key(candidate.before) === key(context.before) &&
    key(candidate.after) === key(context.after)
}

function pairKey(candidate) {
  return JSON.stringify([key(candidate?.source), key(candidate?.replacement)])
}

function buildSupportIndex(ledger) {
  const rules = new Map()
  const rejected = new Map()
  const edited = new Set()
  const reversals = new Set(ledger.entries.filter(evidence =>
    evidence.type === 'reversal').map(evidence => evidence.reversesId))
  for (const rule of ledger.rules) {
    const pair = pairKey(rule)
    if (!rules.has(pair)) rules.set(pair, [])
    rules.get(pair).push(rule)
  }
  for (const evidence of ledger.entries) {
    const pair = pairKey(evidence.candidate)
    if (['auto-reversal', 'declined'].includes(evidence.type)) {
      const revision = Number(evidence.candidate?.revision || 0)
      if (!Number.isNaN(revision)) {
        rejected.set(pair, Math.max(rejected.get(pair) ?? -Infinity, revision))
      }
    }
    if (evidence.type === 'positive' && !reversals.has(evidence.id)) {
      edited.add(pair)
    }
  }
  return { rules, rejected, edited }
}

function support(entry, source, context, index) {
  let positive = 0
  let negative = 0
  const pair = pairKey({ source, replacement: entry.canonical })
  // Index only this match call: later edits/rejections are visible immediately.
  // Legacy aggregates preserve evidence older than the retained ledger.
  for (const rule of index.rules.get(pair) || []) {
    if (!contextMatches(rule, context)) continue
    if (ruleDisabled(entry, rule)) {
      return { positive: 0, negative: 1, blocked: true }
    }
    positive += Number(rule.positive || 0)
    negative += Number(rule.negative || 0)
  }
  let confirmedContext = false
  for (const binding of entry.bindings) {
    if (key(binding.source) !== key(source) ||
        !contextMatches(binding, context)) continue
    if (binding.disabled) return { positive: 0, negative: 1, blocked: true }
    if (binding.manual) confirmedContext = true
  }
  const rejected = (index.rejected.get(pair) ?? -Infinity) >=
    Number(entry.confirmationRevision || 0)
  // A user's attributable edit remains direct evidence. Common-word
  // collisions keep their existing repeated-context requirements.
  const userEdited = index.edited.has(pair)
  if (rejected) negative += 1
  return { positive, negative, confirmedContext, rejected, userEdited }
}

function matchVocabulary(ledger, raw, options = {}) {
  const { priorWords = [], fullText = false } = options
  const text = String(raw || '')
  const applications = []
  const suggestions = []
  const result = { text, applications, suggestions }
  const coverage = fullText ? {
    enabled: Boolean(ledger.enabled), characters: text.length, tokensScanned: 0,
    exactTerms: 0, exactTermsSkipped: 0,
    fuzzy: { budget: 20000, comparisons: 0, skippedByBudget: false,
      terms: 0, termsSkipped: 0 },
  } : null
  if (coverage) result.coverage = coverage
  if (!ledger.enabled || !text || !fullText && text.length > 32000) {
    return result
  }
  const tokens = words(text)
  const available = orderedTerms(ledger.vocabulary)
    .filter(entry => entry.enabled)
  const terms = available.slice(0, 1000)
  if (coverage) {
    coverage.tokensScanned = tokens.length
    coverage.exactTerms = terms.length
    coverage.exactTermsSkipped = available.length - terms.length
  }
  const exactByFirst = new Map()
  const fuzzyTerms = []
  const shapes = new Map()
  for (const [index, entry] of terms.entries()) {
    const canonicalSize = words(entry.canonical).length
    const sizes = new Set([canonicalSize])
    for (const alias of [...entry.aliases, entry.canonical]) {
      const tokens = words(alias)
      sizes.add(tokens.length)
      const first = key(tokens[0]?.text)
      if (!exactByFirst.has(first)) exactByFirst.set(first, new Set())
      exactByFirst.get(first).add(entry)
    }
    shapes.set(entry, { canonicalSize, sizes })
    if (index < 200 && entry.strength >= 0) fuzzyTerms.push(entry)
  }
  if (coverage) {
    coverage.fuzzy.terms = fuzzyTerms.length
    coverage.fuzzy.termsSkipped = available.filter(entry =>
      entry.strength >= 0).length - fuzzyTerms.length
  }
  // Exact phrases never cross punctuation/newlines. Exhausting the fuzzy
  // work budget only removes fuzzy candidates; it never broadens automation.
  let fuzzyBudget = 20000
  let supportIndex
  let output = ''
  let cursor = 0
  const tokenLimit = fullText ? tokens.length : Math.min(tokens.length, 4000)
  for (let index = 0; index < tokenLimit; index += 1) {
    const choices = []
    if (coverage && fuzzyBudget <= 0 && fuzzyTerms.length) {
      coverage.fuzzy.skippedByBudget = true
    }
    const candidates = new Set([
      ...(exactByFirst.get(key(tokens[index].text)) || []),
      ...(fuzzyBudget > 0 ? fuzzyTerms : []),
    ])
    for (const entry of candidates) {
      const shape = shapes.get(entry)
      for (const size of shape.sizes) {
        if (size < 1 || size > 8 || index + size > tokens.length) continue
        const start = tokens[index].start
        const end = tokens[index + size - 1].end
        if (end - start > 120) continue
        const source = text.slice(start, end)
        if (entry.excludedAliases?.some(alias => key(alias) === key(source))) {
          continue
        }
        if (!/^[\p{L}\p{M}\p{N}'’ ]+$/u.test(source)) continue
        const casing = key(source) === key(entry.canonical)
        if (casing && (source === entry.canonical || entry.source !== 'manual'))
          continue
        const exact = casing || entry.aliases.some(alias => key(alias) === key(source))
        if (!exact && (entry.strength < 0 || !fuzzyTerms.includes(entry) ||
            size !== shape.canonicalSize || source.length < 4 ||
            entry.canonical.length > 120 ||
            !coverage && fuzzyBudget <= 0)) continue
        const limit = entry.strength > 0 && source.length >= 8 ? 2 : 1
        if (!exact && Math.abs(source.length - entry.canonical.length) >
            limit) continue
        if (!exact && fuzzyBudget <= 0) {
          if (coverage) coverage.fuzzy.skippedByBudget = true
          continue
        }
        if (!exact) fuzzyBudget -= 1
        const distance = exact ? 0 :
          levenshtein(source, entry.canonical, limit)
        if (!exact && distance > limit) continue
        const context = {
          before: tokens[index - 1]?.text || priorWords.at(-1)?.text || '',
          after: tokens[index + size]?.text || '',
        }
        supportIndex ||= buildSupportIndex(ledger)
        const evidence = support(entry, source, context, supportIndex)
        if (evidence.blocked || evidence.rejected) continue
        const confirmed = casing || entry.confirmedAliases.some(alias =>
          key(alias) === key(source)) || evidence.confirmedContext
        const protectedWord = ['next', 'nuts'].includes(key(source)) &&
          key(entry.canonical) === 'nuxt'
        const supported = evidence.positive >= (protectedWord ? 3 : 2) &&
          evidence.negative === 0 && (!protectedWord ||
            Boolean(context.before || context.after))
        const automatic = entry.strength !== -2 &&
          (exact && (confirmed || entry.strength >= 0 &&
            (supported || !protectedWord && evidence.userEdited &&
              evidence.negative === 0)) ||
          !exact && !protectedWord && entry.strength === 2 &&
          source.length >= 6 && distance === 1 && supported &&
          evidence.positive >= 3 && Boolean(context.before || context.after))
        choices.push({
          source, replacement: entry.canonical, ...context,
          vocabularyId: entry.id, revision: entry.revision,
          provenance: confirmed ? 'confirmed-alias' :
            exact ? 'evidence-alias' : 'fuzzy',
          distance, evidenceIds: entry.evidenceIds.slice(),
          tier: automatic ? 'automatic' : 'suggested',
          start, end, size, automatic,
        })
      }
    }
    choices.sort((a, b) => Number(b.automatic) - Number(a.automatic) ||
      b.size - a.size || a.distance - b.distance)
    const best = choices[0]
    if (!best) continue
    const ambiguous = choices.some(choice =>
      choice.replacement !== best.replacement && choice.size === best.size &&
      choice.distance === best.distance && choice.automatic === best.automatic)
    if (ambiguous) continue
    if (!best.automatic) {
      suggestions.push({
        ...best,
        ...(fullText ? { inputStart: best.start, inputEnd: best.end } : {}),
        start: output.length + best.start - cursor,
        end: output.length + best.end - cursor,
      })
      index += best.size - 1
      continue
    }
    output += text.slice(cursor, best.start) + best.replacement
    applications.push({
      ...best,
      ...(fullText ? { inputStart: best.start, inputEnd: best.end } : {}),
      start: output.length - best.replacement.length,
      end: output.length,
    })
    cursor = best.end
    index += best.size - 1
  }
  result.text = output + text.slice(cursor)
  if (coverage) coverage.fuzzy.comparisons = 20000 - fuzzyBudget
  return result
}

export { levenshtein, matchVocabulary }
