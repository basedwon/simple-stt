// lib/corrections/ledger.js

import { createLearner, predict, train } from './learner.js'
import { createVocabulary, learnTerm } from './vocabulary.js'
import { applyRule, createRules, isRuleDisabled, updateRule } from './rules.js'

export function createLedger(value = {}) {
  return {
    enabled: value.enabled !== false,
    entries: Array.isArray(value.entries) ? value.entries.slice(-500) : [],
    retainedEntries: 500,
    rules: createRules(value.rules),
    learner: createLearner(value.learner),
    vocabulary: createVocabulary(value.vocabulary),
  }
}

export function recordMutation(ledger, candidate, now = Date.now) {
  if (!ledger.enabled) return null
  const entry = {
    id: `mutation-${now()}-${Math.random().toString(16).slice(2)}`,
    at: new Date(now()).toISOString(),
    type: candidate ? 'candidate' : 'noncandidate',
    candidate: candidate ? { ...candidate } : null,
  }
  ledger.entries.push(entry)
  ledger.entries = ledger.entries.slice(-500)
  return entry
}

export function recordProposal(ledger, candidate, now = Date.now) {
  if (!ledger.enabled || !candidate) return null
  const key = value => String(value).normalize('NFC').toLowerCase()
  const source = key(candidate.source)
  const replacement = key(candidate.replacement)
  // A deletion inside a word is often only the first half of an edit.
  if (!replacement || source === replacement ||
      !candidate.replacementAfterDeletion &&
      source.length > replacement.length && source.includes(replacement))
    return null
  if (ledger.entries.some(entry => entry.type === 'proposal' &&
      !entry.resolution && key(entry.candidate.source) === source &&
      key(entry.candidate.replacement) === replacement)) return null
  const entry = recordMutation(ledger, candidate, now)
  entry.type = 'proposal'
  return entry
}

export function supersedeProposal(ledger, id) {
  const entry = ledger.entries.find(item =>
    item.id === id && item.type === 'proposal' && !item.resolution)
  if (!entry) return false
  entry.resolution = 'superseded'
  return true
}

export function resolveProposal(ledger, id, accept, now = Date.now) {
  const entry = ledger.entries.find(item => item.id === id &&
    item.type === 'proposal' && !item.resolution)
  if (!entry || !ledger.enabled) return false
  entry.resolution = accept ? 'accepted' : 'dismissed'
  if (accept) entry.correctionId =
    recordCorrection(ledger, entry.candidate, now)?.id
  return true
}

export function recordCorrection(ledger, candidate, now = Date.now) {
  if (!ledger.enabled || !candidate) return null
  const entry = {
    id: `correction-${now()}-${Math.random().toString(16).slice(2)}`,
    at: new Date(now()).toISOString(),
    type: 'positive',
    candidate: { ...candidate },
    reversed: false,
  }
  ledger.entries.push(entry)
  ledger.entries = ledger.entries.slice(-500)
  updateRule(ledger.rules, candidate, 1)
  train(ledger.learner, candidate, 1)
  learnTerm(ledger, entry)
  return entry
}

export function recordExposure(ledger, candidate, now = Date.now) {
  if (!ledger.enabled || !candidate) return null
  const duplicate = ledger.entries.some(entry => entry.type === 'exposure' &&
    entry.candidate.source.toLowerCase() === candidate.source.toLowerCase() &&
    entry.candidate.segmentId === candidate.segmentId)
  if (duplicate) return null
  const entry = {
    id: `exposure-${now()}-${Math.random().toString(16).slice(2)}`,
    at: new Date(now()).toISOString(), type: 'exposure', candidate: { ...candidate },
  }
  ledger.entries.push(entry)
  ledger.entries = ledger.entries.slice(-500)
  updateRule(ledger.rules, candidate, -0.25)
  train(ledger.learner, candidate, -0.25)
  return entry
}

export function reverseCorrection(ledger, id, now = Date.now) {
  const entry = ledger.entries.find(item => item.id === id)
  if (!entry || entry.type !== 'positive' || isReversed(ledger, id)) return false
  ledger.entries.push({
    id: `reversal-${now()}-${Math.random().toString(16).slice(2)}`,
    at: new Date(now()).toISOString(),
    type: 'reversal',
    reversesId: id,
    evidence: 'human-reversal',
    candidate: { ...entry.candidate },
  })
  ledger.entries = ledger.entries.slice(-500)
  updateRule(ledger.rules, entry.candidate, -1)
  train(ledger.learner, entry.candidate, -1)
  return true
}

export function recordAutoApplication(ledger, candidate, now = Date.now) {
  if (!ledger.enabled || !candidate) return null
  const entry = {
    id: `auto-${now()}-${Math.random().toString(16).slice(2)}`,
    at: new Date(now()).toISOString(),
    type: 'auto', candidate: { ...candidate }, reversed: false,
  }
  ledger.entries.push(entry)
  ledger.entries = ledger.entries.slice(-500)
  return entry
}

export function recordDecline(ledger, candidate, now = Date.now) {
  if (!ledger.enabled || !candidate) return null
  const entry = {
    id: `declined-${now()}-${Math.random().toString(16).slice(2)}`,
    at: new Date(now()).toISOString(),
    type: 'declined', candidate: { ...candidate },
  }
  ledger.entries.push(entry)
  ledger.entries = ledger.entries.slice(-500)
  updateRule(ledger.rules, candidate, -1)
  train(ledger.learner, candidate, -1)
  return entry
}

export function reverseAutoApplication(ledger, id, now = Date.now) {
  const entry = ledger.entries.find(item => item.id === id)
  if (!entry || entry.type !== 'auto' || isReversed(ledger, id)) return false
  ledger.entries.push({
    id: `auto-reversal-${now()}-${Math.random().toString(16).slice(2)}`,
    at: new Date(now()).toISOString(),
    type: 'auto-reversal',
    reversesId: id,
    evidence: 'human-reversal',
    candidate: { ...entry.candidate },
  })
  ledger.entries = ledger.entries.slice(-500)
  updateRule(ledger.rules, entry.candidate, -1)
  train(ledger.learner, entry.candidate, -1)
  return true
}

export function correctionSuggestion(ledger, candidate) {
  if (!ledger.enabled || !candidate) return null
  const rule = applyRule(ledger.rules, candidate)
  if (rule) return rule
  const learner = predict(ledger.learner, candidate)
  if (!learner || isRuleDisabled(ledger.rules, candidate, learner.replacement)) {
    return null
  }
  return learner
}

export function disableRule(ledger, source, replacement, disabled = true,
  context = {}) {
  const rule = ledger.rules.find(item =>
    item.source.toLowerCase() === String(source).toLowerCase() &&
    item.replacement.toLowerCase() === String(replacement).toLowerCase() &&
    (context.before === undefined || item.before.toLowerCase() ===
      String(context.before).toLowerCase()) &&
    (context.after === undefined || item.after.toLowerCase() ===
      String(context.after).toLowerCase()))
  if (!rule) return false
  rule.disabled = Boolean(disabled)
  return true
}

export function isReversed(ledger, id) {
  return ledger.entries.some(entry => entry.reversesId === id &&
    ['reversal', 'auto-reversal'].includes(entry.type))
}

export function inspectLedger(ledger) {
  return {
    ...ledger,
    entries: ledger.entries.map(entry => ({
      ...entry,
      reversed: isReversed(ledger, entry.id),
    })),
  }
}

export function resetLedger(ledger) {
  ledger.entries = []
  ledger.rules = []
  ledger.learner = createLearner()
  return ledger
}
