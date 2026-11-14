// adapters/recognition/streaming-api.js

import { WhistleLiveCaptureClient } from './whistle/capture.js'
import { MicrophoneRequest } from './microphone.js'
import { wavBytes } from './audio-wav.js'
import { VoiceGate } from './voice-gate.js'
import { withSilero } from './silero/capture.js'
import { connection, TranscriptProtocol } from './streaming-protocol.js'
import { transcribeSherpaFile } from './sherpa-file.js'

let sequence = 0
const maxSamples = 30 * 16000
const maxBufferedBytes = maxSamples * 4

function failure(code, reason) {
  return { code, reason }
}

class StreamingRecognition {
  constructor(options) {
    Object.assign(this, options)
    this.gate = new VoiceGate()
    this.queue = []
    this.current = null
    this.input = null
    this.queuedSamples = 0
    this.journal = []
    this.journalSamples = 0
    this.closed = false
    this.next = 0
    this.prefix = this.id + '-' + ++sequence
    this.capture.onChunk = (pcm, speech) => this.enqueue(pcm, speech)
    this.capture.onError = cause => this.fail(failure(
      cause?.code === 'BACKPRESSURE' ? 'overloaded' :
        cause?.code === 'UNAVAILABLE' ? 'unavailable' : 'audio-capture',
      cause?.message || 'Microphone capture failed'))
  }
  async start() {
    // Validate before microphone access or opening a socket.
    this.options()
    await this.beforeStart?.()
    if (this.closed) return
    try { await this.capture.start() }
    catch (error) {
      if (error?.code === 'MODEL_MISSING') error.code = 'model-missing'
      if (error?.code === 'UNAVAILABLE') error.code = 'unavailable'
      throw error
    }
    if (!this.closed) this.context.onStart()
  }
  enqueue(pcm, speech) {
    if (this.closed) return
    const result = this.gate.push(pcm, speech)
    if (result.start) {
      this.input = { id: ++this.next, frames: [], ended: false }
      this.queue.push(this.input)
    }
    if (!this.input) return
    for (const frame of result.frames || []) {
      this.input.frames.push(frame)
      this.remember(this.input.id, frame)
      this.queuedSamples += frame.length
    }
    if (result.end) {
      this.input.ended = true
      this.input = null
    }
    if (this.queuedSamples > maxSamples) return this.fail(failure(
      'overloaded', 'Recognition audio backlog exceeded 30 seconds'))
    this.pump()
  }
  remember(id, pcm) {
    this.journal.push({ id, pcm: pcm.slice() })
    this.journalSamples += pcm.length
    while (this.journalSamples > maxSamples && this.journal.length) {
      const old = this.journal.shift()
      this.journalSamples -= old.pcm.length
      old.pcm.fill(0)
    }
  }
  forget(id) {
    const remaining = []
    for (const item of this.journal) {
      if (item.id === id || id === undefined) {
        this.journalSamples -= item.pcm.length
        item.pcm.fill(0)
      } else remaining.push(item)
    }
    this.journal = remaining
  }
  saveRecovery() {
    if (!this.onRecovery || !this.journalSamples) return
    const pcm = new Float32Array(this.journalSamples)
    let offset = 0
    for (const item of this.journal) {
      pcm.set(item.pcm, offset)
      offset += item.pcm.length
    }
    this.onRecovery(wavBytes(pcm))
    pcm.fill(0)
  }
  pump() {
    if (this.closed) return
    if (!this.current && this.queue.length) {
      try {
        this.open(this.queue.shift())
      } catch {
        this.fail(failure(this.id === 'sherpa' ? 'network' : 'unavailable',
          'Could not open recognition stream'))
      }
    } else if (this.current?.socket.readyState === 1) this.flush(this.current)
    if (!this.current && !this.queue.length) this.drained?.()
  }
  open(segment) {
    const settings = this.options()
    const socket = settings.protocols
      ? new this.WebSocket(settings.url, settings.protocols)
      : new this.WebSocket(settings.url)
    const current = { ...segment, segment, socket, settings, ending: false }
    this.current = current
    const live = () => !this.closed && this.current === current
    const protocol = new TranscriptProtocol(this.id, (type, index, text) => {
      if (live()) this.context.onEvent({
        type, id: this.prefix + '-' + segment.id + '-' + index, text,
      })
    }, () => this.complete(current))
    current.protocol = protocol
    current.timeout = this.timers.setTimeout(() => {
      if (live()) this.fail(failure('network', 'Recognition connection timed out'))
    }, 10000)
    socket.onopen = () => {
      if (!live()) return
      this.timers.clearTimeout(current.timeout)
      try {
        if (settings.start) socket.send(settings.start)
        this.flush(current)
      } catch {
        this.fail(failure('network', 'Recognition stream could not start'))
      }
    }
    socket.onmessage = event => {
      if (!live()) return
      try {
        protocol.receive(event.data)
      } catch {
        this.fail(failure(this.id === 'sherpa' ? 'network' : 'unavailable',
          'Recognition stream was rejected'))
      }
    }
    socket.onerror = () => {
      if (live()) this.fail(failure('network', 'Recognition connection failed'))
    }
    socket.onclose = event => {
      if (!live()) return
      if (this.id === 'sherpa' && event?.code === 1013) {
        this.fail(failure('network',
          'Sherpa is busy; waiting to reconnect.'))
        return
      }
      this.fail(failure('network',
        'Recognition stream closed before final confirmation'))
    }
  }
  flush(current) {
    if (current !== this.current || current.ending) return
    const { socket, settings, segment } = current
    try {
      while (segment.frames.length) {
        if (socket.bufferedAmount > maxBufferedBytes) throw new Error('Backlog')
        const pcm = segment.frames.shift()
        this.queuedSamples -= pcm.length
        try {
          socket.send(settings.encode(pcm))
        } finally {
          pcm.fill(0)
        }
      }
      if (segment.ended) {
        current.ending = true
        socket.send(settings.end)
        current.timeout = this.timers.setTimeout(() => {
          if (current === this.current) this.fail(failure('network',
            'Recognition did not confirm final audio'))
        }, 10000)
      }
    } catch {
      this.fail(failure('network', 'Recognition audio could not be sent'))
    }
  }
  complete(current) {
    if (current !== this.current) return
    this.timers.clearTimeout(current.timeout)
    this.current = null
    this.forget(current.segment.id)
    current.socket.close()
    this.pump()
  }
  fail(error) {
    if (this.closed) return
    this.saveRecovery()
    this.context.onError(error)
    void this.dispose()
  }
  async stop() {
    if (this.closed) return
    await this.capture.stop()
    if (this.closed) return
    if (this.input) {
      this.input.ended = true
      this.input = null
    }
    await new Promise(resolve => {
      this.drained = resolve
      this.pump()
    })
    await this.dispose()
  }
  async dispose() {
    if (this.closed) return
    this.closed = true
    this.gate.dispose()
    this.forget()
    if (this.current) {
      this.timers.clearTimeout(this.current.timeout)
      for (const pcm of this.current.segment.frames) pcm.fill(0)
      this.current.socket.close()
    }
    for (const item of this.queue) {
      for (const pcm of item.frames) pcm.fill(0)
    }
    this.current = this.input = null
    this.queue = []
    this.queuedSamples = 0
    this.drained?.()
    await this.capture.dispose()
  }
}

function createStreamingProvider(options) {
  const {
    id, label, scope = globalThis, language = () => 'en-US',
    endpoint = () => '', key = () => '', keywords = () => [],
    voiceActivity = () => 'rms', beforeStart,
    createCapture = config => new WhistleLiveCaptureClient(config),
  } = options
  let capture
  let recovery = null
  function clearRecovery() {
    if (recovery) new Uint8Array(recovery).fill(0)
    recovery = null
  }
  const local = id === 'sherpa'
  const microphone = new MicrophoneRequest(
    scope.navigator?.mediaDevices?.getUserMedia?.bind(
      scope.navigator.mediaDevices))
  const available = Boolean(scope.WebSocket &&
    (scope.AudioContext || scope.webkitAudioContext) &&
    scope.AudioWorkletNode && scope.navigator?.mediaDevices?.getUserMedia)
  return {
    id, label,
    timeouts: { start: 50000, result: 0, stop: 25000 },
    capabilities: {
      local, sendsAudio: true, interim: true, available,
      permission: 'microphone', file: local && Boolean(scope.WebSocket &&
        (scope.AudioContext || scope.webkitAudioContext)),
    },
    ...(local ? { transcribeFile: (file, context) => transcribeSherpaFile(file, {
      ...context, scope, endpoint: endpoint(), beforeStart,
    }) } : {}),
    hasRecovery: () => Boolean(recovery),
    takeRecovery() {
      if (!recovery) return null
      const blob = new Blob([recovery], { type: 'audio/wav' })
      clearRecovery()
      return blob
    },
    clearRecovery,
    readSignal() {
      return capture?.readSignal?.() || null
    },
    create(context) {
      // Use the same permission lifetime as existing providers.
      const getOptions = () => {
        try {
          return connection({
            id, key: key(), endpoint: endpoint(),
            language: language(), keywords: keywords(),
          })
        } catch {
          const error = new Error('Configure a valid recognition endpoint/key')
          error.code = 'unavailable'
          throw error
        }
      }
      const acquisition = new AbortController()
      capture = createCapture({
        chunkMs: 100, AudioContext: scope.AudioContext ||
          scope.webkitAudioContext, AudioWorkletNode: scope.AudioWorkletNode,
        getUserMedia: constraints => microphone.acquire(constraints, {
          signal: acquisition.signal,
          captureSignal: context.captureSignal || acquisition.signal,
        }),
      })
      if (voiceActivity() === 'silero') capture = withSilero(capture, scope)
      const engine = new StreamingRecognition({
        id, context, capture, options: getOptions, beforeStart,
        WebSocket: scope.WebSocket, timers: scope,
        onRecovery(bytes) {
          clearRecovery()
          recovery = bytes
        },
      })
      const cancel = () => {
        acquisition.abort()
        void engine.dispose()
      }
      context.signal?.addEventListener('abort', cancel, { once: true })
      if (context.signal?.aborted) cancel()
      return {
        start() {
          return engine.start()
        },
        interrupt() {
          if (engine.closed) return false
          engine.fail(failure('network', 'Recognition service restarted'))
          return true
        },
        stop() {
          return engine.stop()
        },
        dispose() {
          context.signal?.removeEventListener('abort', cancel)
          cancel()
        },
      }
    },
  }
}

export { StreamingRecognition, createStreamingProvider }
