// adapters/platform/speech-cache.js

const CACHE_NAME = 'simple-stt-tts-v1'
const MAX_AUDIO_BYTES = 24 * 1024 * 1024
const AUDIO_TYPE = /^(audio\/[\w.+-]+|application\/octet-stream)(;|$)/i
const HASH = /^[a-f0-9]{64}$/

function checkActive(signal) {
  if (signal.aborted)
    throw Object.assign(new Error('Audio cache canceled'), {
      name: 'AbortError',
    })
}

function positiveInteger(value) {
  if (!/^[1-9]\d*$/.test(value || '')) return null
  const number = Number(value)
  return Number.isSafeInteger(number) ? number : null
}

// Optional same-origin binary storage. Each operation owns only its working
// response; audio is never mirrored in memory or kept as a media/Blob URL.
class SpeechCache {
  constructor(opts = {}) {
    this.storage = opts.cacheStorage ?? globalThis.caches
    this.crypto = opts.crypto ?? globalThis.crypto
    this.locks = opts.locks ?? globalThis.navigator?.locks
    this.now = opts.now || (() => Date.now())
    this.maxBytes = opts.maxBytes ?? 32 * 1024 * 1024
    this.maxEntries = opts.maxEntries ?? 64
    this.ttl = opts.ttl ?? 60 * 60 * 1000
    this.timeout = opts.timeout ?? 250
    this.prefix = ''
    try {
      const origin = new URL(opts.origin || globalThis.location?.origin)
      if (['http:', 'https:'].includes(origin.protocol))
        this.prefix = new URL('/__simple-stt__/tts/v1/', origin.origin).href
    } catch {}
    // Locks make the byte/count limit apply across tabs. Without them,
    // synthesis continues normally with no persistent cache.
    this.supported = Boolean(this.prefix &&
      typeof this.storage?.open === 'function' &&
      typeof this.crypto?.subtle?.digest === 'function' &&
      typeof this.locks?.request === 'function')
  }
  attempt(work, signal) {
    if (!this.supported || signal?.aborted) return Promise.resolve(null)
    const controller = new AbortController()
    return new Promise(resolve => {
      let settled = false
      const finish = value => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
        resolve(value)
      }
      const abort = () => {
        controller.abort()
        finish(null)
      }
      // A blocked cache/lock/hash cannot indefinitely delay speech. Late
      // operations keep their lock until they finish, but cannot resume Read.
      const timer = setTimeout(abort, this.timeout)
      signal?.addEventListener('abort', abort, { once: true })
      void Promise.resolve().then(() => {
        checkActive(controller.signal)
        return work(controller.signal)
      }).then(finish, () => finish(null))
      if (signal?.aborted) abort()
    })
  }
  key(config, text, signal) {
    return this.attempt(async own => {
      const payload = { ...config.payload, input: text }
      const fields = Object.keys(payload).sort()
        .map(name => [name, payload[name]])
      const input = new TextEncoder().encode(
        JSON.stringify([config.url, fields]),
      )
      const digest = await this.crypto.subtle.digest('SHA-256', input)
      checkActive(own)
      return Array.from(new Uint8Array(digest), byte =>
        byte.toString(16).padStart(2, '0')).join('')
    }, signal)
  }
  url(key) {
    return HASH.test(key || '') ? this.prefix + key : null
  }
  access(work, signal, wait = true) {
    return this.attempt(own => this.locks.request(CACHE_NAME,
      wait ? { signal: own } : { ifAvailable: true }, async lock => {
        if (!lock) return null
        checkActive(own)
        const cache = await this.storage.open(CACHE_NAME)
        checkActive(own)
        return work(cache, own)
      }), signal)
  }
  async entries(cache, signal) {
    const entries = []
    const now = this.now()
    const requests = await cache.keys()
    checkActive(signal)
    for (let offset = 0; offset < requests.length; offset += 8) {
      const batch = requests.slice(offset, offset + 8)
      const responses = await Promise.all(batch.map(request =>
        cache.match(request)))
      checkActive(signal)
      const invalid = []
      for (let index = 0; index < batch.length; index++) {
        const request = batch[index]
        const response = responses[index]
        const url = typeof request === 'string' ? request : request.url
        const headers = response?.headers
        const size = positiveInteger(headers?.get('content-length'))
        const created = positiveInteger(headers?.get('x-tts-created'))
        const used = positiveInteger(headers?.get('x-tts-used'))
        const type = headers?.get('content-type') || ''
        const key = url.startsWith(this.prefix)
          ? url.slice(this.prefix.length) : ''
        if (!response?.ok || !HASH.test(key) || !size || !created || !used ||
            size > Math.min(this.maxBytes, MAX_AUDIO_BYTES) ||
            created > now || used < created || used > now ||
            now - created >= this.ttl || !AUDIO_TYPE.test(type)) {
          invalid.push(request)
        } else entries.push({ url, size, created, used })
      }
      await Promise.all(invalid.map(request => cache.delete(request)))
      checkActive(signal)
    }
    return entries.sort((left, right) =>
      left.used - right.used || left.created - right.created ||
      left.url.localeCompare(right.url))
  }
  async trim(cache, entries, signal, bytes = 0, count = 0) {
    let total = entries.reduce((sum, entry) => sum + entry.size, bytes)
    while (entries.length &&
        (entries.length + count > this.maxEntries || total > this.maxBytes)) {
      checkActive(signal)
      const entry = entries.shift()
      await cache.delete(entry.url)
      total -= entry.size
    }
    checkActive(signal)
  }
  response(blob, created, used) {
    return new Response(blob, { headers: {
      'content-type': blob.type,
      'content-length': String(blob.size),
      'x-tts-created': String(created),
      'x-tts-used': String(used),
    } })
  }
  get(key, signal) {
    const url = this.url(key)
    if (!url) return Promise.resolve(null)
    return this.access(async (cache, own) => {
      const entries = await this.entries(cache, own)
      await this.trim(cache, entries, own)
      const entry = entries.find(value => value.url === url)
      if (!entry) return null
      const response = await cache.match(url)
      checkActive(own)
      let blob
      try {
        blob = await response.blob()
      } catch {
        checkActive(own)
        await cache.delete(url)
        return null
      }
      checkActive(own)
      const now = this.now()
      if (!blob.size || blob.size !== entry.size ||
          blob.size > Math.min(this.maxBytes, MAX_AUDIO_BYTES) ||
          !AUDIO_TYPE.test(blob.type) || now - entry.created >= this.ttl) {
        await cache.delete(url)
        return null
      }
      try {
        await cache.put(url, this.response(blob, entry.created, now))
      } catch {}
      checkActive(own)
      return blob
    }, signal)
  }
  put(key, blob, signal) {
    const url = this.url(key)
    if (!url || !blob?.size ||
        blob.size > Math.min(this.maxBytes, MAX_AUDIO_BYTES) ||
        !AUDIO_TYPE.test(blob.type)) return Promise.resolve(null)
    const created = this.now()
    // Skip a busy writer instead of queuing additional audio in memory.
    return this.access(async (cache, own) => {
      const entries = await this.entries(cache, own)
      if (entries.some(entry => entry.url === url)) return true
      await this.trim(cache, entries, own, blob.size, 1)
      checkActive(own)
      await cache.put(url, this.response(blob, created, created))
      if (own.aborted) {
        // Cache.put itself cannot be aborted. Retain the lock while removing
        // a canceled late write, before a newer reader can use this key.
        await cache.delete(url)
        return null
      }
      return true
    }, signal, false)
  }
  delete(key) {
    const url = this.url(key)
    if (!url) return Promise.resolve(null)
    // Corruption cleanup must retain its queue position after Read stops.
    // New reads wait behind it or time out to ordinary synthesis. This holds
    // only an opaque key, and cannot repopulate a failed audio entry.
    try {
      return Promise.resolve(this.locks.request(CACHE_NAME, {}, async () => {
        const cache = await this.storage.open(CACHE_NAME)
        return cache.delete(url)
      })).catch(() => null)
    } catch {
      return Promise.resolve(null)
    }
  }
}

function createSpeechCache(opts) {
  const cache = new SpeechCache(opts)
  return cache.supported ? cache : null
}

export { createSpeechCache, SpeechCache }
