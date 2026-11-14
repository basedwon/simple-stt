// lib/search/history-search.js

import { chunkText, matchLexical, rankHybrid } from './text.js'
import { createSearchWorker } from './worker-client.js'
import {
  defaultSearchSettings, normalizeSearchSettings,
} from './settings.js'

// Browser scheduler yielding is not subject to the long background-tab
// timer delays that would defer every saved History embedding chunk.
const pause = () => typeof globalThis.scheduler?.yield === 'function'
  ? globalThis.scheduler.yield()
  : new Promise(resolve => setTimeout(resolve, 0))
const clock = () => globalThis.performance?.now() ?? Date.now()

function identityKey(identity) {
  const fields = ['modelId', 'encoderId', 'assetRevision', 'dimensions',
    'normalization', 'profile', 'revision', 'role', 'sourceModelId', 'spaceId']
  if (!identity || fields.some(key => identity[key] === undefined)) return null
  return JSON.stringify(fields.map(key => identity[key]))
}

function usableVector(result) {
  const vector = result?.vector
  return result?.coverage?.status !== 'unsupported' && vector?.length === 256 &&
    Array.from(vector).every(Number.isFinite) &&
    Array.from(vector).some(value => value !== 0)
}

// Emlet 0.1.4 throws in its word-vector mean for some Unicode letters.
function unsupportedInput(error, text) {
  return /[^\x00-\x7f]/.test(text) &&
    /Cannot read properties of undefined \(reading 'length'\)/.test(
      error?.message || '')
}

function normalizeInput(text) {
  const replacements = { 'ß': 'ss', 'ẞ': 'SS', 'ø': 'o', 'Ø': 'O',
    'ı': 'i', 'æ': 'ae', 'Æ': 'AE', 'œ': 'oe', 'Œ': 'OE', 'ł': 'l',
    'Ł': 'L', 'đ': 'd', 'Đ': 'D' }
  return text.normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/[ßẞøØıæÆœŒłŁđĐ]/g, char => replacements[char])
    .replace(/[^\x00-\x7f]/gu, ' ')
}

function validatedProjection(record, projection, identity) {
  if (projection?.revision !== record.revision ||
      projection?.chunker !== 'boundary-2048-v1' ||
      identityKey(projection?.identity) !== identityKey(identity) ||
      !Array.isArray(projection.chunks)) return null
  const expected = chunkText(record, { maxChars: 2048 })
    .filter(chunk => chunk.text.trim())
  const byId = new Map(expected.map(chunk => [chunk.id, chunk]))
  const saved = new Map()
  for (const chunk of projection.chunks) {
    const source = byId.get(chunk?.id)
    if (!source || chunk.sourceId !== record.id ||
        chunk.revision !== record.revision ||
        chunk.offset !== source.offset || chunk.end !== source.end ||
        identityKey(chunk.identity) !== identityKey(identity) ||
        typeof chunk.coverage?.status !== 'string') continue
    if (chunk.vector === null
      ? chunk.coverage.status !== 'unsupported' : !usableVector(chunk)) continue
    saved.set(chunk.id, chunk)
  }
  return { expected, saved, complete: Boolean(projection.complete === true &&
    saved.size === expected.length && saved.size === projection.chunks.length) }
}

class HistorySearch {
  constructor(options) {
    this.getStore = options.getStore
    this.createWorker = options.createWorker || createSearchWorker
    // Headless SDK consumers may guard browser globals with throwing getters.
    const worker = Object.getOwnPropertyDescriptor(globalThis, 'Worker')
    // Chrome MV3 forbids the published Emlet package's Function constructor.
    // Keep all originals and lexical browsing, but never start that worker.
    this.semanticAvailable = options.semanticEnabled !== false
    this.canAutoLoad = this.semanticAvailable && Boolean(options.createWorker ||
      typeof worker?.value === 'function')
    this.pendingIds = new Set()
    this.inFlightIds = new Set()
    this.preferences = { ...defaultSearchSettings }
    this.listeners = new Set()
    this.worker = null
    this.identity = null
    this.loading = null
    this.indexing = null
    this.settling = Promise.resolve()
    this.dirty = false
    this.epoch = 0
    this.queryEpoch = 0
    this.searchRequest = 0
    this.browseCache = new Map()
    this.disposed = false
    this.value = { state: 'idle', indexed: 0, total: 0,
      unsupported: 0, partial: 0, modelIdentity: null,
      semanticAvailable: this.semanticAvailable,
      storageUnavailable: !this.getStore() }
    this.settingsLoading = null
  }
  get settingsReady() {
    this.settingsLoading ||= this.readSettings()
    return this.settingsLoading
  }
  get status() {
    return structuredClone(this.value)
  }
  get settings() {
    return { ...this.preferences }
  }
  async readSettings() {
    try {
      const saved = await this.getStore()?.settings?.get()
      this.preferences = normalizeSearchSettings(saved)
      this.publish({ settingsRevision: (this.value.settingsRevision || 0) + 1 })
    } catch (error) {
      this.publish({ settingsError: error.message })
    }
    return this.settings
  }
  async configure(patch) {
    await this.settingsReady
    const settings = normalizeSearchSettings({
      ...this.preferences, ...patch,
    }, { strict: true })
    const store = this.getStore()
    if (!store?.settings) throw new Error('Search settings storage unavailable')
    await store.settings.put(settings)
    this.browseCache.clear()
    this.preferences = settings
    this.publish({ settingsRevision: (this.value.settingsRevision || 0) + 1 })
    return this.settings
  }
  publish(patch) {
    Object.assign(this.value, patch)
    for (const listener of this.listeners) listener(this.status)
  }
  subscribe(listener) {
    this.listeners.add(listener)
    listener(this.status)
    return () => this.listeners.delete(listener)
  }
  getWorker() {
    if (!this.semanticAvailable) throw new Error(
      'Semantic indexing requires a CSP-compatible Emlet build')
    if (this.disposed) throw new Error('History search is disposed')
    this.worker ||= this.createWorker()
    return this.worker
  }
  async encode(text) {
    const worker = this.getWorker()
    try { return await worker.encode(text) }
    catch (error) {
      if (!unsupportedInput(error, text)) throw error
      const normalized = normalizeInput(text)
      const warnings = ['unsupported-character-normalization']
      if (normalized.trim() && normalized.length <= 4096) {
        const result = await worker.encode(normalized)
        if (usableVector(result)) return { ...result, coverage: {
          ...result.coverage, status: 'partial',
          warnings: [...(result.coverage?.warnings || []), ...warnings],
        } }
        if (result?.coverage?.status !== 'unsupported')
          throw new Error('Invalid normalized History embedding')
      }
      return { vector: null, coverage: { status: 'unsupported', warnings } }
    }
  }
  async loadModel(options) {
    if (!this.semanticAvailable) throw new Error(
      'Semantic indexing requires a CSP-compatible Emlet build')
    if (this.identity) return this.status
    if (this.loading) return this.loading
    const epoch = this.epoch
    const started = clock()
    this.workerUnavailable = false
    this.publish({ state: 'loading', error: '' })
    this.loading = (async () => {
      try {
        const identity = await this.getWorker().load(options)
        if (epoch !== this.epoch) return this.status
        if (!identityKey(identity) || identity.role !== 'query' ||
            identity.dimensions !== 256) throw new Error('Invalid model identity')
        this.identity = identity
        this.publish({ modelIdentity: identity, loadMs: clock() - started })
        return this.status
      } catch (error) {
        if (epoch === this.epoch) {
          this.worker?.dispose()
          this.worker = null
          this.workerUnavailable = true
          this.publish({ state: 'unavailable', error: error.message,
            indexActive: false })
        }
        throw error
      } finally {
        if (epoch === this.epoch) this.loading = null
      }
    })()
    return this.loading
  }
  unloadModel() {
    const pending = this.indexing
    this.epoch += 1
    this.queryEpoch += 1
    this.worker?.dispose()
    this.worker = null
    this.identity = null
    this.loading = null
    this.indexing = null
    this.pendingIds.clear()
    this.inFlightIds.clear()
    this.publish({ state: 'idle', modelIdentity: null, error: '',
      indexActive: false })
    this.settling = Promise.allSettled([this.settling, pending]).then(() => {})
    return this.settling
  }
  reset() {
    this.browseCache.clear()
    this.unloadModel()
    this.workerUnavailable = false
    this.publish({ indexed: 0, total: 0, unsupported: 0, partial: 0,
      chunks: 0, vectors: 0, vectorBytes: 0, indexingMs: 0,
      queryMs: 0, loadMs: 0 })
    this.preferences = { ...defaultSearchSettings }
    this.settingsLoading = null
    this.changed()
  }
  changed({ storageChanged = false } = {}) {
    if (storageChanged) {
      this.unloadModel()
      this.settingsLoading = null
      this.preferences = { ...defaultSearchSettings }
    }
    this.browseCache.clear()
    this.queryEpoch += 1
    this.publish({ sourceRevision: this.queryEpoch,
      storageUnavailable: !this.getStore() })
  }
  saved(ids) {
    if (this.disposed || !Array.isArray(ids) || !ids.length) return
    this.changed()
    if (!this.canAutoLoad) return
    for (const id of ids) {
      if (typeof id === 'string' && id) this.pendingIds.add(id)
    }
    this.scheduleIndex()
  }
  scheduleIndex() {
    if (this.disposed || !this.canAutoLoad || this.indexing ||
        !this.pendingIds.size) return
    const epoch = this.epoch
    let inFlight = []
    let failed = false
    const started = clock()
    const counts = { indexed: 0, total: this.pendingIds.size,
      unsupported: 0, partial: 0, chunks: 0, vectors: 0, vectorBytes: 0,
      indexingMs: 0 }
    this.publish({ ...counts, state: 'indexing', error: '', indexActive: true })
    this.indexing = (async () => {
      await pause()
      while (epoch === this.epoch && !this.disposed &&
          this.pendingIds.size) {
        const ids = [...this.pendingIds].slice(0, 32)
        inFlight = ids
        this.inFlightIds = new Set(ids)
        for (const id of ids) this.pendingIds.delete(id)
        const store = this.getStore()
        if (!store) {
          for (const id of ids) this.pendingIds.add(id)
          throw new Error('History storage unavailable for indexing')
        }
        const records = []
        for (const id of ids) {
          const record = await store.get(id)
          if (record?.kind === 'sent' && !record.deleted &&
              (!record.outcome || record.outcome === 'delivered')) {
            records.push(record)
          }
        }
        if (epoch !== this.epoch || this.disposed) return
        counts.total = counts.indexed + records.length + this.pendingIds.size
        this.publish(counts)
        if (!records.length) {
          inFlight = []
          this.inFlightIds.clear()
          continue
        }
        await this.loadModel()
        if (epoch !== this.epoch || this.disposed) return
        this.publish({ state: 'indexing', ...counts })
        await this.index(epoch, records, store, counts, started)
        inFlight = []
        this.inFlightIds.clear()
      }
      if (epoch === this.epoch && !this.disposed)
        this.publish({ state: 'ready', indexActive: false, ...counts })
    })().catch(error => {
      if (epoch === this.epoch && !this.disposed) {
        failed = true
        for (const id of inFlight) this.pendingIds.add(id)
        this.publish({ state: 'unavailable', error: error.message,
          indexActive: false })
      }
    }).finally(() => {
      if (epoch !== this.epoch || this.disposed) return
      this.indexing = null
      this.inFlightIds.clear()
      if (!failed && this.pendingIds.size) this.scheduleIndex()
    })
  }
  async index(epoch, records, store, counts, started) {
    for (const [index, record] of records.entries()) {
      if (epoch !== this.epoch || this.disposed) return
      let projection = await store.projection.get(record.id)
      if (epoch !== this.epoch || this.disposed) return
      const compatible = validatedProjection(record, projection, this.identity)
      if (!compatible?.complete) {
        const chunks = []
        const saved = compatible?.saved || new Map()
        for (const chunk of compatible?.expected ||
          chunkText(record, { maxChars: 2048 })) {
          if (epoch !== this.epoch) return
          if (!chunk.text.trim()) continue
          if (saved.has(chunk.id)) {
            chunks.push(saved.get(chunk.id))
            continue
          }
          const result = await this.encode(chunk.text)
          if (epoch !== this.epoch || this.disposed) return
          if (!usableVector(result) &&
              result?.coverage?.status !== 'unsupported')
            throw new Error('Invalid History embedding')
          chunks.push({
            id: chunk.id, sourceId: record.id, revision: record.revision,
            offset: chunk.offset, end: chunk.end,
            identity: this.identity, coverage: result.coverage,
            vector: usableVector(result)
              ? Float32Array.from(result.vector) : null,
          })
          // Checkpoint bounded batches, including the first chunk. Resume can
          // reuse only chunks of this exact source/encoder/chunker identity.
          if (chunks.length === 1 || chunks.length % 8 === 0) {
            await store.projection.put(record.id, {
              revision: record.revision, identity: this.identity,
              chunker: 'boundary-2048-v1', complete: false, chunks,
            }, record.text)
          }
          await pause()
        }
        if (epoch !== this.epoch || this.disposed) return
        projection = { revision: record.revision, identity: this.identity,
          chunker: 'boundary-2048-v1', complete: true, chunks }
        await store.projection.put(record.id, projection, record.text)
      }
      counts.indexed += 1
      counts.total = counts.indexed + records.length - index - 1 +
        this.pendingIds.size
      counts.unsupported += projection.chunks.filter(item => !item.vector).length
      counts.partial += projection.chunks.filter(item =>
        item.coverage?.status === 'partial').length
      counts.chunks += projection.chunks.length
      counts.vectors += projection.chunks.filter(item => item.vector).length
      counts.vectorBytes += projection.chunks.reduce((bytes, chunk) =>
        bytes + (chunk.vector ? chunk.vector.length * 4 : 0), 0)
      counts.indexingMs = clock() - started
      this.publish(counts)
      await pause()
    }
  }
  cancel() {
    this.searchRequest += 1
  }
  browseKey(query, options = {}) {
    if (String(query || '').trim() || this.disposed) return null
    const limit = Math.min(500, Math.max(1, options.limit || 80))
    const offset = Math.max(0, Math.floor(options.offset || 0))
    return [this.queryEpoch, limit, offset].join(':')
  }
  peek(query, options = {}) {
    const key = this.browseKey(query, options)
    const cached = key && this.browseCache.get(key)
    return cached ? structuredClone(cached) : null
  }
  async search(query, options = {}) {
    const request = ++this.searchRequest
    const started = clock()
    await this.settingsReady
    options = { ...this.preferences, ...options }
    const browseKey = this.browseKey(query, options)
    const cached = browseKey && this.peek(query, options)
    if (cached) return cached
    const text = String(query || '').trim()
    const mode = options.mode
    if (text && mode !== 'lexical' && this.canAutoLoad &&
        !this.identity && (!this.workerUnavailable || options.repairMissing)) {
      try { await this.loadModel() } catch (_) { /* lexical remains usable */ }
    }
    const epoch = this.queryEpoch
    const canceled = () => request !== this.searchRequest ||
      epoch !== this.queryEpoch || this.disposed
    const canceledResult = () => ({ items: [], total: 0,
      status: this.status, canceled: true })
    if (canceled()) return canceledResult()
    const store = this.getStore()
    if (!store) return { items: [], total: 0, status: this.status }
    // Explicit lexical queries use the same matcher directly and never wait
    // for semantic model work. Scans still yield between bounded row batches.
    if (this.canAutoLoad && text && mode !== 'lexical' && !this.worker &&
        !this.workerUnavailable && typeof globalThis.Worker === 'function') {
      try { this.getWorker() } catch { this.workerUnavailable = true }
    }
    const limit = Math.min(500, Math.max(1, options.limit || 80))
    const offset = Math.max(0, Math.floor(options.offset || 0))
    const weight = Math.min(1, Math.max(0,
      Number(options.semanticWeight ?? defaultSearchSettings.semanticWeight)))
    const minimum = Math.min(1, Math.max(0,
      Number(options.minSemanticScore ?? defaultSearchSettings.minSemanticScore)))
    const semantic = Boolean(text && mode !== 'lexical' && this.identity)
    let queryResult
    if (semantic) {
      // Queries too long for Emlet remain lexical, never silently truncated.
      if (text.length <= 4096) {
        try { queryResult = await this.encode(text) }
        catch (error) {
          if (canceled()) return canceledResult()
          return this.workerFallback(query, options, error)
        }
      }
    }
    const queryVector = usableVector(queryResult) ? queryResult.vector : null
    const rows = []
    let total = 0
    let stale = 0
    const missing = []
    let semanticRecords = 0
    let visited = 0
    for await (const record of store.scan({ kind: 'sent' })) {
      if (++visited % 32 === 0) await pause()
      if (canceled()) return canceledResult()
      let chunks = []
      if (queryVector) {
        const projection = await store.projection.get(record.id)
        const compatible = validatedProjection(record, projection, this.identity)
        if (compatible) {
          chunks = [...compatible.saved.values()].filter(chunk => chunk.vector)
            .map(chunk => ({ ...chunk,
              text: record.text.slice(chunk.offset, chunk.end) }))
        }
        if (!compatible?.complete) {
          stale += 1
          if (options.repairMissing && !this.inFlightIds.has(record.id) &&
              (!record.outcome || record.outcome === 'delivered'))
            missing.push(record.id)
        }
        if (chunks.length) semanticRecords += 1
      }
      let evidence
      const value = { record, chunks, query: text, queryVector,
        // Select the strongest semantic passage independently of word matches.
        // Apply the user's ranking balance only once, at record level.
        semanticWeight: 1,
        fuzzy: Boolean(options.fuzzy) }
      if (text && mode !== 'lexical' && this.worker) {
        try { evidence = await this.worker.rank(value) }
        catch (error) {
          if (canceled()) return canceledResult()
          return this.workerFallback(query, options, error)
        }
      } else evidence = {
        lexical: matchLexical(record.text, text, { fuzzy: options.fuzzy }),
        ranked: queryVector ? rankHybrid(chunks, text, value)[0] : null,
      }
      const { lexical, ranked } = evidence
      const hasSemantic = Number.isFinite(ranked?.semanticScore) &&
        ranked.semanticScore > 0 && ranked.semanticScore >= minimum
      // Pure lexical fallback is also used for missing/incompatible records.
      if (text && !lexical && !hasSemantic) continue
      if (mode === 'semantic' && queryVector && !hasSemantic) continue
      let score = lexical?.score || 0
      if (queryVector && mode !== 'lexical') {
        // Raw cosine stays visible and determines admission. Stretch only
        // the admitted interval for hybrid ranking, so small differences
        // above a high floor do not drown out strong word matches.
        const meaning = hasSemantic ? minimum === 1 ? 1 :
          (ranked.semanticScore - minimum) / (1 - minimum) : 0
        score = mode === 'semantic' ? ranked?.semanticScore || 0 :
          (1 - weight) * (lexical?.relevance || 0) + weight * meaning
        if (mode === 'hybrid' && ((!lexical &&
            (!hasSemantic || weight === 0)) ||
            (weight === 1 && !hasSemantic))) continue
      }
      const passage = ranked && hasSemantic &&
        (!lexical || mode === 'semantic') ? {
          excerpt: ranked.excerpt,
          excerptStart: ranked.chunk.offset + ranked.excerptStart,
          excerptEnd: ranked.chunk.offset + ranked.excerptEnd,
        } : lexical || { excerpt: record.text.slice(0, 240), excerptStart: 0 }
      // Keep ranking metadata, not entire original texts, while scanning.
      // Only the requested result page is joined to full live originals.
      const { text: _text, ...metadata } = record
      rows.push({ ...metadata, ...passage, score,
        semanticScore: ranked?.semanticScore ?? null,
        coverage: ranked?.chunk?.coverage || null })
      total += 1
      rows.sort((a, b) => text ? b.score - a.score ||
        b.at.localeCompare(a.at) : b.at.localeCompare(a.at))
      if (rows.length > offset + limit) rows.pop()
    }
    // Join again: a delete/update/import while scanning cannot leak stale text.
    const items = []
    for (const row of rows.slice(offset, offset + limit)) {
      const current = await this.getStore()?.get(row.id)
      if (current && !current.deleted && current.revision === row.revision)
        items.push({ ...current, ...row })
    }
    if (canceled()) return canceledResult()
    if (missing.length && this.canAutoLoad) {
      for (const id of missing) this.pendingIds.add(id)
      this.scheduleIndex()
    }
    const result = { items, total, status: { ...this.status,
      repairPending: Boolean(missing.length && this.indexing),
      queryMs: clock() - started,
      fallback: mode !== 'lexical' && !queryVector,
      queryMode: mode === 'hybrid' && weight === 0 ? 'lexical' : mode,
      semanticRecords,
      queryCoverage: queryResult?.coverage || null, stale } }
    if (browseKey) {
      if (this.browseCache.size >= 5)
        this.browseCache.delete(this.browseCache.keys().next().value)
      this.browseCache.set(browseKey, structuredClone(result))
    }
    return result
  }
  async workerFallback(query, options, error) {
    this.unloadModel()
    this.workerUnavailable = true
    this.publish({ state: 'unavailable', modelIdentity: null,
      error: error?.message || 'History search worker failed' })
    const result = await this.search(query, { ...options, mode: 'lexical' })
    return { ...result, status: { ...result.status, fallback: true } }
  }
  async update(id, text) {
    const result = await this.getStore()?.update(id, text)
    if (result?.kind === 'sent' && !result.deleted &&
        (!result.outcome || result.outcome === 'delivered')) this.saved([id])
    else this.changed()
    return result
  }
  async remove(id) {
    const result = await this.getStore()?.remove(id)
    this.changed([id])
    return result
  }
  dispose() {
    this.browseCache.clear()
    this.disposed = true
    this.unloadModel()
    this.listeners.clear()
  }
}

function createHistorySearch(options) {
  return new HistorySearch(options)
}

export { createHistorySearch, identityKey, usableVector }
