// adapters/recognition/whistle/worker.js

import { WhistleEngine } from './engine.js'
import { engineRevision, modelRevision } from './model-manifest.js'

function serialize(error) {
  return { code: error?.code ?? 'ENGINE_ERROR',
    message: error?.message ?? 'Whistle worker failed' }
}

function valid(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 128
}

function attachWhistleWorker(scope, {
  createEngine = () => new WhistleEngine(),
} = {}) {
  let engine = null
  let stream = null
  let active = false
  const send = value => scope.postMessage({ version: 1, ...value })
  const evidence = result => ({
    ...result, modelRevision, engineRevision,
    wasmMemoryBytes: engine?.engine?.HEAPU8?.byteLength ??
      result.wasmMemoryBytes ?? 0,
    worker: { dedicated: true, runtime: 'simple-stt-whistle-worker' },
  })
  async function receive(message) {
    try {
      if (!message || !valid(message.id) || !['load', 'start', 'push', 'stop',
        'refine', 'dispose'].includes(message.action) || active) {
        throw Object.assign(new Error('Invalid Whistle worker request'), {
          code: active ? 'BUSY' : 'INVALID_PROTOCOL',
        })
      }
      active = true
      if (message.action === 'load') {
        engine?.dispose()
        engine = createEngine()
        const result = await engine.load(progress => send({ type: 'progress',
          id: message.id, action: 'load', progress }), {
          assetBase: message.assetBase,
        })
        send({ type: 'result', id: message.id, action: 'load', result })
      } else if (message.action === 'start') {
        if (!engine || !valid(message.runId)) throw Object.assign(
          new Error('Whistle is not loaded'), { code: 'NOT_READY' })
        engine.startStream(message.language, message.keywords)
        stream = { id: message.runId, received: 0, language: message.language }
        send({ type: 'result', id: message.id, action: 'start',
          result: evidence({ runId: stream.id, language: stream.language,
            received: 0 }) })
      } else if (message.action === 'push') {
        if (!engine || !stream || message.runId !== stream.id ||
            !(message.pcm instanceof Float32Array)) throw Object.assign(
          new Error('Whistle stream is stale'), { code: 'INVALID_RUN_ID' })
        const result = engine.pushStream(message.pcm)
        stream.received = result.received
        send({ type: 'result', id: message.id, action: 'push',
          result: evidence({ ...result, runId: stream.id,
            language: result.language ?? stream.language,
            pending: result.pending ?? '' }) })
      } else if (message.action === 'stop') {
        if (!engine || !stream || message.runId !== stream.id) {
          throw Object.assign(new Error('Whistle stream is stale'), {
            code: 'INVALID_RUN_ID',
          })
        }
        const id = stream.id
        const language = stream.language
        const result = engine.stopStream()
        stream = null
        send({ type: 'result', id: message.id, action: 'stop',
          result: evidence({ ...result, runId: id,
            language: result.language ?? language, pending: '' }) })
      } else if (message.action === 'refine') {
        if (!engine || !valid(message.runId) ||
            !(message.pcm instanceof Float32Array)) {
          throw Object.assign(new Error('Whistle is not ready'), {
            code: 'NOT_READY',
          })
        }
        const result = engine.transcribe(message.pcm, message.language,
          message.keywords)
        send({ type: 'result', id: message.id, action: 'refine',
          result: evidence({ ...result, runId: message.runId,
            language: result.language ?? message.language }) })
      } else {
        engine?.dispose()
        engine = null
        stream = null
        send({ type: 'result', id: message.id, action: 'dispose', result: {} })
      }
    } catch (error) {
      engine?.dispose()
      engine = null
      stream = null
      send({ type: 'error', id: message?.id, action: message?.action,
        error: serialize(error) })
    } finally { active = false }
  }
  scope.addEventListener('message', event => { void receive(event.data) })
  return { receive }
}

if (typeof globalThis.addEventListener === 'function' &&
    typeof globalThis.postMessage === 'function') {
  attachWhistleWorker(globalThis)
}

export { attachWhistleWorker }
