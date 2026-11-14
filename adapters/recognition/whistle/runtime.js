// adapters/recognition/whistle/runtime.js

function error(code, message) {
  const value = new Error(message)
  value.code = code
  return value
}

class WhistleRuntime {
  constructor({
    createWorker = () => new Worker(new URL('./worker.js', import.meta.url),
      { type: 'module' }),
    timeout = 120000,
    assetBase = '/models/whistle',
    onProgress = () => {},
  } = {}) {
    this.createWorker = createWorker
    this.timeout = timeout
    this.assetBase = assetBase
    this.onProgress = onProgress
    this.worker = null
    this.pending = null
    this.sequence = 0
    this.stream = null
  }
  async request(action, payload = {}, transfer = []) {
    if (this.pending) throw error('BUSY', 'Whistle operation active')
    if (!this.worker && action !== 'load') throw error('NOT_READY',
      'Whistle worker is not loaded')
    if (action === 'load') this.attach(this.createWorker())
    const id = `whistle-${++this.sequence}`
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail(error('TIMEOUT',
        'Whistle worker timed out')), this.timeout)
      this.pending = { id, action, resolve, reject, timer }
      try {
        this.worker.postMessage({ version: 1, id, action, ...payload }, transfer)
      } catch (cause) {
        this.fail(error('WORKER_MESSAGE_ERROR', cause.message))
      }
    })
  }
  attach(worker) {
    this.worker?.terminate()
    this.worker = worker
    worker.addEventListener('message', event => {
      this.receive(worker, event.data)
    })
    worker.addEventListener('error', () => this.fail(error('WORKER_CRASH',
      'Whistle browser worker crashed')))
    worker.addEventListener('messageerror', () => this.fail(error(
      'WORKER_MESSAGE_ERROR', 'Whistle worker message failed')))
  }
  receive(worker, message) {
    if (worker !== this.worker || !this.pending || message?.version !== 1 ||
        message.id !== this.pending.id ||
        message.action !== this.pending.action) {
      return
    }
    if (message.type === 'progress') {
      this.onProgress(message.progress)
      return
    }
    const pending = this.pending
    this.pending = null
    clearTimeout(pending.timer)
    if (message.type === 'error') {
      this.fail(error(message.error?.code ?? 'ENGINE_ERROR',
        message.error?.message ?? 'Whistle worker failed'), pending)
      return
    }
    if (message.type !== 'result') {
      this.fail(error('INVALID_PROTOCOL',
        'Whistle worker response invalid'), pending)
      return
    }
    pending.resolve(message.result)
  }
  fail(cause, pending = this.pending) {
    if (pending) {
      clearTimeout(pending.timer)
      if (this.pending === pending) this.pending = null
      pending.reject(cause)
    }
    this.worker?.terminate()
    this.worker = null
    this.stream = null
  }
  load() {
    return this.request('load', { assetBase: this.assetBase })
  }
  async start(language, runId, keywords = []) {
    const result = await this.request('start', { language, runId, keywords })
    this.stream = { id: runId, language }
    return result
  }
  async push(pcm) {
    if (!this.stream) throw error('NOT_READY', 'Whistle stream is not ready')
    const copy = new Float32Array(pcm)
    return this.request('push', { runId: this.stream.id, pcm: copy },
      [copy.buffer])
  }
  async stop() {
    if (!this.stream) return null
    const result = await this.request('stop', { runId: this.stream.id })
    this.stream = null
    return result
  }
  refine(pcm, language, runId, keywords = []) {
    const copy = new Float32Array(pcm)
    return this.request('refine', {
      language, runId, keywords, pcm: copy,
    }, [copy.buffer])
  }
  async dispose() {
    const worker = this.worker
    this.worker = null
    this.stream = null
    if (!worker) return
    this.pending && this.fail(error('CANCELLED', 'Whistle cancelled'))
    try { worker.terminate() } catch {}
  }
}

export { WhistleRuntime }
