// lib/speech/keywords.js

import { orderedTerms, ruleDisabled } from '../corrections/vocabulary.js'

const MAX_KEYWORDS = 100
const MAX_KEYWORD_LENGTH = 80

function keywordList(value) {
  const rows = Array.isArray(value) ? value : String(value || '')
    .split(/\r?\n/)
  const seen = new Set()
  const items = []
  for (const raw of rows) {
    const entry = String(raw || '').replace(/[\x00-\x1f\x7f]/g, ' ')
      .replace(/\s+/g, ' ').trim().slice(0, MAX_KEYWORD_LENGTH)
    const key = entry.toLocaleLowerCase()
    if (!entry || seen.has(key)) continue
    seen.add(key)
    items.push(entry)
    if (items.length === MAX_KEYWORDS) break
  }
  return items
}

function keywordText(value) {
  return keywordList(value).join('\n')
}

function personalKeywords(value, corrections = {}) {
  if (corrections.vocabulary?.migrated) {
    const reversed = new Set((corrections.entries || [])
      .filter(evidence => evidence.type === 'reversal')
      .map(evidence => evidence.reversesId))
    const terms = orderedTerms(corrections.vocabulary).filter(entry =>
      entry.enabled && entry.canonical.length <= MAX_KEYWORD_LENGTH &&
      (entry.source === 'manual' || entry.evidenceIds.some(id =>
        !reversed.has(id)) || (corrections.rules || []).some(rule =>
        !ruleDisabled(entry, rule) && rule.replacement.toLowerCase() ===
          entry.canonical.toLowerCase() && rule.positive >= 2 &&
          rule.positive > rule.negative * 2)))
    return keywordList(terms.map(entry => entry.canonical))
  }
  const reviewed = corrections?.enabled === false ? [] :
    (corrections?.rules || []).filter(rule =>
      !rule.disabled && (rule.manual ||
        rule.positive >= 2 && rule.positive > rule.negative * 2))
      .map(rule => rule.replacement)
  return keywordList([...keywordList(value), ...reviewed])
}

export {
  keywordList, keywordText, personalKeywords, MAX_KEYWORDS,
}
