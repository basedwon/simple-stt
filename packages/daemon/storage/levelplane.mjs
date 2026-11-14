// packages/daemon/storage/levelplane.mjs

import Levelplane from 'levelplane'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { deviceStorageKey } from './device-key.mjs'
import { createCipher, encryptedDatabase, migrateEncrypted, marker } from
  '../../../lib/storage/encryption.js'
import { createRepository } from '../../../lib/storage/repository.js'

async function openRepository(options = {}) {
  const { dir, name = 'workspaces', encrypted = true } = options
  if (!dir || !path.isAbsolute(dir))
    throw new Error('Node storage requires an explicit absolute directory')
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(name))
    throw new Error('Invalid database name')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const open = name => Levelplane.init({ dir, name })
  const identity = 'host:' + path.join(dir, name)
  if (!encrypted) return createRepository({ db: await open(name), identity })
  const target = await open(name + '-encrypted-v1')
  try {
    const receipt = await target.get(marker)
    let empty = true
    for await (const unused of target.client.keys({ limit: 1 })) {
      empty = false
      break
    }
    const key = await deviceStorageKey(dir, name, receipt === null && empty)
    const secure = encryptedDatabase(target, createCipher(key))
    if (receipt === null) {
      const legacy = await open(name)
      try { await migrateEncrypted(target, legacy, secure) }
      finally { await legacy.close() }
    } else await migrateEncrypted(target, null, secure)
    return createRepository({ db: secure.db, identity })
  } catch (error) {
    await target.close()
    throw error
  }
}

export { openRepository }
