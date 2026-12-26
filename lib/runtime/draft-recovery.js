// lib/runtime/draft-recovery.js

// Each document owns its own journal. A competing tab never rewrites it.
// Small edits append a bounded delta; only checkpoints rewrite the draft.
function createDraftRecovery(storage, key, now = Date.now) {
  const prefix = key + ':journal:'
  const client = globalThis.crypto?.randomUUID?.() ||
    Math.random().toString(36).slice(2) + '-' + now()
  let sequence = 0, source = '', text = '', active = '', base = ''
  let deltas = [], failure = false
  const contexts = new Map()
  let context = '', pageId = ''
  const current = () => ({ source, text, active, base, deltas, failure, pageId })
  function useContext(key) {
    if (context === key) return
    contexts.set(context, current())
    context = key
    const saved = contexts.get(key) || {}
    source = saved.source || ''
    pageId = saved.pageId || ''
    text = saved.text || ''
    active = saved.active || ''
    base = saved.base || ''
    deltas = saved.deltas || []
    failure = saved.failure || false
  }
  function enterDraft(next, id, value) {
    useContext(next + ':' + id)
    pageId = id
    enter(next, value)
  }
  function captureDraft(next, id, value) {
    const prior = context
    useContext(next + ':' + id)
    pageId = id
    if (source !== next) enter(next, value)
    else capture(value)
    const ok = !failure
    useContext(prior)
    return ok
  }
  function read(name, fallback) {
    try { return JSON.parse(storage?.getItem(name) || 'null') ?? fallback }
    catch { failure = true; return fallback }
  }
  function write(name, value) {
    try {
      if (!storage?.setItem) throw new Error('Recovery storage unavailable')
      storage.setItem(name, JSON.stringify(value))
      return true
    } catch { failure = true; return false }
  }
  function keys() {
    if (typeof storage?.key === 'function') {
      return Array.from({ length: storage.length }, (_, i) => storage.key(i))
        .filter(name => name?.startsWith(prefix) && name.endsWith(':base'))
    }
    // Minimal storage adapters in SDK consumers may omit enumeration.
    return read(key + ':index', [])
  }
  function remember(name) {
    if (typeof storage?.key === 'function') return true
    const names = read(key + ':index', [])
    return names.includes(name) || write(key + ':index', [...names, name])
  }
  function checkpoint(value) {
    const nextBase = client + ':' + ++sequence
    if (!write(active + ':base', { text: value, at: now(),
      source, ...(pageId ? { pageId } : {}), generation: nextBase })) return false
    if (!remember(active + ':base')) return false
    base = nextBase
    deltas = []
    return true
  }
  function newJournal(value, opening = false) {
    active = prefix + client + ':' + ++sequence
    failure = false
    base = ''
    deltas = []
    // An unchanged reopen needs no duplicate. Never borrow another tab's
    // writable key. The first edit checkpoints under our own fresh key.
    if (opening && keys().some(name => {
      const item = journal(name)
      return item?.source === source && (item.pageId || '') === pageId &&
        item.text === value
    })) return !failure
    return checkpoint(value)
  }
  function enter(next, loaded) {
    const value = String(loaded || '')
    if (source === next && text === value && !failure) return
    if (active && !failure && source === next && value.startsWith(text)) {
      capture(value)
      return
    }
    source = next
    text = value
    newJournal(value, true)
  }
  function capture(value) {
    const next = String(value || '')
    if (!source || next === text && !failure) return !failure
    const prior = text
    text = next
    const retry = failure
    failure = false
    if (retry || !base || deltas.length >= 16 || !next)
      return checkpoint(next)
    let start = 0, end = 0
    while (start < prior.length && start < next.length &&
        prior[start] === next[start]) start++
    while (end < prior.length - start && end < next.length - start &&
        prior[prior.length - end - 1] === next[next.length - end - 1]) end++
    const delta = [start, prior.length - start - end,
      next.slice(start, next.length - end)]
    const pending = [...deltas, delta]
    if (JSON.stringify(pending).length > Math.max(4096, next.length / 2))
      return checkpoint(next)
    if (!write(active + ':delta', { generation: base, at: now(),
      edits: pending })) return false
    deltas = pending
    return true
  }
  function journal(name) {
    const entry = read(name, null)
    if (!entry || typeof entry.text !== 'string') return null
    const delta = read(name.slice(0, -5) + ':delta', null)
    if (delta?.generation !== entry.generation) return entry
    let value = entry.text
    for (const [start, count, insert] of delta.edits || [])
      value = value.slice(0, start) + insert + value.slice(start + count)
    return { ...entry, text: value, at: delta.at }
  }
  function entries() {
    const result = Object.entries(read(key, {}))
      .filter(([, item]) => typeof item?.text === 'string')
    for (const name of keys()) {
      const item = journal(name)
      if (item) result.push([name, item])
    }
    return result
  }
  function list(exclude = []) {
    const currentNames = new Set([active + ':base'])
    const seen = new Set([text, ...exclude])
    return entries().filter(([id, item]) => !currentNames.has(id) &&
      item.text.trim()).sort((a, b) => b[1].at - a[1].at)
      .filter(([, item]) => {
        if (seen.has(item.text)) return false
        seen.add(item.text)
        return true
      }).map(([id, item]) => ({ id, text: item.text, at: item.at,
        source: item.source || id }))
  }
  // New journals carry exact page identity. Older journals can be matched
  // only by source and complete text, and only if no surviving page has it.
  function purgeDrafts(owner, ids, legacyTexts = []) {
    return remove(owner, new Set(ids), new Set(legacyTexts))
  }
  function remove(owner, selected, legacy) {
    const matches = (item, id) => (item?.source || id) === owner &&
      (!selected || (item.pageId ? selected.has(item.pageId) :
        legacy.has(item.text)))
    const removed = new Set()
    for (const name of keys()) {
      if (!matches(journal(name))) continue
      const delta = name.slice(0, -5) + ':delta'
      try {
        if (storage?.removeItem) {
          storage.removeItem(name)
          storage.removeItem(delta)
        } else if (!(write(name, null) && write(delta, null))) continue
        removed.add(name)
      } catch { failure = true }
    }
    if (removed.size && typeof storage?.key !== 'function')
      write(key + ':index', keys().filter(name => !removed.has(name)))
    const old = read(key, {})
    const retained = Object.fromEntries(Object.entries(old).filter(([id, item]) =>
      !matches(item, id)))
    if (Object.keys(retained).length !== Object.keys(old).length)
      write(key, retained)
    for (const [name, saved] of contexts)
      if (saved.source === owner && (!selected || selected.has(saved.pageId)))
        contexts.delete(name)
    return !failure
  }
  function restore(id) {
    const item = entries().find(([name]) => name === id)?.[1]
    if (!item?.text?.trim()) throw new Error('Recovery draft unavailable')
    if (text.trim() && text !== item.text) newJournal(text)
    // The next capture must use a new journal so the displaced text survives.
    active = prefix + client + ':' + ++sequence
    checkpoint(item.text)
    text = item.text
    return item.text
  }
  return {
    enter, capture, enterDraft, captureDraft, list, restore, purgeDrafts,
    get available() { return !failure &&
      [...contexts].every(([id, saved]) => id === context || !saved.failure) },
    clear(owner = source) {
      if (!owner) return false
      if (owner === source) {
        text = ''
        base = ''
        deltas = []
        failure = false
        active = prefix + client + ':' + ++sequence
      }
      return remove(owner)
    },
  }
}

export { createDraftRecovery }
