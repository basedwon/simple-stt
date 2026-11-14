// adapters/recognition/silero/capture.js

import { waitForModelCache } from '../../platform/model-cache-ready.js'
import manifest from './manifest.json' with { type: 'json' }

function modelError(code, message) {
  return Object.assign(new Error(message), { code })
}

class SileroClient {
  constructor({
    scope = globalThis,
    worker = () => new Worker(new URL('./worker.js', import.meta.url),
      { type: 'module' }),
  } = {}) {
    this.scope = scope
    this.createWorker = worker
    this.next = 0
    this.pending = null
  }
  async load() {
    await waitForModelCache()
    const base = this.scope.document?.baseURI || this.scope.location?.href
    if (!base) throw modelError('MODEL_MISSING', 'Silero model URL unavailable')
    this.worker = this.createWorker()
    this.worker.onmessage = ({ data }) => {
      if (this.pending?.id !== data?.id) return
      if (data.error) this.finish(modelError(
        this.pending.action === 'load' ? 'MODEL_MISSING' : 'UNAVAILABLE',
        'Silero VAD: ' + data.error))
      else this.finish(null, data.score)
    }
    this.worker.onerror = () => this.finish(modelError(
      'UNAVAILABLE', 'Silero worker failed'))
    await this.request('load', {
      assetBase: new URL('models/silero/' + manifest.revision + '/', base).href,
    }, [], 30000)
  }
  score(pcm) {
    const copy = pcm.slice()
    return this.request('score', { pcm: copy }, [copy.buffer])
  }
  request(action, data, transfer, timeout = 5000) {
    if (!this.worker || this.pending) return Promise.reject(
      modelError('UNAVAILABLE', 'Silero VAD request unavailable'))
    const id = ++this.next
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.finish(modelError(
        'UNAVAILABLE', 'Silero VAD timed out')), timeout)
      this.pending = { id, action, resolve, reject, timer }
      try { this.worker.postMessage({ id, action, ...data }, transfer) }
      catch (cause) { this.finish(cause) }
    })
  }
  finish(error, value) {
    const pending = this.pending
    if (!pending) return
    this.pending = null
    clearTimeout(pending.timer)
    if (error) pending.reject(error)
    else pending.resolve(value)
  }
  dispose() {
    this.finish(modelError('UNAVAILABLE', 'Silero VAD released'))
    this.worker?.terminate()
    this.worker = null
  }
}

// Decorate the existing one-microphone PCM source. Classifier work is ordered,
// bounded and completed before the recognizer's normal Stop drain.
class SileroCapture {
  constructor(capture, detector) {
    this.capture = capture
    this.detector = detector
    this.queue = []
    this.samples = 0
    this.closed = false
    this.task = null
    capture.onChunk = pcm => this.enqueue(pcm)
    capture.onError = error => this.onError?.(error)
    capture.onDiagnostic = value => this.onDiagnostic?.(value)
  }
  async start() {
    await this.detector.load()
    if (!this.closed) await this.capture.start()
  }
  readSignal() { return this.capture.readSignal?.() }
  enqueue(pcm) {
    if (this.closed) return
    if (this.samples + pcm.length > 48000) {
      this.onError?.(modelError('BACKPRESSURE',
        'Silero VAD audio backlog exceeded three seconds'))
      return
    }
    const copy = pcm.slice()
    this.queue.push(copy)
    this.samples += copy.length
    this.pump()
  }
  pump() {
    if (this.task || this.closed || !this.queue.length) return
    this.task = (async () => {
      while (!this.closed && this.queue.length) {
        const pcm = this.queue.shift()
        try {
          const score = await this.detector.score(pcm)
          if (!this.closed) this.onChunk?.(pcm, score >= 0.5)
        } finally {
          pcm.fill(0)
          this.samples -= pcm.length
        }
      }
    })().catch(error => {
      if (!this.closed) this.onError?.(error)
    }).finally(() => {
      this.task = null
      this.pump()
    })
  }
  async stop() {
    await this.capture.stop()
    while (this.task) await this.task
  }
  async cancel() {
    if (this.closed) return
    this.closed = true
    for (const pcm of this.queue) {
      this.samples -= pcm.length
      pcm.fill(0)
    }
    this.queue = []
    this.detector.dispose()
    await (this.capture.cancel?.() ?? this.capture.dispose?.())
  }
  dispose() { return this.cancel() }
}

function withSilero(capture, scope) {
  return new SileroCapture(capture, new SileroClient({ scope }))
}

export { SileroClient, SileroCapture, withSilero }
