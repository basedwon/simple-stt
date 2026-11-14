// adapters/platform/reader-cache.js

function createReaderCache(maxBytes = 128 * 1024 * 1024, maxEntries = 512) {
  const entries = new Map()
  let bytes = 0
  function remove(key) {
    const old = entries.get(key)
    if (old) bytes -= old.blob.size
    entries.delete(key)
  }
  return {
    key(config, text) {
      return config.apiKey ? null : JSON.stringify([
        config.url, config.payload, text,
      ])
    },
    get(key) {
      const item = entries.get(key)
      if (!item) return null
      entries.delete(key)
      entries.set(key, item)
      return item
    },
    put(key, blob, cacheKey) {
      if (!key || !blob?.size || blob.size > maxBytes) return
      remove(key)
      while (entries.size && (entries.size >= maxEntries ||
          bytes + blob.size > maxBytes))
        remove(entries.keys().next().value)
      entries.set(key, { blob, cacheKey })
      bytes += blob.size
    },
    delete: remove,
    clear() {
      entries.clear()
      bytes = 0
    },
  }
}

export { createReaderCache }
