// adapters/platform/reader-generate.js

import { waitFor, speechResponseError } from './reader-request.js'
import { normalizeMisakiText } from './kokoro/misaki-text.js'

// Stateless synthesis task boundary; caller retains job identity and custody.
function createAudioGenerator(options) {
  const {
    cache, cacheResult, memory, live, currentGeneration,
    fetchRequest, synthesize,
  } = options

  async function generate(job, config, text) {
    const signal = job.controller.signal
    // Normalize only the known Misaki-backed providers. Keep the original
    // ranges in the reader for highlighting and paragraph scheduling.
    const model = config.payload.model
    if (/^kokoro-q8(?:-|$)/.test(model) || model === 'piper-wasm-ljspeech')
      text = normalizeMisakiText(text)
    try {
      let cacheKey = null
      const memoryKey = memory?.key(config, text)
      const remembered = memory?.get(memoryKey)
      if (remembered) return {
        index: job.index, ...remembered, memoryKey,
        controller: job.controller, cached: true,
      }
      if (cache && !config.apiKey) {
        cacheKey = await waitFor(
          cacheResult('key', config, text, signal), signal,
        )
        if (!live(job.own) || currentGeneration() !== job) return null
        if (cacheKey) {
          const blob = await waitFor(
            cacheResult('get', cacheKey, signal), signal,
          )
          if (!live(job.own) || currentGeneration() !== job) return null
          if (blob?.size && blob.size <= 24 * 1024 * 1024) {
            memory?.put(memoryKey, blob, cacheKey)
            return {
              index: job.index, blob, cacheKey, memoryKey,
              controller: job.controller,
              cached: true,
            }
          }
        }
      }
      let blob
      if (synthesize) {
        blob = await waitFor(synthesize(text, {
          voice: config.payload.voice, speed: config.payload.speed, signal,
        }), signal)
      } else {
        const response = await waitFor(fetchRequest(config.url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(config.apiKey ? { Authorization: 'Bearer ' + config.apiKey } : {}),
          },
          credentials: 'omit',
          redirect: 'error',
          referrerPolicy: 'no-referrer',
          body: JSON.stringify({ ...config.payload, input: text }),
          signal,
        }), signal)
        if (!live(job.own) || currentGeneration() !== job) return null
        if (!response.ok) {
          // A remote provider can echo credentials or private content in
          // its error response. Do not surface that body for keyed requests.
          if (config.apiKey) {
            void response.body?.cancel?.().catch(() => {})
            const failure = new Error('TTS API HTTP ' + response.status)
            failure.code = 'tts-http-status'
            throw failure
          }
          throw await speechResponseError(response, signal)
        }
        const kind = response.headers?.get?.('content-type') || ''
        if (!/^(audio\/|application\/octet-stream)/i.test(kind))
          throw new Error('The TTS endpoint did not return audio')
        const bytes = Number(response.headers?.get?.('content-length'))
        if (bytes > 24 * 1024 * 1024)
          throw new Error('Invalid or oversized TTS audio')
        blob = await waitFor(response.blob(), signal)
      }
      if (!live(job.own) || currentGeneration() !== job) return null
      if (!blob?.size || blob.size > 24 * 1024 * 1024)
        throw new Error('Invalid or oversized TTS audio')
      memory?.put(memoryKey, blob, cacheKey)
      if (cacheKey) {
        // Playback and the next request do not wait for optional disk writes.
        void cacheResult('put', cacheKey, blob, signal)
      }
      return {
        index: job.index, blob, cacheKey, memoryKey,
        controller: job.controller,
      }
    } catch (cause) {
      const error = config.apiKey && cause?.code !== 'tts-http-status'
        ? new Error('Authenticated TTS request failed') : cause
      return { index: job.index, error, controller: job.controller }
    }
  }

  return generate
}

function createCacheResult(cache) {
  return function cacheResult(method, ...args) {
    try {
      return Promise.resolve(cache[method](...args)).catch(() => null)
    } catch {
      return Promise.resolve(null)
    }
  }
}

export { createAudioGenerator, createCacheResult }
