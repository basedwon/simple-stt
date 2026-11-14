// adapters/recognition/whistle/capture.js

function error(code, message, cause) {
  const value = new Error(message)
  value.code = code
  value.cause = cause
  return value
}

function release(resources = {}) {
  if (!resources || resources.released) return
  resources.released = true
  resources.finishFlush?.()
  for (const track of resources.stream?.getTracks?.() ?? []) {
    if (resources.trackEnded) {
      track.removeEventListener?.('ended', resources.trackEnded)
    }
    try {
      track.stop()
    } catch {
      // A retired media track needs no further work.
    }
  }
  resources.frequencies?.fill(0)
  resources.waveform?.fill(0)
  if (resources.node?.port) {
    resources.node.port.onmessage = null
    resources.node.port.onmessageerror = null
    resources.node.onprocessorerror = null
    try {
      resources.node.port.close?.()
    } catch {
      // The browser can retire a worklet port before its owner.
    }
  }
  for (const node of [
    resources.source,
    resources.analyser,
    resources.node,
    resources.gain,
  ]) {
    try {
      node?.disconnect?.()
    } catch {
      // Browser graph teardown is best effort.
    }
  }
  return resources.context?.close?.().catch(() => {})
}

// Local's accepted Whistle sinc/raised-cosine downsampler, applied after
// AudioWorklet has already downmixed to mono. Do not linearly interpolate
// 48 kHz microphone audio into 16 kHz model PCM: that aliases high bands.
function sinc(value) {
  if (value === 0) return 1
  const radians = Math.PI * value
  return Math.sin(radians) / radians
}

function window(value, radius) {
  if (Math.abs(value) >= radius) return 0
  return 0.5 + 0.5 * Math.cos(Math.PI * value / radius)
}

const radius = 16
let cachedKernel

function kernelFor(inputRate, outputRate) {
  if (cachedKernel?.inputRate === inputRate &&
      cachedKernel.outputRate === outputRate) return cachedKernel
  let divisor = inputRate
  let remainder = outputRate
  while (remainder) {
    const next = divisor % remainder
    divisor = remainder
    remainder = next
  }
  const phases = outputRate / divisor
  // Standard audio rates have few repeating fractional positions. Keep
  // only one bounded coefficient table; unusual rates use the direct path.
  if (phases > 320) return null
  const cutoff = Math.min(1, outputRate / inputRate)
  const width = 2 * radius + 1
  const weights = new Float64Array(phases * width)
  for (let phase = 0; phase < phases; phase++) {
    for (let offset = -radius; offset <= radius; offset++) {
      const distance = phase / phases - offset
      weights[phase * width + offset + radius] =
        cutoff * sinc(distance * cutoff) * window(distance, radius)
    }
  }
  cachedKernel = { inputRate, outputRate, divisor, width, weights }
  return cachedKernel
}

function resample(pcm, inputRate, outputRate = 16000) {
  if (!(pcm instanceof Float32Array) || !pcm.length ||
      !Number.isInteger(inputRate) || inputRate < 8000 ||
      inputRate > 96000 || outputRate !== 16000) {
    throw error('INVALID_AUDIO', 'Unsupported Whistle PCM resampling input')
  }
  if (inputRate === outputRate) return new Float32Array(pcm)
  const length = Math.round(pcm.length * outputRate / inputRate)
  const output = new Float32Array(length)
  const ratio = inputRate / outputRate
  const cutoff = Math.min(1, outputRate / inputRate)
  const kernel = kernelFor(inputRate, outputRate)
  for (let index = 0; index < length; index++) {
    const position = index * ratio
    const center = Math.floor(index * inputRate / outputRate)
    const start = Math.max(0, Math.ceil(position - radius))
    const end = Math.min(pcm.length - 1, Math.floor(position + radius))
    const base = kernel ? (index * inputRate % outputRate) /
      kernel.divisor * kernel.width + radius - center : 0
    let total = 0
    let weightTotal = 0
    for (let source = start; source <= end; source++) {
      const distance = position - source
      const weight = kernel ? kernel.weights[base + source] :
        cutoff * sinc(distance * cutoff) * window(distance, radius)
      total += pcm[source] * weight
      weightTotal += weight
    }
    output[index] = weightTotal === 0 ? 0 :
      Math.max(-1, Math.min(1, total / weightTotal))
  }
  return output
}


class WhistleLiveCaptureClient {
  constructor({
    onChunk = () => {},
    onError = () => {},
    onDiagnostic = null,
    chunkMs = 1000,
    getUserMedia = globalThis.navigator?.mediaDevices?.getUserMedia?.bind(
      globalThis.navigator.mediaDevices,
    ),
    AudioContext = globalThis.AudioContext ?? globalThis.webkitAudioContext,
    AudioWorkletNode = globalThis.AudioWorkletNode,
    workletUrl = new URL('./pcm-worklet.js', import.meta.url),
    timers = globalThis,
  } = {}) {
    this.onChunk = onChunk
    this.onError = onError
    this.onDiagnostic = onDiagnostic
    this.chunkMs = chunkMs
    this.getUserMedia = getUserMedia
    this.AudioContext = AudioContext
    this.AudioWorkletNode = AudioWorkletNode
    this.workletUrl = workletUrl
    this.timers = timers
    this.stopping = null
    this.epoch = 0
    this.resources = null
    this.preparing = null
    this.starting = null
  }
  readSignal() {
    const value = this.resources
    if (!value?.analyser) return null
    value.analyser.getByteFrequencyData(value.frequencies)
    value.analyser.getFloatTimeDomainData(value.waveform)
    let total = 0
    for (const sample of value.waveform) total += sample * sample
    value.signal.rms = Math.sqrt(total / value.waveform.length)
    return value.signal
  }
  fail(epoch, cause) {
    if (epoch !== this.epoch) return
    this.onError(cause)
    void this.cancel()
  }
  async prepare(value, epoch) {
    try {
      value.context = new this.AudioContext()
      if (typeof value.context.audioWorklet?.addModule !== 'function') {
        throw new Error('AudioWorklet modules are unavailable')
      }
    } catch (cause) {
      throw error('AUDIO_WORKLET_UNAVAILABLE',
        'Could not create Whistle microphone worklet', cause)
    }
    try {
      await value.context.audioWorklet.addModule(this.workletUrl)
    } catch (cause) {
      const embedded = /^(data|blob|file):/i.test(String(this.workletUrl))
      const permanent = embedded || ['SyntaxError', 'NotSupportedError',
        'NotAllowedError', 'SecurityError'].includes(cause?.name)
      throw error(permanent ? 'AUDIO_WORKLET_UNAVAILABLE' : 'MICROPHONE_FAILED',
        cause?.message || 'Could not load Whistle microphone worklet', cause)
    }
    if (epoch !== this.epoch) return
    try {
      value.node = new this.AudioWorkletNode(value.context, 'whistle-pcm', {
        processorOptions: { chunkMs: this.chunkMs },
      })
      const failed = () => this.fail(epoch, error(
        this.resources === value ? 'WORKLET_FAILED' :
          'AUDIO_WORKLET_UNAVAILABLE',
        'Whistle PCM worklet failed',
      ))
      value.node.port.onmessageerror = failed
      value.node.onprocessorerror = failed
    } catch (cause) {
      throw error('AUDIO_WORKLET_UNAVAILABLE',
        'Could not register Whistle microphone worklet', cause)
    }
  }
  async start() {
    if (this.resources) return
    if (this.starting) return this.starting
    if (!this.getUserMedia || !this.AudioContext || !this.AudioWorkletNode) {
      throw error('MICROPHONE_UNAVAILABLE',
        'Whistle microphone capture unavailable')
    }
    const epoch = ++this.epoch
    this.starting = (async () => {
      const value = {}
      this.preparing = value
      try {
        await this.prepare(value, epoch)
        if (epoch !== this.epoch) return release(value)
        const stream = await this.getUserMedia({ audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
        } })
        // Stop may already have released the prepared graph. A late grant
        // owns a fresh track lease and must be released independently.
        if (epoch !== this.epoch) return release({ stream })
        value.stream = stream
        value.trackEnded = () => this.fail(epoch, error('MICROPHONE_ENDED',
          'Microphone track ended during Whistle capture'))
        for (const track of value.stream.getTracks?.() ?? []) {
          track.addEventListener?.('ended', value.trackEnded)
        }
        // Resume after the grant, so preflight cannot stall on autoplay.
        await value.context.resume?.()
        if (epoch !== this.epoch) return release(value)
        value.source = value.context.createMediaStreamSource(value.stream)
        value.analyser = value.context.createAnalyser()
        value.analyser.fftSize = 512
        value.frequencies = new Uint8Array(value.analyser.frequencyBinCount)
        value.waveform = new Float32Array(value.analyser.fftSize)
        value.signal = {
          frequencies: value.frequencies,
          rms: 0,
          sampleRate: value.context.sampleRate,
        }
        value.gain = value.context.createGain()
        value.gain.gain.value = 0
        value.node.port.onmessage = event => {
          if (epoch !== this.epoch) return
          if (event.data?.type === 'flushed') {
            value.finishFlush?.()
            return
          }
          if (event.data?.type === 'error') {
            this.fail(epoch, error(event.data.code || 'WORKLET_FAILED',
              'Whistle microphone buffer could not be delivered'))
            return
          }
          if (event.data?.type !== 'chunk') return
          const { id, pcm, sampleRate } = event.data
          try {
            const valid = pcm instanceof Float32Array &&
              Number.isFinite(sampleRate) && sampleRate >= 8000 &&
              sampleRate <= 96000 && pcm.length && pcm.length <= sampleRate &&
              Number.isInteger(id) && id > 0 &&
              !pcm.some(sample => !Number.isFinite(sample))
            if (!valid) {
              throw error('INVALID_PCM', 'Whistle worklet returned invalid PCM')
            }
            const started = this.onDiagnostic ? performance.now() : 0
            const output = resample(pcm, sampleRate)
            const elapsed = this.onDiagnostic ? performance.now() - started : 0
            const audioMs = pcm.length / sampleRate * 1000
            pcm.fill(0)
            this.onChunk(output)
            value.node.port.postMessage?.({ type: 'ack', id })
            if (this.onDiagnostic) {
              value.audioMs += audioMs
              const clock = value.context.currentTime
              const metrics = {
                phase: 'capture',
                sampleRate,
                audioMs,
                resampleMs: elapsed,
                signalRmsPpm: Math.sqrt(output.reduce(
                  (sum, sample) => sum + sample * sample, 0
                ) / output.length) * 1000000,
                arrivalGapMs: value.lastChunk === undefined ? 0 :
                  started - value.lastChunk,
                audioClockLeadMs: Number.isFinite(clock) ?
                  Math.max(0, (clock - value.audioOrigin) * 1000 -
                    value.audioMs) : 0,
              }
              value.lastChunk = started
              try { this.onDiagnostic(metrics) } catch {}
            }
          } catch (cause) {
            pcm?.fill?.(0)
            this.fail(epoch, cause)
          }
        }
        value.audioMs = 0
        value.audioOrigin = value.context.currentTime || 0
        value.source.connect(value.analyser)
        value.analyser.connect(value.node)
        value.node.connect(value.gain)
        value.gain.connect(value.context.destination)
        if (epoch !== this.epoch) return release(value)
        this.resources = value
      } catch (cause) {
        await release(value)
        if (epoch !== this.epoch) return
        throw cause?.code ? cause : error('MICROPHONE_FAILED',
          cause?.message ?? 'Could not start Whistle microphone capture', cause)
      } finally {
        if (this.preparing === value) this.preparing = null
      }
    })()
    try {
      return await this.starting
    } finally {
      this.starting = null
    }
  }
  waitForFlush(value) {
    if (!value.node?.port?.postMessage) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const timer = this.timers.setTimeout(() => {
        value.finishFlush = null
        reject(error('FLUSH_TIMEOUT', 'Final microphone chunk did not arrive'))
      }, 1000)
      value.finishFlush = () => {
        this.timers.clearTimeout(timer)
        value.finishFlush = null
        resolve()
      }
      try {
        value.node.port.postMessage({ type: 'flush' })
      } catch (cause) {
        this.timers.clearTimeout(timer)
        value.finishFlush = null
        reject(error('WORKLET_FAILED', 'Final microphone chunk failed', cause))
      }
    })
  }
  stop() {
    if (this.stopping) return this.stopping
    const value = this.resources
    if (!value) return this.cancel()
    // Stop the microphone now, but accept the worklet's last partial chunk.
    for (const track of value.stream?.getTracks?.() || []) {
      track.removeEventListener?.('ended', value.trackEnded)
      track.stop()
    }
    const epoch = this.epoch
    const stopping = (async () => {
      try {
        await this.waitForFlush(value)
      } finally {
        if (epoch === this.epoch) {
          ++this.epoch
          this.resources = null
        }
        await release(value)
      }
    })()
    const tail = stopping.finally(() => {
      if (this.stopping === tail) this.stopping = null
    })
    this.stopping = tail
    return tail
  }
  dispose() {
    return this.cancel()
  }
  async cancel() {
    ++this.epoch
    const value = this.resources || this.preparing
    this.resources = null
    this.preparing = null
    try {
      value?.node?.port?.postMessage?.({ type: 'cancel' })
    } catch {
      // A crashed or retired worklet no longer accepts messages.
    }
    await release(value)
  }
}

export {
  WhistleLiveCaptureClient,
  WhistleLiveCaptureClient as WhistleCapture,
  resample,
}
