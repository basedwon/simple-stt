// lib/corrections/rules.js

function sameContext(rule, candidate) {
  return rule.source.toLowerCase() === String(candidate.source).toLowerCase() &&
    rule.before.toLowerCase() === String(candidate.before || '').toLowerCase() &&
    rule.after.toLowerCase() === String(candidate.after || '').toLowerCase()
}

export function createRules(value = []) {
  return Array.isArray(value) ? value.map(rule => ({
    source: String(rule.source || ''),
    replacement: String(rule.replacement || ''),
    before: String(rule.before || ''),
    after: String(rule.after || ''),
    positive: Number(rule.positive || 0),
    negative: Number(rule.negative || 0),
    disabled: Boolean(rule.disabled),
    manual: Boolean(rule.manual),
    revision: Number(rule.revision || 0),
  })) : []
}

export function isRuleDisabled(rules, candidate, replacement) {
  return rules.some(rule => rule.disabled && sameContext(rule, candidate) &&
    rule.replacement.toLowerCase() === String(replacement).toLowerCase())
}

export function ruleFor(rules, candidate) {
  const choices = rules.filter(rule => !rule.disabled &&
    sameContext(rule, candidate) && (rule.manual ||
    (rule.positive >= 2 && rule.positive > rule.negative * 2)))
    .sort((left, right) => Number(right.manual) - Number(left.manual) ||
      right.positive - left.positive)
  if (!choices.length || choices[0].positive === choices[1]?.positive) {
    return null
  }
  return choices[0]
}

export function applyRule(rules, candidate) {
  const rule = ruleFor(rules, candidate)
  return rule ? {
    replacement: rule.replacement,
    provenance: 'rule',
    revision: rule.revision,
  } : null
}

export function updateRule(rules, candidate, weight = 1) {
  const existing = rules.find(rule => sameContext(rule, candidate) &&
    rule.replacement.toLowerCase() ===
      String(candidate.replacement).toLowerCase())
  const rule = existing || {
    source: candidate.source,
    replacement: candidate.replacement,
    before: candidate.before || '',
    after: candidate.after || '',
    positive: 0,
    negative: 0,
    disabled: false,
    revision: 0,
  }
  if (!existing) rules.push(rule)
  if (weight > 0) rule.positive += weight
  else rule.negative += Math.abs(weight)
  rule.revision += 1
  return rule
}


function normalizeManualRule(value = {}) {
  const source = String(value.source || '').trim()
  const replacement = String(value.replacement || '').trim()
  const before = String(value.before || '').trim()
  const after = String(value.after || '').trim()
  if (!source || !replacement)
    throw new Error('Enter the recognized word and its replacement')
  if (source === replacement)
    throw new Error('The replacement must differ from the recognized text')
  if ([source, replacement, before, after].some(part => part.length > 120))
    throw new Error('Rule fields must be 120 characters or less')
  return { source, replacement, before, after }
}

function sameManualRule(left, right) {
  return ['source', 'replacement', 'before', 'after'].every(field =>
    String(left[field] || '').toLowerCase() ===
    String(right[field] || '').toLowerCase())
}

export function addManualRule(rules, value) {
  const next = normalizeManualRule(value)
  if (rules.some(rule => sameManualRule(rule, next)))
    throw new Error('This correction rule already exists')
  const rule = {
    ...next, positive: 0, negative: 0, manual: true,
    disabled: false, revision: 1,
  }
  rules.push(rule)
  return rule
}

export function editManualRule(rules, original, value) {
  const old = rules.find(rule => sameManualRule(rule, original))
  if (!old) throw new Error('The original correction rule was not found')
  const next = normalizeManualRule(value)
  if (rules.some(rule => rule !== old && sameManualRule(rule, next)))
    throw new Error('This correction rule already exists')
  const changed = ['source', 'replacement', 'before', 'after'].some(
    field => old[field] !== next[field])
  if (changed) {
    Object.assign(old, next, {
      positive: 0, negative: 0, manual: true,
      revision: old.revision + 1,
    })
  }
  return old
}
