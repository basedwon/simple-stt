// adapters/storage/browser-key.js

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function complete(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = resolve
    transaction.onabort = () => reject(transaction.error)
    transaction.onerror = () => reject(transaction.error)
  })
}

async function browserStorageKey(name, scope = globalThis, create = true) {
  const { crypto, indexedDB } = scope
  if (!crypto?.subtle || !indexedDB)
    throw new Error('Secure browser key storage unavailable')
  const request = indexedDB.open('simple-stt-device-keys-v1', 1)
  request.onupgradeneeded = () => request.result.createObjectStore('keys')
  const db = await requestResult(request)
  const get = () => requestResult(db.transaction('keys')
    .objectStore('keys').get(name))
  const aad = new TextEncoder().encode('simple-stt-storage-key-v1:' + name)
  try {
    let record = await get()
    if (!record) {
      if (!create) throw new Error('Existing storage key is missing')
      const wrappingKey = await crypto.subtle.generateKey(
        { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
      const nonce = crypto.getRandomValues(new Uint8Array(12))
      const key = crypto.getRandomValues(new Uint8Array(32))
      try {
        const wrapped = await crypto.subtle.encrypt({
          name: 'AES-GCM', iv: nonce, additionalData: aad,
        }, wrappingKey, key)
        const candidate = { wrappingKey, nonce, wrapped }
        const tx = db.transaction('keys', 'readwrite')
        const done = complete(tx)
        tx.objectStore('keys').add(candidate, name)
        try { await done } catch (error) {
          // Another document may have created the same key concurrently.
          record = await get()
          if (!record) throw error
        }
        record ||= candidate
      } finally { key.fill(0) }
    }
    const key = await crypto.subtle.decrypt({
      name: 'AES-GCM', iv: record.nonce, additionalData: aad,
    }, record.wrappingKey, record.wrapped)
    return new Uint8Array(key)
  } finally { db.close() }
}

export { browserStorageKey }
