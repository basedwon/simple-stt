// adapters/recognition/whistle/pcm-worklet.js

class WhistlePcmProcessor extends AudioWorkletProcessor {
  constructor(options = {}) {
    super()
    const ms = Number(options.processorOptions?.chunkMs || 1000)
    const duration = Math.min(1000, Math.max(20, ms))
    this.framesPerChunk = Math.round(sampleRate * duration / 1000)
    this.maxBufferedChunks = Math.ceil(30000 / duration)
    this.pending = new Float32Array(this.framesPerChunk)
    this.pendingFrames = 0
    this.queued = []
    this.inFlightId = null
    this.nextChunkId = 1
    this.cancelled = false
    this.flushing = false
    this.finished = false
    this.port.onmessage = event => {
      const { id, type } = event.data ?? {}
      if (type === 'ack' && id === this.inFlightId) {
        this.inFlightId = null
        this.drain()
      } else if (type === 'cancel') {
        this.clear()
        this.cancelled = true
      } else if (type === 'flush' && !this.cancelled) {
        this.flushing = true
        this.queuePending()
        this.drain()
      }
    }
  }
  clear() {
    this.pending.fill(0)
    for (const pcm of this.queued) pcm.fill(0)
    this.pendingFrames = 0
    this.queued = []
  }
  failOverrun() {
    if (this.cancelled) return
    this.clear()
    this.cancelled = true
    this.port.postMessage({ type: 'error', code: 'AUDIO_OVERRUN' })
  }
  queuePending() {
    if (!this.pendingFrames) return true
    if (this.queued.length === this.maxBufferedChunks) {
      this.failOverrun()
      return false
    }
    this.queued.push(this.pendingFrames === this.framesPerChunk ?
      this.pending : this.pending.slice(0, this.pendingFrames))
    this.pending = new Float32Array(this.framesPerChunk)
    this.pendingFrames = 0
    return true
  }
  drain() {
    if (this.cancelled || this.inFlightId !== null) return
    const pcm = this.queued.shift()
    if (pcm) {
      const id = this.nextChunkId++
      this.inFlightId = id
      this.port.postMessage({ type: 'chunk', id, sampleRate, pcm }, [pcm.buffer])
      return
    }
    if (this.flushing) {
      this.finished = true
      this.port.postMessage({ type: 'flushed' })
    }
  }
  process(inputs) {
    if (this.cancelled || this.finished) return false
    if (this.flushing) return true
    const channels = inputs[0]
    const frames = channels?.[0]?.length ?? 0
    if (!channels?.length || !frames) return true
    for (let frame = 0; frame < frames; frame++) {
      let total = 0
      for (const channel of channels) total += channel[frame]
      this.pending[this.pendingFrames++] = total / channels.length
      if (this.pendingFrames === this.framesPerChunk) {
        if (!this.queuePending()) return false
        this.drain()
      }
    }
    this.drain()
    return true
  }
}

registerProcessor('whistle-pcm', WhistlePcmProcessor)
