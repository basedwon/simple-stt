// packages/daemon/storage/device-key.mjs

import { randomBytes } from 'node:crypto'
import { open, link, unlink, lstat } from 'node:fs/promises'
import path from 'node:path'

async function deviceStorageKey(dir, name, create = true) {
  const file = path.join(dir, '.' + name + '-key-v1')
  const load = async () => {
    const stat = await lstat(file)
    if (!stat.isFile() || stat.isSymbolicLink() ||
        process.platform !== 'win32' && (stat.mode & 0o077))
      throw new Error('Storage key must be a private regular file')
    const handle = await open(file, 'r')
    try {
      const key = await handle.readFile()
      if (key.length !== 32) throw new Error('Invalid storage key')
      return new Uint8Array(key)
    } finally { await handle.close() }
  }
  try { return await load() }
  catch (error) { if (error.code !== 'ENOENT' || !create) throw error }
  const temp = file + '.' + randomBytes(12).toString('hex')
  const key = randomBytes(32)
  try {
    const handle = await open(temp, 'wx', 0o600)
    try { await handle.writeFile(key); await handle.sync() }
    finally { await handle.close() }
    try { await link(temp, file) }
    catch (error) { if (error.code !== 'EEXIST') throw error }
    return await load()
  } finally { key.fill(0); await unlink(temp).catch(() => {}) }
}

export { deviceStorageKey }
