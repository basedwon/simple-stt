// adapters/storage/levelplane-browser.js

import Levelplane from 'levelplane/browser'
import { browserStorageKey } from './browser-key.js'
import { createCipher, encryptedDatabase, migrateEncrypted, marker } from
  '../../lib/storage/encryption.js'
import { createRepository } from '../../lib/storage/repository.js'

const locks = new Map()

function browserLock(name, work) {
  if (globalThis.navigator?.locks?.request)
    return globalThis.navigator.locks.request('simple-stt:' + name, work)
  // Same-realm fallback for non-browser adapters and older engines.
  const tail = locks.get(name) || Promise.resolve()
  const next = tail.catch(() => {}).then(work)
  locks.set(name, next)
  return next.finally(() => {
    if (locks.get(name) === next) locks.delete(name)
  })
}

async function openBrowserRepository({ name = 'simple-stt-v2',
  encrypted = true } = {}) {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(name)) {
    throw new Error('Invalid browser database name')
  }
  return browserLock(name, async () => {
    const open = name => Levelplane.init({ name, location: name })
    if (!encrypted) return createRepository({ db: await open(name),
      identity: 'browser:' + name, withLock: work => browserLock(name, work) })
    const target = await open(name + '-encrypted-v1')
    try {
      const receipt = await target.get(marker)
      let empty = true
      for await (const unused of target.client.keys({ limit: 1 })) {
        empty = false
        break
      }
      const key = await browserStorageKey(name, globalThis, receipt === null && empty)
      const secure = encryptedDatabase(target, createCipher(key))
      if (receipt === null) {
        const legacy = await open(name)
        try { await migrateEncrypted(target, legacy, secure) }
        finally { await legacy.close() }
      } else await migrateEncrypted(target, null, secure)
      return createRepository({ db: secure.db,
        identity: 'browser:' + name, withLock: work => browserLock(name, work) })
    } catch (error) {
      await target.close()
      throw error
    }
  })
}

export { openBrowserRepository }
