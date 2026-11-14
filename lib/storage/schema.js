// lib/storage/schema.js

const SCHEMA_VERSION = 1
const snapshotWriter = Symbol('simple-stt-immutable-snapshot-writer')
const forbidden = new Set(['__proto__', 'constructor', 'prototype'])

function workspaceId(id) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(id)) {
    throw new TypeError('Invalid workspace id')
  }
  return id
}

function serializable(value, depth = 0, immutable = false) {
  if (depth > 50) throw new TypeError('Record nesting limit exceeded')
  if (value === null || typeof value === 'string' ||
      typeof value === 'boolean') return
  if (typeof value === 'number' && Number.isFinite(value)) return
  if (value && typeof value === 'object' && immutable &&
      !Object.isFrozen(value)) {
    throw new TypeError('Repository snapshot must be deeply immutable')
  }
  if (Array.isArray(value)) {
    value.forEach(item => serializable(item, depth + 1, immutable))
    return
  }
  if (!value || typeof value !== 'object' ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new TypeError('State must contain only serializable values')
  }
  for (const [key, item] of Object.entries(value)) {
    if (forbidden.has(key)) throw new TypeError('Unsafe record key')
    serializable(item, depth + 1, immutable)
  }
}

function validateState(value, immutable = false) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Workspace state must be an object')
  }
  serializable(value, 0, immutable)
}

function cloneState(value) {
  validateState(value)
  return JSON.parse(JSON.stringify(value))
}

function freezeSnapshot(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value))
    return value
  for (const item of Object.values(value)) freezeSnapshot(item)
  return Object.freeze(value)
}

function createRecordMetadata(id, { revision = 1,
  at = new Date().toISOString(), historyGeneration } = {}) {
  if (!Number.isSafeInteger(revision) || revision < 1) {
    throw new TypeError('Invalid record revision')
  }
  if (typeof at !== 'string' || !Number.isFinite(Date.parse(at))) {
    throw new TypeError('Invalid record timestamp')
  }
  return {
    schema: SCHEMA_VERSION, kind: 'simple-stt-workspace',
    id: workspaceId(id), revision, updatedAt: at,
    ...(historyGeneration ? {
      historyGeneration: workspaceId(historyGeneration),
    } : {}),
  }
}

function createRecord(id, state, options) {
  return { ...createRecordMetadata(id, options), state: cloneState(state) }
}

// Internal metadata reads keep full validation without cloning draft/history
// that the caller will never use. Public reads remain detached below.
function inspectRecordMetadata(record) {
  if (!record || record.schema !== SCHEMA_VERSION ||
      record.kind !== 'simple-stt-workspace') {
    throw new Error('Unsupported workspace schema')
  }
  const metadata = createRecordMetadata(record.id, {
    revision: record.revision, at: record.updatedAt,
    historyGeneration: record.historyGeneration,
  })
  validateState(record.state)
  return metadata
}

function validateRecord(record) {
  if (!record || record.schema !== SCHEMA_VERSION ||
      record.kind !== 'simple-stt-workspace') {
    throw new Error('Unsupported workspace schema')
  }
  return createRecord(record.id, record.state, {
    revision: record.revision, at: record.updatedAt,
    historyGeneration: record.historyGeneration,
  })
}

export {
  SCHEMA_VERSION, workspaceId, cloneState,
  createRecord, validateRecord, createRecordMetadata, inspectRecordMetadata,
  snapshotWriter, freezeSnapshot, validateState,
}
