// lib/core/state-projection.js

const speechFields = [
  'interimText', 'interimSource', 'seenFinals', 'recentFinals', 'sealedFinals',
]
const retainedFields = ['operationLog', 'undoStack', 'redoStack']
const finalFields = [
  ...speechFields, ...retainedFields, 'committedText', 'pendingText',
  'selectionStart', 'selectionEnd', 'editPending', 'composing', 'segments',
  'corrections',
]
const fastFields = {
  interim: speechFields,
  final: finalFields,
  refinement: finalFields,
  'interim-commit': finalFields,
  'edit-input': [...speechFields, 'committedText', 'pendingText',
    'selectionStart', 'selectionEnd', 'editPending', 'composing', 'redoStack'],
  selection: ['selectionStart', 'selectionEnd', 'editPending', 'composing'],
  'session-state': ['session'],
  'persistence-state': ['persistence'],
}

function freeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value))
    return value
  for (const item of Object.values(value)) freeze(item)
  return Object.freeze(value)
}

function copy(value) {
  if (value === undefined) return undefined
  return freeze(JSON.parse(JSON.stringify(value)))
}

// One detached projection for synchronous consumers and deferred saves.
// Speech commits append history entries without editing prior entries.
// Unknown events reset sharing, including mutable correction/undo actions.
function createStateProjection(getState) {
  let current = null
  let observed = null
  let complete = true
  const pending = new Set()
  const share = new Set()
  const retained = new Map()

  function remember(key, source, value) {
    const entries = new WeakMap()
    if (Array.isArray(source) && Array.isArray(value)) {
      source.forEach((entry, index) => {
        if (entry && typeof entry === 'object') entries.set(entry, value[index])
      })
    }
    retained.set(key, entries)
    return value
  }

  function projectField(key, value) {
    if (!retainedFields.includes(key)) return copy(value)
    const entries = retained.get(key)
    if (!share.has(key) || !entries || !Array.isArray(value))
      return remember(key, value, copy(value))
    return Object.freeze(value.map(entry => {
      if (!entry || typeof entry !== 'object') return copy(entry)
      if (!entries.has(entry)) entries.set(entry, copy(entry))
      return entries.get(entry)
    }))
  }

  return {
    changed(type) {
      const fields = fastFields[type]
      if (!fields) complete = true
      else for (const key of fields) pending.add(key)
      if (fields === finalFields)
        for (const key of retainedFields) share.add(key)
      pending.add('revision')
    },
    read() {
      const state = getState()
      // Selection/composition and an identical interim can change a
      // small field without publishing an event. Retain that API behavior.
      if (observed && !complete) {
        for (const key of Object.keys(state)) {
          if (state[key] !== observed[key]) pending.add(key)
        }
        for (const key of Object.keys(observed)) {
          if (!Object.hasOwn(state, key)) pending.add(key)
        }
      }
      if (!complete && !pending.size &&
          current?.revision === state.revision) return current
      if (!current || complete || !pending.size) {
        current = copy(state)
        for (const key of retainedFields)
          remember(key, state[key], current[key])
      } else {
        const next = { ...current }
        for (const key of pending) {
          const value = projectField(key, state[key])
          if (value === undefined) delete next[key]
          else next[key] = value
        }
        current = Object.freeze(next)
      }
      observed = { ...state }
      complete = false
      pending.clear()
      share.clear()
      return current
    },
  }
}

export { createStateProjection }
