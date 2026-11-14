// adapters/storage/memory.js

import { createRepository } from '../../lib/storage/repository.js'

// Explicit volatile fallback: never described as durable browser storage.
function createMemoryRepository() {
  const spaces = new Map()
  function space(parts = []) {
    const name = JSON.stringify(parts)
    if (!spaces.has(name)) spaces.set(name, new Map())
    const records = spaces.get(name)
    return {
      sub(...children) {
        return space([...parts, ...children])
      },
      async get(key) {
        return records.has(key) ? structuredClone(records.get(key)) : null
      },
      async put(key, value) {
        records.set(key, structuredClone(value))
      },
      async del(key) {
        records.delete(key)
      },
      async clear() {
        for (const [key, values] of spaces) {
          const path = JSON.parse(key)
          if (parts.every((part, index) => path[index] === part)) values.clear()
        }
      },
      async values() {
        return [...records.values()].map(value => structuredClone(value))
      },
      async *iterator() {
        for (const [key, value] of [...records.entries()].sort()) {
          yield [key, structuredClone(value)]
        }
      },
    }
  }
  const db = space()
  db.close = async () => spaces.clear()
  return createRepository({ db, identity: 'volatile:unsaved' })
}

export { createMemoryRepository }
