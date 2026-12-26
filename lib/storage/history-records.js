// lib/storage/history-records.js

import { cloneState, workspaceId } from './schema.js'

function historyRecord(value, owner) {
  const item = cloneState(value)
  const time = typeof item.at === 'number' ? item.at :
    typeof item.at === 'string' ? Date.parse(item.at) : NaN
  const valid = {
    id: typeof item.id === 'string' && !!item.id && item.id.length <= 1024,
    // Keep existing operation originals readable. Capture/search/indexing
    // remain sent-only; this does not archive the recent Operations log.
    kind: ['sent', 'dictation', 'operation'].includes(item.kind),
    text: typeof item.text === 'string',
    timestamp: Number.isFinite(time) && Math.abs(time) <= 8.64e15,
  }
  const invalid = Object.keys(valid).filter(key => !valid[key])
  if (invalid.length) {
    throw new TypeError(`Invalid history record: ${invalid.join(', ')}`)
  }
  if (!Number.isSafeInteger(item.revision) || item.revision < 1) {
    throw new TypeError('Invalid history revision')
  }
  const metadata = ['source', 'provider', 'sessionId', 'outcome', 'target',
    'all', 'chunks', 'deliveredChunks', 'updatedAt', 'timestampSource']
  return {
    ...Object.fromEntries(metadata.filter(key => item[key] !== undefined)
      .map(key => [key, item[key]])),
    id: item.id, kind: item.kind, text: item.deleted ? '' : item.text,
    // Old durable records bypass migration-v2's new-record normalization.
    // Normalize on read too, without rewriting originals or their revisions.
    at: typeof item.at === 'number' ? new Date(time).toISOString() : item.at,
    revision: item.revision, schema: 1, workspaceId: workspaceId(owner),
    deleted: Boolean(item.deleted),
  }
}

function legacyTimestamp(at, fallbackAt) {
  const value = typeof at === 'number' ? at : Date.parse(at)
  const valid = Number.isFinite(value) && Math.abs(value) <= 8.64e15
  return { at: valid ? new Date(value).toISOString() : fallbackAt,
    timestampSource: valid ? 'record' : 'workspace' }
}

function sentId(item, index) {
  return String(item.id ?? `legacy-sent:${item.at}:${index}`)
}

// History retains sent messages only. Operations remain a bounded workspace
// log; neither their previews nor speech segments become permanent History.
function legacyHistory(state, fallbackAt) {
  const found = new Map()
  for (const [index, item] of (state.sentLog || []).entries()) {
    if (typeof item.text !== 'string' || !item.text.trim()) continue
    const id = sentId(item, index)
    found.set(id, { ...item, ...legacyTimestamp(item.at, fallbackAt),
      id, kind: 'sent', source: 'sent',
      revision: 1, provider: item.provider || '' })
  }
  return [...found.values()]
}

const vectorLength = 256
const vectorBytes = vectorLength * Float32Array.BYTES_PER_ELEMENT
const compactVectorEncoding = 'float32-le-v1'
const identityFields = ['modelId', 'encoderId', 'assetRevision', 'dimensions',
  'normalization', 'profile', 'revision', 'role', 'sourceModelId', 'spaceId']

function copy(value) {
  return cloneState({ value }).value
}

function identityKey(identity) {
  if (!identity || identityFields.some(key => identity[key] === undefined)) {
    return null
  }
  return JSON.stringify(identityFields.map(key => identity[key]))
}

function encodeVector(vector) {
  if (!(vector instanceof Float32Array) && !Array.isArray(vector)) {
    throw new TypeError('History projection vector must be a Float32Array')
  }
  if (vector.length !== vectorLength) {
    throw new TypeError('History projection vector has invalid dimensions')
  }
  const bytes = new Uint8Array(vectorBytes)
  const view = new DataView(bytes.buffer)
  let nonzero = false
  for (let index = 0; index < vectorLength; index += 1) {
    const value = Math.fround(vector[index])
    if (!Number.isFinite(value)) {
      throw new TypeError('History projection vector must be finite')
    }
    if (value !== 0) nonzero = true
    view.setFloat32(index * Float32Array.BYTES_PER_ELEMENT, value, true)
  }
  if (!nonzero) throw new TypeError('History projection vector must be nonzero')
  // notepack's browser encoder treats typed arrays as indexed objects.
  // ArrayBuffer is its actual MessagePack bin type in BOTH environments.
  return bytes.buffer
}

function decodeVector(value) {
  const bytes = value instanceof Uint8Array ? value
    : value instanceof ArrayBuffer ? new Uint8Array(value) : null
  if (!bytes || bytes.byteLength !== vectorBytes) return null
  const vector = new Float32Array(vectorLength)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let nonzero = false
  for (let index = 0; index < vectorLength; index += 1) {
    const value = view.getFloat32(index * Float32Array.BYTES_PER_ELEMENT, true)
    if (!Number.isFinite(value)) return null
    vector[index] = value
    if (value !== 0) nonzero = true
  }
  return nonzero ? vector : null
}

function projectionChunk(chunk, identity, revision) {
  if (!chunk || typeof chunk !== 'object' || Array.isArray(chunk)) {
    throw new TypeError('Invalid history projection chunk')
  }
  const { vector, identity: chunkIdentity, ...details } = chunk
  const captured = copy(details)
  if (identityKey(chunkIdentity) !== identityKey(identity) ||
      typeof captured.id !== 'string' || !captured.id ||
      typeof captured.sourceId !== 'string' || !captured.sourceId ||
      captured.revision !== revision ||
      !Number.isSafeInteger(captured.offset) ||
      !Number.isSafeInteger(captured.end) || captured.offset < 0 ||
      captured.end < captured.offset ||
      typeof captured.coverage?.status !== 'string') {
    throw new TypeError('Invalid history projection chunk')
  }
  if (vector === null) {
    if (captured.coverage.status !== 'unsupported') {
      throw new TypeError('Invalid unsupported history projection')
    }
    return { ...captured, vector: null }
  }
  return { ...captured, vector: encodeVector(vector) }
}

function compactProjection(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      !Array.isArray(value.chunks)) {
    throw new TypeError('Invalid history projection')
  }
  const { chunks, ...details } = value
  const captured = copy(details)
  const identity = captured.identity
  if (captured.chunker !== 'boundary-2048-v1' ||
      !Number.isSafeInteger(captured.revision) || captured.revision < 1 ||
      identity?.dimensions !== vectorLength || !identityKey(identity)) {
    throw new TypeError('Invalid history projection')
  }
  return {
    ...captured,
    vectorEncoding: compactVectorEncoding,
    chunks: chunks.map(chunk => projectionChunk(chunk, identity,
      captured.revision)),
  }
}

function publicProjection(value) {
  if (value?.vectorEncoding !== compactVectorEncoding ||
      !Array.isArray(value.chunks)) return null
  const { vectorEncoding: _encoding, chunks, ...details } = value
  try {
    const captured = copy(details)
    const identity = captured.identity
    if (captured.chunker !== 'boundary-2048-v1' ||
        !Number.isSafeInteger(captured.revision) || captured.revision < 1 ||
        identity?.dimensions !== vectorLength || !identityKey(identity)) {
      return null
    }
    const publicChunks = chunks.map(chunk => {
      if (!chunk || typeof chunk !== 'object' || Array.isArray(chunk)) {
        throw new TypeError('Invalid history projection chunk')
      }
      const { vector, ...chunkDetails } = chunk
      const capturedChunk = copy(chunkDetails)
      if (typeof capturedChunk.id !== 'string' || !capturedChunk.id ||
          typeof capturedChunk.sourceId !== 'string' ||
          capturedChunk.revision !== captured.revision ||
          !Number.isSafeInteger(capturedChunk.offset) ||
          !Number.isSafeInteger(capturedChunk.end) ||
          capturedChunk.offset < 0 ||
          capturedChunk.end < capturedChunk.offset ||
          typeof capturedChunk.coverage?.status !== 'string') {
        throw new TypeError('Invalid history projection chunk')
      }
      if (vector === null) {
        if (capturedChunk.coverage.status !== 'unsupported') {
          throw new TypeError('Invalid unsupported history projection')
        }
        return { ...capturedChunk, identity: copy(identity), vector: null }
      }
      const decoded = decodeVector(vector)
      if (!decoded) throw new TypeError('Invalid history projection vector')
      return { ...capturedChunk, identity: copy(identity), vector: decoded }
    })
    return { ...captured, chunks: publicChunks }
  } catch {
    return null
  }
}

function isSearchProjection(value) {
  return value?.chunker === 'boundary-2048-v1'
}

function projectionForRecord(value, record) {
  if (!value || value.revision !== record.revision ||
      value.chunks.some(chunk => chunk.sourceId !== record.id ||
        chunk.end > record.text.length)) {
    throw new TypeError('History projection does not match its source')
  }
  return value
}

function createHistoryStore(options) {
  const { db, owner, enqueue, now, generation = 'initial' } = options
  const root = db.sub('history', workspaceId(owner), generation)
  const records = root.sub('records')
  const projection = root.sub('index')
  const metadata = root.sub('meta')
  // Keep legacy installations readable. New preferences switch atomically
  // with their history generation, including during a staged import.
  const legacySettings = db.sub('search-settings')
  const key = id => encodeURIComponent(id)
  async function get(id) {
    const value = await records.get(key(id))
    return value ? historyRecord(value, owner) : null
  }
  async function write(value, opts = {}) {
    const old = await get(value.id)
    if (opts.migrate && old) return old
    if (opts.expectedRevision !== undefined &&
        opts.expectedRevision !== (old?.revision || 0)) {
      throw new Error('History revision conflict')
    }
    if (old?.deleted && !opts.restore) return old
    if (old && old.text === value.text && !value.deleted &&
        old.kind === value.kind) return old
    const record = historyRecord({
      ...value, revision: (old?.revision || 0) + 1,
      updatedAt: now(),
    }, owner)
    // Source write first. A crash before projection removal is safe: readers
    // must join every projection to its current source revision and tombstone.
    await records.put(key(record.id), record)
    await projection.del(key(record.id))
    return record
  }
  async function migrate(state, at = now()) {
    if (await metadata.get('migration-v2')) return
    const previous = await metadata.get('migration-v1')
    if (previous?.imported) {
      await metadata.put('migration-v2', previous)
      return
    }
    let count = 0
    for (const value of legacyHistory(state, at)) {
      await write(value, { migrate: true })
      count += 1
    }
    await metadata.put('migration-v2', { at: now(), count,
      note: 'Only complete sent text still retained; pruned text not recovered' })
  }
  async function* scan(options = {}) {
    const { includeDeleted = false, kind } = options
    for await (const [, value] of records.iterator()) {
      const item = historyRecord(value, owner)
      if ((includeDeleted || !item.deleted) && (!kind || item.kind === kind)) {
        yield item
      }
    }
  }
  return {
    migrate,
    get: id => enqueue(() => get(id)),
    settings: {
      get: () => enqueue(async () => await metadata.get('search-settings') ??
        legacySettings.get('default')),
      put: value => {
        const captured = cloneState(value)
        return enqueue(() => metadata.put('search-settings', captured))
      },
    },
    put: (value, opts) => {
      const captured = cloneState(value)
      return enqueue(() => write(captured, opts))
    },
    update: (id, text, opts) => enqueue(async () => {
      const item = await get(id)
      if (!item || item.deleted) throw new Error('History record not found')
      return write({ ...item, text: String(text) }, opts)
    }),
    remove: id => enqueue(async () => {
      const item = await get(id)
      if (!item || item.deleted) return false
      await write({ ...item, text: '', deleted: true })
      return true
    }),
    scan,
    list: (opts = {}) => enqueue(async () => {
      const items = []
      for await (const item of scan(opts)) items.push(item)
      items.sort((a, b) => b.at.localeCompare(a.at) ||
        a.id.localeCompare(b.id))
      const offset = Math.max(0, opts.offset || 0)
      return items.slice(offset, offset + Math.min(opts.limit || 80, 500))
    }),
    projection: {
      get: id => enqueue(async () => {
        const value = await projection.get(key(id))
        if (!value) return null
        const decoded = publicProjection(value)
        if (decoded) return decoded
        // Older MessagePack records used number arrays and copied the identity
        // into every chunk. Re-encode valid search projections on their first
        // read; unrecognised legacy projections remain readable as-is.
        if (!isSearchProjection(value)) return copy(value)
        try {
          const compact = compactProjection(value)
          await projection.put(key(id), compact)
          return publicProjection(compact)
        } catch {
          return null
        }
      }),
      put: (id, value, expectedText) => {
        // Capture before enqueue: callers may mutate chunk vectors while an
        // earlier repository operation is still using the queue.
        const captured = isSearchProjection(value)
          ? compactProjection(value) : copy(value)
        return enqueue(async () => {
          const current = await get(id)
          if (!current || current.deleted ||
              current.revision !== captured.revision ||
              (expectedText !== undefined && current.text !== expectedText)) {
            return false
          }
          if (isSearchProjection(captured)) {
            projectionForRecord(captured, current)
          }
          await projection.put(key(id), captured)
          return true
        })
      },
      clear: () => enqueue(() => projection.clear()),
    },
    async exportAll() {
      const items = []
      for await (const item of scan({ includeDeleted: true })) items.push(item)
      return items
    },
    async clear() {
      await records.clear()
      await projection.clear()
      await metadata.clear()
    },
    async replace(items) {
      // Validate the complete packet before mutation. A generation switch makes
      // workspace+history replacement atomic at the repository owner.
      const validated = items.map(item => historyRecord(item, owner))
      await records.clear()
      await projection.clear()
      for (const item of validated) await records.put(key(item.id), item)
      await metadata.put('migration-v2', { at: now(), imported: true })
    },
  }
}

export { createHistoryStore, historyRecord, legacyHistory, sentId }
