// lib/storage/draft-operations.js

import { cloneState, validateState } from './schema.js'
import { editSnapshot } from '../core/edits.js'

const forbidden = new Set(['__proto__', 'constructor', 'prototype'])
const same = (a, b) => {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object')
    return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const left = Object.keys(a)
  const right = Object.keys(b)
  return left.length === right.length && left.every(key =>
    Object.hasOwn(b, key) && same(a[key], b[key]))
}

function textChange(before, after, path) {
  let start = 0
  const limit = Math.min(before.length, after.length)
  while (start < limit && before[start] === after[start]) start++
  let tail = 0
  while (tail < limit - start &&
      before[before.length - 1 - tail] === after[after.length - 1 - tail]) {
    tail++
  }
  return {
    type: 'text', path, at: start, remove: before.length - start - tail,
    insert: after.slice(start, after.length - tail),
  }
}

function encode(value, before) {
  const prior = editSnapshot(before)
  if (same(value, prior)) return { type: 'before' }
  if (value && typeof value === 'object' && !Array.isArray(value) &&
      Object.hasOwn(value, 'before') && same(value.before, prior)) {
    const { before: previous, ...fields } = value
    return { type: 'beforeField', value: cloneState(fields) }
  }
  return { type: 'value', value: cloneState({ value }).value }
}

function compare(before, after, path, output, original) {
  if (before === after || same(before, after)) return
  if (typeof before === 'string' && typeof after === 'string') {
    output.push(textChange(before, after, path))
    return
  }
  if (Array.isArray(before) && Array.isArray(after)) {
    // Bounded operation/undo queues shift old entries at capacity. Do not
    // rewrite hundreds of otherwise unchanged rows for one new operation.
    if (before.length === after.length && before.length >= 32) {
      const count = before.length
      for (let shift = 1; shift <= Math.min(16, count - 1); shift++) {
        let prepend = true
        let append = true
        for (let index = 0; index < count - shift; index++) {
          if (prepend && !same(before[index], after[index + shift]))
            prepend = false
          if (append && !same(before[index + shift], after[index]))
            append = false
          if (!prepend && !append) break
        }
        if (prepend) {
          output.push({ type: 'array', path, at: 0, remove: 0,
            items: after.slice(0, shift).map(item => encode(item, original)) })
          output.push({ type: 'array', path, at: count, remove: shift,
            items: [] })
          return
        }
        if (append) {
          output.push({ type: 'array', path, at: 0, remove: shift,
            items: [] })
          output.push({ type: 'array', path, at: count - shift, remove: 0,
            items: after.slice(count - shift)
              .map(item => encode(item, original)) })
          return
        }
      }
    }
    let head = 0
    while (head < before.length && head < after.length &&
        same(before[head], after[head])) head++
    let tail = 0
    while (tail < before.length - head && tail < after.length - head &&
        same(before[before.length - 1 - tail],
          after[after.length - 1 - tail])) tail++
    output.push({
      type: 'array', path, at: head, remove: before.length - head - tail,
      items: after.slice(head, after.length - tail)
        .map(item => encode(item, original)),
    })
    return
  }
  if (before && after && typeof before === 'object' &&
      typeof after === 'object' && !Array.isArray(before) &&
      !Array.isArray(after)) {
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (forbidden.has(key)) throw new TypeError('Unsafe operation key')
      if (!Object.hasOwn(after, key)) {
        output.push({ type: 'delete', path: [...path, key] })
      } else if (!Object.hasOwn(before, key)) {
        output.push({
          type: 'set', path: [...path, key],
          item: encode(after[key], original),
        })
      } else {
        compare(before[key], after[key], [...path, key], output, original)
      }
    }
    return
  }
  output.push({ type: 'set', path, item: encode(after, original) })
}

function diffDraft(before, after, action = 'update') {
  // The repository validates ingress once. Avoid rescanning retained undo
  // and operation history again before writing a tiny incremental patch.
  const changes = []
  compare(before, after, [], changes, before)
  return { schema: 1, action: String(action || 'update'), changes }
}

function validPath(path) {
  if (!Array.isArray(path) || !path.length || path.length > 50)
    throw new Error('Invalid operation path')
  for (const part of path) {
    if (typeof part !== 'string' && (!Number.isSafeInteger(part) || part < 0))
      throw new Error('Invalid operation path')
    if (forbidden.has(part)) throw new Error('Unsafe operation path')
  }
}

function applyDraft(state, operation, options = {}) {
  if (operation?.schema !== 1 || !Array.isArray(operation.changes))
    throw new Error('Invalid draft operation')
  const before = editSnapshot(state)
  // Strings are immutable; only copy the mutable source metadata.
  function copyBefore() {
    validateState(before)
    return { ...before, interimSource: cloneState(before.interimSource) }
  }

  for (const change of operation.changes) {
    validPath(change.path)
    let parent = state
    for (const part of change.path.slice(0, -1)) {
      if (!parent || typeof parent !== 'object' ||
          !Object.hasOwn(parent, part)) {
        throw new Error('Invalid operation destination')
      }
      parent = parent[part]
    }
    const key = change.path.at(-1)
    if (!parent || typeof parent !== 'object') {
      throw new Error('Invalid operation destination')
    }
    const unpack = item => {
      if (item?.type === 'before') return copyBefore()
      if (item?.type === 'beforeField') {
        return { ...cloneState(item.value), before: copyBefore() }
      }
      if (item?.type === 'value') return cloneState({ value: item.value }).value
      throw new Error('Invalid operation value')
    }
    if (change.type === 'set') {
      parent[key] = unpack(change.item)
    } else if (change.type === 'delete') {
      delete parent[key]
    } else if (change.type === 'text') {
      const value = parent[key]
      if (typeof value !== 'string' || !Number.isSafeInteger(change.at) ||
          !Number.isSafeInteger(change.remove) ||
          typeof change.insert !== 'string' || change.at < 0 ||
          change.remove < 0 || change.at + change.remove > value.length) {
        throw new Error('Invalid text operation')
      }
      parent[key] = value.slice(0, change.at) + change.insert +
        value.slice(change.at + change.remove)
    } else if (change.type === 'array') {
      const value = parent[key]
      if (!Array.isArray(value) || !Number.isSafeInteger(change.at) ||
          !Number.isSafeInteger(change.remove) ||
          !Array.isArray(change.items) || change.at < 0 ||
          change.remove < 0 ||
          change.at + change.remove > value.length) {
        throw new Error('Invalid array operation')
      }
      value.splice(change.at, change.remove, ...change.items.map(unpack))
    } else {
      throw new Error('Invalid draft operation type')
    }
  }
  if (options.validate !== false) validateState(state)
  return state
}

export { diffDraft, applyDraft }
