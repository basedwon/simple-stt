// adapters/recognition/silero/worker.js

import { SileroVad } from './engine.js'

let detector = null
let busy = false

self.onmessage = async ({ data }) => {
  const { id, action, assetBase, pcm } = data || {}
  if (busy) return self.postMessage({ id, error: 'VAD worker busy' })
  busy = true
  try {
    if (action === 'load') {
      const base = new URL(assetBase)
      if (base.protocol !== self.location.protocol ||
          base.host !== self.location.host)
        throw new Error('Silero assets must come from the application origin')
      const locate = file => new URL(file, base).href
      const ort = await import(/* @vite-ignore */ locate('ort.wasm.min.mjs'))
      ort.env.wasm.numThreads = 1
      ort.env.wasm.proxy = false
      ort.env.wasm.wasmPaths = {
        mjs: locate('ort-wasm-simd-threaded.mjs'),
        wasm: locate('ort-wasm-simd-threaded.wasm'),
      }
      const session = await ort.InferenceSession.create(
        locate('silero_vad_v5.onnx'), { executionProviders: ['wasm'] },
      )
      detector = new SileroVad(ort, session)
      self.postMessage({ id, score: null })
    } else if (action === 'score' && detector &&
        pcm instanceof Float32Array && pcm.length <= 16000) {
      const score = await detector.score(pcm)
      self.postMessage({ id, score })
    } else throw new Error('Invalid Silero VAD request')
  } catch (error) {
    self.postMessage({ id, error: error.message || 'VAD inference failed' })
  } finally {
    pcm?.fill?.(0)
    busy = false
  }
}
