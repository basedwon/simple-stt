// adapters/recognition/whistle/cache.js

import { assetPath, cacheName, modelFiles } from './model-manifest.js'

function error(code, message) {
  const value = new Error(message)
  value.code = code
  return value
}

function hex(bytes) {
  return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

async function readVerified(response, file, crypto, onProgress) {
  if (!response?.ok) {
    const status = Number(response?.status || 0)
    const retryable = !status || status >= 500 ||
      [408, 425, 429].includes(status)
    throw error(retryable ? 'ASSET_NETWORK' : 'ASSET_UNAVAILABLE',
      `${file.name}: verified local asset endpoint unavailable`)
  }
  const length = response.headers.get('content-length')
  const encoding = (response.headers.get('content-encoding') || '')
    .trim().toLowerCase()
  // Fetch decodes compressed responses, but Content-Length describes the
  // encoded transfer. Always verify the bounded decoded stream and hash.
  if ((!encoding || encoding === 'identity') &&
      length !== null && length !== String(file.bytes)) {
    throw error('MODEL_CHECKSUM', `${file.name}: size mismatch`)
  }
  const reader = response.body?.getReader()
  if (!reader) {
    throw error('ASSET_UNAVAILABLE',
      `${file.name}: readable asset body required`)
  }
  const bytes = new Uint8Array(file.bytes)
  let offset = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (offset + value.length > bytes.length) {
        throw error('MODEL_CHECKSUM', `${file.name}: oversized asset`)
      }
      bytes.set(value, offset)
      offset += value.length
      onProgress(offset)
    }
  } finally {
    reader.releaseLock()
  }
  if (offset !== bytes.length) {
    throw error('MODEL_CHECKSUM', `${file.name}: size mismatch`)
  }
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  if (hex(digest) !== file.sha256) {
    throw error('MODEL_CHECKSUM', `${file.name}: SHA-256 mismatch`)
  }
  return bytes
}

async function loadWhistleAssets({
  assetBase = '/models/whistle',
  files = modelFiles,
  cacheStorage = globalThis.caches,
  crypto = globalThis.crypto,
  fetch = globalThis.fetch?.bind(globalThis),
  origin = globalThis.location?.origin,
  onProgress = () => {},
} = {}) {
  if (!crypto?.subtle || !fetch || !origin) {
    throw error('BROWSER_UNSUPPORTED',
      'Whistle requires a secure localhost or HTTPS page with Web Crypto')
  }
  let cache = null
  try {
    cache = await cacheStorage?.open(cacheName)
  } catch {
    // Persistent caching can be disabled by browser policy.
  }
  const assets = []
  const artifactCache = []
  let downloadedBytes = 0
  let verifiedBytes = 0
  const totalBytes = files.reduce((sum, file) => sum + file.bytes, 0)
  for (const file of files) {
    const url = new URL(assetPath(file, assetBase), origin).href
    let response = await cache?.match(url)
    const hit = Boolean(response)
    if (!response) {
      try {
        response = await fetch(url, {
          credentials: 'omit',
          mode: 'same-origin',
          redirect: 'error',
          cache: 'no-store',
        })
      } catch {
        throw error('ASSET_NETWORK',
          `${file.name}: verified local asset endpoint unavailable`)
      }
    }
    let bytes
    try {
      bytes = await readVerified(response, file, crypto, offset => {
        onProgress({
          phase: 'assets',
          file: file.name,
          loadedBytes: verifiedBytes + offset,
          totalBytes,
          downloadedBytes: downloadedBytes + (hit ? 0 : offset),
        })
      })
    } catch (cause) {
      if (hit) await cache?.delete(url).catch(() => {})
      throw cause
    }
    if (!hit && cache) {
      try {
        await cache.put(url, new Response(bytes, {
          headers: {
            'content-length': String(bytes.length),
            'content-type': file.contentType,
          },
        }))
      } catch {
        // Verified bytes remain usable when persistent writes fail.
      }
    }
    assets.push(bytes)
    artifactCache.push({ name: file.name, cache: hit ? 'hit' : 'miss' })
    verifiedBytes += bytes.length
    if (!hit) downloadedBytes += bytes.length
  }
  const hits = artifactCache.filter(file => file.cache === 'hit').length
  return {
    assets,
    artifactCache,
    downloadedBytes,
    cache: !cache ? 'unavailable' : hits === files.length ? 'hit'
      : hits ? 'mixed' : 'miss',
  }
}

export { loadWhistleAssets }
