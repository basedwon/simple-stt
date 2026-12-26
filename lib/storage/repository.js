// lib/storage/repository.js

import {
  cloneState, createRecord, validateRecord, workspaceId,
  createRecordMetadata, snapshotWriter, validateState,
} from './schema.js'
import { exportRecord, importRecord } from './portability.js'
import { createHistoryStore, historyRecord } from './history-records.js'
import { diffDraft, applyDraft } from './draft-operations.js'

function createRepository({ db, close = () => db.close(),
  identity = 'memory', now = () => new Date().toISOString(), withLock }) {
  const records = db.sub('workspaces')
  const operations = db.sub('workspace-operations')
  const metadata = db.sub('workspace-metadata')
  const historyOwners = new Map()
  const activeStates = new Map()
  let queue = Promise.resolve()
  let closed = false
  function enqueue(work) {
    if (closed) return Promise.reject(new Error('Repository is closed'))
    const result = queue.then(() => withLock ? withLock(() => {
      // Each browser document has its own in-memory projection.
      activeStates.clear()
      historyOwners.clear()
      return work()
    }) : work())
    queue = result.catch(() => {})
    return result
  }
  // The active pointer is already durable. Cleanup cannot roll back an
  // import or checkpoint, even when the old journal is temporarily busy.
  async function retire(store) {
    try {
      await store.clear()
    } catch {
      try {
        await store.clear()
      } catch {
        console.warn('Old workspace data could not be cleared')
      }
    }
  }
  async function resetEpoch() {
    return (await metadata.get('reset')) ?? null
  }
  function operationStore(id, baseRevision) {
    return operations.sub(workspaceId(id), String(baseRevision))
  }
  function operationKey(sequence) {
    if (!Number.isSafeInteger(sequence) || sequence < 1) {
      throw new Error('Invalid operation sequence')
    }
    return String(sequence).padStart(12, '0')
  }
  async function currentState(id) {
    id = workspaceId(id)
    if (activeStates.has(id)) return activeStates.get(id)
    const raw = await records.get(id)
    if (raw === null) return null
    const baseline = validateRecord(raw)
    await finishReceipt(id, baseline.historyGeneration, records, id, raw)
    const state = baseline.state
    let sequence = 0
    let updatedAt = baseline.updatedAt
    for await (const [key, operation] of
      operationStore(id, baseline.revision).iterator()) {
      sequence++
      if (key !== operationKey(sequence)) {
        throw new Error('Draft operation sequence is incomplete')
      }
      await finishReceipt(id, baseline.historyGeneration,
        operationStore(id, baseline.revision), key, operation)
      applyDraft(state, operation, { validate: false })
      if (typeof operation.at === 'string' &&
          Number.isFinite(Date.parse(operation.at))) {
        updatedAt = operation.at
      }
    }
    validateState(state)
    const current = {
      state, sequence, baseRevision: baseline.revision,
      revision: baseline.revision + sequence,
      updatedAt,
      historyGeneration: baseline.historyGeneration,
    }
    activeStates.set(id, current)
    return current
  }
  async function read(id) {
    const current = await currentState(id)
    if (!current) return null
    return createRecord(id, current.state, {
      revision: current.revision, at: current.updatedAt,
      historyGeneration: current.historyGeneration,
    })
  }
  async function readMetadata(id) {
    const current = await currentState(id)
    return current ? createRecordMetadata(id, {
      revision: current.revision, at: current.updatedAt,
      historyGeneration: current.historyGeneration,
    }) : null
  }
  function historyStore(id, generation) {
    return createHistoryStore({ db, owner: workspaceId(id), now,
      generation, enqueue: work => work() })
  }
  function ownedHistory(id, generation) {
    const key = generation || 'initial'
    const cached = historyOwners.get(id)
    if (cached?.generation === key) return cached.store
    const store = historyStore(id, generation)
    historyOwners.set(id, { generation: key, store })
    return store
  }
  async function currentHistory(id) {
    const cached = historyOwners.get(id)
    if (cached) return cached.store
    const record = await readMetadata(id)
    return ownedHistory(id, record?.historyGeneration)
  }
  function history(id = 'default') {
    workspaceId(id)
    const invoke = (method, ...args) => enqueue(async () => {
      const store = await currentHistory(id)
      return store[method](...args)
    })
    return {
      get: key => invoke('get', key),
      // Snapshot validated JSON at ingress, including nested UI proxies.
      // structuredClone rejects those even when their data is serializable.
      put: (value, opts) => invoke('put', cloneState(value), opts),
      update: (...args) => invoke('update', ...args),
      remove: key => invoke('remove', key),
      list: opts => invoke('list', opts),
      exportAll: () => invoke('exportAll'),
      async *scan(opts) {
        // Capture one generation; import switches only after staging is durable.
        const store = await enqueue(() => currentHistory(id))
        yield* store.scan(opts)
      },
      settings: {
        get: () => enqueue(async () => (await currentHistory(id))
          .settings.get()),
        put: value => {
          const captured = cloneState(value)
          return enqueue(async () => (await currentHistory(id))
            .settings.put(captured))
        },
      },
      projection: Object.fromEntries(['get', 'put', 'clear'].map(method => [
        method, (...args) => enqueue(async () => {
          const store = await currentHistory(id)
          return store.projection[method](...args)
        }),
      ])),
    }
  }
  async function finishReceipt(id, generation, store, key, value) {
    if (!value.retained?.length) return
    const history = ownedHistory(id, generation)
    for (const item of value.retained) await history.put(item, { migrate: true })
    // A committed receipt is retried after interruption. Removing it is
    // only safe once every history record is durable.
    const { retained, ...complete } = value
    await store.put(key, complete)
  }
  function persistCaptured(id, captured, options = {}) {
    const retained = (options.retained || []).map(item =>
      historyRecord({ ...item, revision: 1 }, id))
    if (retained.some(item => item.kind !== 'sent'))
      throw new Error('Only sent messages may be retained by a draft commit')
    return enqueue(async () => {
      const existing = await currentState(id)
      const keep = options.preserveCorrectionFields || []
      if (!Array.isArray(keep) || keep.some(key =>
          !['enabled', 'vocabulary', 'rules', 'learner', 'entries'].includes(key)))
        throw new Error('Invalid correction field preservation')
      if (existing?.state.corrections && keep.length) {
        const corrections = { ...captured.corrections }
        for (const key of keep) {
          if (Object.hasOwn(existing.state.corrections, key))
            corrections[key] = existing.state.corrections[key]
        }
        captured = { ...captured, corrections }
      }
      const changed = options.expectedRevision !== undefined &&
        options.expectedRevision !== (existing?.revision || 0)
      // Reset can reuse revision numbers, including zero in an empty store.
      if (changed || (options.expectedEpoch !== undefined &&
          options.expectedEpoch !== await resetEpoch())) {
        const error = new Error('Workspace revision conflict')
        error.code = 'conflict'
        throw error
      }
      const revision = (existing?.revision || 0) + 1
      const timestamp = now()
      const generation = existing?.historyGeneration
      async function commit(store, key, entry) {
        const durable = retained.length ? { ...entry, retained } : entry
        await store.put(key, durable)
        activeStates.delete(id)
        try {
          await finishReceipt(id, generation, store, key, durable)
        } catch (error) {
          // Receipt replay is still required. Let this editor retry from
          // its own committed revision without adopting any peer's write.
          error.committedRevision = revision
          throw error
        }
      }
      const result = { ...createRecordMetadata(id, {
        revision, at: timestamp, historyGeneration: generation,
      }), state: captured }
      if (!existing) {
        await ownedHistory(id, generation).migrate(captured, timestamp)
        await commit(records, id, result)
        activeStates.set(id, {
          state: captured, sequence: 0, baseRevision: revision,
          revision, updatedAt: timestamp, historyGeneration: generation,
        })
        return result
      }
      const shouldCheckpoint = options.checkpoint === true ||
        (withLock && existing.sequence >= 64) ||
        (!captured.committedText && !captured.interimText &&
        (existing.state.committedText || existing.state.interimText))
      const operation = {
        ...diffDraft(existing.state, captured, options.action),
        at: timestamp,
      }
      const meaningful = operation.changes.some(change =>
        change.path.length !== 1 || change.path[0] !== 'revision')
      if (!shouldCheckpoint && !meaningful && !retained.length) {
        // Persistence/status events can advance the in-memory UI revision
        // without changing anything durable. Do not append empty writes.
        return { ...createRecordMetadata(id, {
          revision: existing.revision, at: existing.updatedAt,
          historyGeneration: generation,
        }), state: existing.state }
      }
      if (captured.sentLog !== existing.state.sentLog) {
        await ownedHistory(id, generation).migrate(captured, timestamp)
      }
      if (shouldCheckpoint) {
        // Publishing the new base revision retires the entire preceding
        // journal atomically; abandoned prior-generation rows are ignored.
        await commit(records, id, result)
        const previous = operationStore(id, existing.baseRevision)
        activeStates.set(id, {
          state: captured, sequence: 0, baseRevision: revision,
          revision, updatedAt: timestamp, historyGeneration: generation,
        })
        await retire(previous)
        return result
      }
      const nextSequence = existing.sequence + 1
      const journal = operationStore(id, existing.baseRevision)
      const key = operationKey(nextSequence)
      await commit(journal, key, operation)
      activeStates.set(id, {
        ...existing, state: captured, sequence: nextSequence,
        revision, updatedAt: timestamp,
      })
      return result
    })
  }
  const repository = {
    identity,
    history,
    commitHistory: true,
    revision: id => enqueue(async () => (await readMetadata(id))?.revision || 0),
    loadRecord (id, options) {
      return enqueue(async () => {
        const record = await read(id)
        if (record) {
          await ownedHistory(id, record.historyGeneration)
            .migrate(record.state, record.updatedAt)
        }
        if (options?.cursor) {
          options.cursor.expectedRevision = record?.revision || 0
          options.cursor.expectedEpoch = await resetEpoch()
        }
        return record
      })
    },
    async load(id = 'default', options) {
      const record = await repository.loadRecord(id, options)
      return record?.state || null
    },
    save (id, state, options) {
      // Public/third-party input retains its defensive call-time snapshot.
      const captured = createRecord(id, state, { at: now() }).state
      // Custom JSON conversion must not introduce unsafe captured fields.
      validateState(captured)
      return persistCaptured(id, captured, options)
    },
    reset (options = {}) {
      if (options.confirmed !== true) {
        return Promise.reject(new Error('Database reset requires confirmation'))
      }
      return enqueue(async () => {
        const epoch = crypto.randomUUID()
        await db.clear()
        historyOwners.clear()
        activeStates.clear()
        await metadata.put('reset', epoch)
        if (options.cursor) {
          options.cursor.expectedRevision = 0
          options.cursor.expectedEpoch = epoch
        }
      })
    },
    remove (id) {
      return enqueue(async () => {
        const store = await currentHistory(id)
        const current = await currentState(id)
        await records.del(workspaceId(id))
        if (current) {
          await operationStore(id, current.baseRevision).clear()
        }
        await store.clear()
        historyOwners.delete(id)
        activeStates.delete(id)
      })
    },
    list () {
      return enqueue(async () => {
        const result = []
        for await (const [id] of records.iterator()) {
          result.push(await read(id))
        }
        return result
      })
    },
    export(id = 'default') {
      return enqueue(async () => {
        const record = await read(id)
        if (!record) throw new Error('Workspace not found')
        const store = historyStore(id, record.historyGeneration)
        await store.migrate(record.state, record.updatedAt)
        return exportRecord(record, await store.exportAll(),
          await store.settings.get())
      })
    },
    import (text, { replace = false, id } = {}) {
      const record = importRecord(text)
      const destination = workspaceId(id || record.id)
      return enqueue(async () => {
        const previous = await currentState(destination)
        const existing = await readMetadata(destination)
        if (existing && !replace) {
          throw new Error(
            'Explicit replacement required for existing workspace',
          )
        }
        const generation = `import-${Date.now()}-${Math.random()
          .toString(16).slice(2)}`
        const staged = historyStore(destination, generation)
        const next = createRecord(destination, record.state, {
          revision: (existing?.revision || 0) + 1, at: now(),
          historyGeneration: generation,
        })
        try {
          if (record.history) await staged.replace(record.history)
          else await staged.migrate(record.state, record.updatedAt)
          const preferences = record.searchSettings ??
            await historyStore(destination, existing?.historyGeneration)
              .settings.get()
          if (preferences) await staged.settings.put(preferences)
          // One atomic key selects the complete staged history and workspace.
          await records.put(destination, next)
        } catch (error) {
          await retire(staged)
          throw error
        }
        historyOwners.set(destination, { generation, store: staged })
        activeStates.set(destination, {
          state: next.state, sequence: 0, baseRevision: next.revision,
          revision: next.revision, updatedAt: next.updatedAt,
          historyGeneration: generation,
        })
        await retire(historyStore(destination, existing?.historyGeneration))
        if (previous)
          await retire(operationStore(destination, previous.baseRevision))
        return next
      })
    },
    async close() {
      if (closed) return queue
      closed = true
      await queue
      await close()
      historyOwners.clear()
      activeStates.clear()
    },
  }
  repository[snapshotWriter] = Object.freeze({
    // A wrapper overriding save is a different owner and must use its method.
    save: repository.save,
    write(id, state, options) {
      createRecordMetadata(id, { at: now() })
      validateState(state, true)
      return persistCaptured(id, state, options)
    },
  })
  return repository
}

export { createRepository }
