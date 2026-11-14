// lib/core/targets.js

export function normalizeTargets(targets = []) {
  return targets.slice(0, 4).map((target, index) => ({
    id: String(target?.id || `target-${index + 1}`),
    name: String(target?.name || target?.id || `Target ${index + 1}`),
    channel: String(target?.channel || 'clipboard'),
    ...target,
  }))
}

export function selectTarget(state, id) {
  const target = state.targets.find(item => item.id === id)
  if (!target || target.id === state.selectedTargetId) return false
  state.previousTargetId = state.selectedTargetId || ''
  state.selectedTargetId = target.id
  return true
}

export function selectPreviousTarget(state) {
  if (!state.previousTargetId) return false
  return selectTarget(state, state.previousTargetId)
}
