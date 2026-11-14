// lib/storage/encryption.js

import { gcm } from '@noble/ciphers/aes'

const marker = '~simple-stt-encrypted-migration-v1'
const encoder = new TextEncoder()

function createCipher(key, crypto = globalThis.crypto) {
  if (!(key instanceof Uint8Array) || key.length !== 32 ||
      !crypto?.getRandomValues) throw new Error('Storage key unavailable')
  const context = name => encoder.encode('simple-stt:aes-gcm:v1:' + name)
  return {
    seal(name, plain) {
      const nonce = crypto.getRandomValues(new Uint8Array(12))
      const ciphertext = gcm(key, nonce, context(name)).encrypt(plain)
      return { v: 1, nonce, data: ciphertext }
    },
    open(name, value) {
      if (value?.v !== 1 || !(value.nonce instanceof Uint8Array) ||
          value.nonce.length !== 12 || !(value.data instanceof Uint8Array) ||
          value.data.length < 16) throw new Error('Invalid encrypted record')
      return gcm(key, value.nonce, context(name)).decrypt(value.data)
    },
  }
}

function bytes(value) {
  return value instanceof Uint8Array ? value : new Uint8Array(value)
}

// Use Levelplane's existing MessagePack codec so ArrayBuffer projections
// and all logical record types survive encryption without JSON conversion.
function encryptedDatabase(db, cipher) {
  const codec = db.opts.valueEncoding
  const encode = value => bytes(codec.encode(value))
  const pack = (key, value) => {
    const sealed = cipher.seal('db:' + key, encode(value))
    // MessagePack binary avoids expanding ciphertext to arrays on disk.
    return { v: sealed.v, nonce: sealed.nonce.buffer, data: sealed.data.buffer }
  }
  const unpack = (key, envelope) => {
    if (!envelope?.nonce || !envelope?.data)
      throw new Error('Expected encrypted database value')
    const value = cipher.open('db:' + key, { v: envelope.v,
      nonce: bytes(envelope.nonce), data: bytes(envelope.data) })
    return codec.decode(value)
  }
  const wrapper = (scope, root = false) => {
    const physical = key => scope.client.prefixKey(key, 'utf8')
    return {
      sub(...parts) { return wrapper(scope.sub(...parts)) },
      async get(key) {
        const value = await scope.get(key)
        return value === null ? null : unpack(physical(key), value)
      },
      put: (key, value) => scope.put(key, pack(physical(key), value)),
      del: key => scope.del(key),
      async *iterator(options) {
        for await (const [key, value] of scope.iterator(options)) {
          if (root && key === marker) continue
          yield [key, unpack(physical(key), value)]
        }
      },
      async clear() {
        if (!root) return scope.clear()
        // Keep the migration receipt so reset cannot resurrect legacy data.
        for await (const key of scope.client.keys())
          if (key !== marker) await scope.client.del(key)
      },
      close: () => db.close(),
    }
  }
  return { db: wrapper(db, true), pack, unpack }
}

async function migrateEncrypted(target, source, secure) {
  const receipt = await target.get(marker)
  if (receipt !== null) {
    if (secure.unpack(marker, receipt).complete !== true)
      throw new Error('Invalid encrypted migration receipt')
    return false
  }
  let count = 0
  for await (const [key, value] of source.client.iterator()) {
    if (key === marker) throw new Error('Unexpected legacy migration receipt')
    await target.client.put(key, secure.pack(key, value))
    const confirmed = secure.unpack(key, await target.client.get(key))
    const encode = target.opts.valueEncoding.encode
    const a = bytes(encode(value)), b = bytes(encode(confirmed))
    if (a.length !== b.length || a.some((byte, i) => byte !== b[i]))
      throw new Error('Encrypted migration verification failed')
    count++
  }
  let verifiedCount = 0
  for await (const [key, value] of target.client.iterator()) {
    const old = await source.get(key)
    if (old === null) throw new Error('Unmatched encrypted migration row')
    secure.unpack(key, value)
    verifiedCount++
  }
  if (count !== verifiedCount) throw new Error('Incomplete encrypted migration')
  // Do not delete the previous physical database. A user may still have
  // an old client open. Retire the legacy copy only after explicit review.
  await target.put(marker, secure.pack(marker, { complete: true, count }))
  return count > 0
}

function encryptedJournal(storage, cipher, prefix) {
  const base64 = value => {
    let result = ''
    for (let i = 0; i < value.length; i += 8192)
      result += String.fromCharCode(...value.subarray(i, i + 8192))
    return btoa(result)
  }
  const decode = value => Uint8Array.from(atob(value), ch => ch.charCodeAt(0))
  const seal = (name, value) => {
    const result = cipher.seal('journal:' + name, encoder.encode(value))
    return JSON.stringify({ v: result.v, nonce: base64(result.nonce),
      data: base64(result.data) })
  }
  const open = (name, value) => {
    const parsed = JSON.parse(value)
    if (parsed?.v === 1 && parsed.nonce && parsed.data)
      return new TextDecoder().decode(cipher.open('journal:' + name, { v: parsed.v,
        nonce: decode(parsed.nonce), data: decode(parsed.data) }))
    // Upgrade existing recovery records atomically, without dropping them.
    storage.setItem(name, seal(name, value))
    return value
  }
  const scoped = name => name.startsWith(prefix)
  // Upgrade every existing journal for this database, including other drafts.
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)
    if (key && scoped(key)) open(key, storage.getItem(key))
  }
  return {
    get length() { return storage.length },
    key: index => storage.key(index),
    getItem(name) {
      const value = storage.getItem(name)
      return value === null || !scoped(name) ? value : open(name, value)
    },
    setItem: (name, value) => storage.setItem(name,
      scoped(name) ? seal(name, value) : value),
    removeItem: name => storage.removeItem(name),
  }
}

export { createCipher, encryptedDatabase, migrateEncrypted, encryptedJournal,
  marker }
