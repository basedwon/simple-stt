// lib/corrections/learner.js

import { featureKey } from './features.js'

const MAX_EXAMPLES = 300

export function createLearner(value = {}) {
  return {
    revision: Number(value.revision || 0),
    examples: Array.isArray(value.examples)
      ? value.examples.slice(-MAX_EXAMPLES) : [],
    disabled: Boolean(value.disabled),
  }
}

export function train(learner, candidate, weight = 1) {
  if (!candidate || learner.disabled) return learner
  const key = featureKey(candidate)
  const found = learner.examples.find(item => item.key === key &&
    item.replacement.toLowerCase() === candidate.replacement.toLowerCase())
  if (found) found.weight += Number(weight) || 0
  else learner.examples.push({
    key,
    source: candidate.source,
    replacement: candidate.replacement,
    weight: Number(weight) || 0,
  })
  learner.examples = learner.examples.filter(item => item.weight > -3)
    .slice(-MAX_EXAMPLES)
  learner.revision += 1
  return learner
}

export function predict(learner, candidate) {
  if (learner.disabled || !candidate) return null
  const key = featureKey(candidate)
  const weights = new Map()
  for (const example of learner.examples) {
    if (example.key !== key) continue
    const replacement = example.replacement.toLowerCase()
    const choice = weights.get(replacement) || {
      replacement: example.replacement,
      weight: 0,
    }
    choice.weight += example.weight
    weights.set(replacement, choice)
  }
  const choices = [...weights.values()].filter(choice => choice.weight > 0)
    .sort((left, right) => right.weight - left.weight)
  const best = choices[0]
  if (!best || best.weight < 2 || best.weight === choices[1]?.weight) {
    return null
  }
  return {
    replacement: best.replacement,
    confidence: Math.min(0.95, best.weight / (best.weight + 1)),
    provenance: 'learner',
    revision: learner.revision,
  }
}

export function serializeLearner(learner) {
  return createLearner(learner)
}
