// adapters/recognition/audio-api.js

import { wavFromAudio } from './audio-wav.js'
import { createAudioSignal } from './audio-signal.js'
import { MicrophoneRequest } from './microphone.js'

let sequence = 0
const maxBytes = 30 * 1024 * 1024

function failure(code, message) {
  const value = new Error(message)
  value.code = code
  return value
}

function localAudioError(reason, api) {
  if (api === 'openai' &&
      /failed to read audio data|failed to read.*wav/i.test(reason)) {
    return 'Local API is using original audio, but this server requires ' +
      'WAV. In Settings → STT → Local API, choose ' +
      'whisper.cpp · /v1/audio/transcriptions (WAV).'
  }
  return reason
}

function transcriptionUrl(value, kind, api = 'openai') {
  let url
  try {
    url = new URL(String(value || '').trim())
  } catch {
    throw failure('model-missing', 'Set a transcription URL in Models')
  }
  if (url.username || url.password || url.search || url.hash) {
    throw failure('unavailable', 'Use a transcription URL without credentials')
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]']
    .includes(url.hostname.toLowerCase())
  if (kind === 'local' && (!loopback ||
      !['http:', 'https:'].includes(url.protocol))) {
    throw failure('unavailable', 'Local model URL must use localhost')
  }
  if (kind === 'remote' && url.protocol !== 'https:') {
    throw failure('unavailable', 'Remote model URL requires HTTPS')
  }
  const path = url.pathname.replace(/\/+$/, '')
  if (kind === 'local' &&
      ['whisper-inference', 'whisper-openai'].includes(api)) {
    const base = path.replace(/\/(?:inference|v1(?:\/audio\/transcriptions)?)$/, '')
    url.pathname = base + (api === 'whisper-inference'
      ? '/inference' : '/v1/audio/transcriptions')
    return url.href
  }
  if (path.endsWith('/audio/transcriptions')) return url.href
  url.pathname = path.endsWith('/v1')
    ? path + '/audio/transcriptions'
    : path + '/v1/audio/transcriptions'
  return url.href
}

function createAudioApiProvider({
  id,
  kind,
  settings = () => ({}),
  key = () => '',
  scope = globalThis,
  getUserMedia = scope.navigator?.mediaDevices?.getUserMedia?.bind(
    scope.navigator.mediaDevices,
  ),
  Recorder = scope.MediaRecorder,
  fetch = scope.fetch?.bind(scope),
  FormData = scope.FormData || globalThis.FormData,
  Blob = scope.Blob || globalThis.Blob,
} = {}) {
  const fileAvailable = typeof fetch === 'function' &&
    typeof FormData === 'function' && typeof Blob === 'function'
  const available = typeof getUserMedia === 'function' &&
    typeof Recorder === 'function' && fileAvailable
  let activeSignal = null
  const microphone = new MicrophoneRequest(getUserMedia)
  async function requestTranscription(file, name, config, {
    signal, onProgress = () => {},
  } = {}) {
    const api = kind === 'local' &&
      ['whisper-inference', 'whisper-openai'].includes(config.api)
      ? config.api : 'openai'
    const url = transcriptionUrl(config.endpoint, kind, api)
    const model = String(config.model || '').trim()
    if (!model) throw failure('model-missing', 'Set a model ID in Models')
    if (signal?.aborted) return ''
    const whisper = kind === 'local' && api !== 'openai'
    onProgress({ phase: whisper ? 'decoding' : 'preparing',
      completed: 0, total: 0 })
    const payload = whisper
      ? await wavFromAudio(file, { scope, BlobType: Blob, signal })
      : file
    if (signal?.aborted) return ''
    const form = new FormData()
    form.append('file', payload, whisper ? 'speech.wav' : name)
    form.append('model', model)
    if (whisper) form.append('response_format', 'json')
    const headers = {}
    if (kind === 'remote' && key())
      headers.Authorization = 'Bearer ' + key()
    onProgress({ phase: 'requesting', completed: 0, total: 0 })
    let response
    try {
      response = await fetch(url, {
        method: 'POST', body: form, headers, signal,
        credentials: 'omit', redirect: 'error',
      })
    } catch (error) {
      if (signal?.aborted || error?.name === 'AbortError') throw error
      throw failure('network', kind === 'local'
        ? 'Could not reach local transcription server'
        : 'Could not reach remote transcription server')
    }
    if (!response.ok) {
      let reason = ''
      if (kind === 'local') {
        try {
          const detail = await response.json()
          reason = typeof detail?.error === 'string'
            ? detail.error.slice(0, 160) : ''
        } catch {}
      }
      const retryable = response.status >= 500 ||
        [408, 425, 429].includes(response.status)
      throw failure(retryable ? 'network' : 'unavailable',
        'Transcription service HTTP ' + response.status +
        (reason ? ': ' + localAudioError(reason, api) : ''))
    }
    onProgress({ phase: 'receiving', completed: 0, total: 0 })
    let result
    try { result = await response.json() } catch {
      throw failure('unavailable', 'Transcription service returned invalid JSON')
    }
    if (typeof result?.text !== 'string') {
      const reason = kind === 'local' && typeof result?.error === 'string'
        ? ': ' + result.error.slice(0, 160) : ''
      throw failure('unavailable', reason
        ? 'Transcription service rejected audio: ' +
          localAudioError(reason.slice(2), api)
        : 'Transcription service returned no transcript')
    }
    const text = result.text.trim()
    // whisper.cpp segments often include newlines and indentation that are
    // formatting artifacts, not dictated paragraph commands. Preserve words
    // and punctuation while letting the editor own any intentional breaks.
    return whisper ? text.replace(/\s+/g, ' ') : text
  }

  async function transcribeFile(file, options = {}) {
    if (!fileAvailable || !file || !file.size || file.size > maxBytes ||
        typeof file.arrayBuffer !== 'function') {
      throw failure('audio-file', 'Choose an audio file smaller than 30 MB')
    }
    return requestTranscription(file, String(file.name || 'audio.wav'),
      settings(), options)
  }

  return {
    id,
    label: kind === 'local' ? 'Local API' : 'Custom API',
    simulation: false,
    // Batch providers produce their one transcript during explicit Stop.
    timeouts: { start: 10000, result: 0, stop: 120000 },
    capabilities: {
      local: kind === 'local', sendsAudio: true, interim: false,
      available, permission: 'microphone', file: fileAvailable,
    },
    transcribeFile,
    readSignal() { return activeSignal?.readSignal() ?? null },
    create(context = {}) {
      if (!available) throw failure('unavailable',
        'This browser cannot record audio for a model endpoint')
      let stream = null
      let recorder = null
      let chunks = []
      let stopped = null
      let stopPromise = null
      let disposed = false
      let sent = false
      let captureError = null
      let signalMonitor = null
      const id = `audio-api-${++sequence}`
      const signal = context.signal
      const acquisition = new AbortController()

      function trackEnded() {
        if (disposed || acquisition.signal.aborted) return
        context.onError?.({ code: 'audio-capture',
          reason: 'Microphone disconnected or became unavailable' })
        cancel()
      }

      function release() {
        if (activeSignal === signalMonitor) activeSignal = null
        signalMonitor?.dispose()
        signalMonitor = null
        for (const track of stream?.getTracks?.() || []) {
          track.removeEventListener?.('ended', trackEnded)
          try { track.stop() } catch {}
        }
        stream = null
      }

      function cancel() {
        acquisition.abort()
        disposed = true
        try {
          if (recorder?.state !== 'inactive') recorder?.stop()
        } catch {}
        release()
        chunks = []
      }

      signal?.addEventListener?.('abort', cancel, { once: true })
      if (signal?.aborted) cancel()

      async function start() {
        if (disposed || acquisition.signal.aborted) return
        const config = settings()
        transcriptionUrl(config.endpoint, kind,
          kind === 'local' ? config.api : 'openai')
        if (!String(config.model || '').trim()) {
          throw failure('model-missing', 'Set a model ID in Models')
        }
        let granted
        try {
          granted = await microphone.acquire({ audio: true }, {
            signal: acquisition.signal,
            captureSignal: context.captureSignal || acquisition.signal,
          })
        } catch (cause) {
          if (acquisition.signal.aborted) return
          const denied = ['NotAllowedError', 'SecurityError']
            .includes(cause?.name)
          const code = denied ? 'permission-denied'
            : cause?.name === 'NotSupportedError' ? 'unavailable'
              : 'audio-capture'
          throw failure(code, denied
            ? 'Microphone permission denied' : 'Microphone unavailable')
        }
        if (disposed || signal?.aborted) {
          for (const track of granted?.getTracks?.() || []) track.stop()
          return
        }
        stream = granted
        for (const track of stream.getTracks?.() || []) {
          track.addEventListener?.('ended', trackEnded, { once: true })
        }
        try {
          recorder = new Recorder(stream)
          signalMonitor = createAudioSignal(stream, scope)
          activeSignal = signalMonitor
        } catch {
          release()
          throw failure('audio-capture', 'Microphone recorder unavailable')
        }
        stopped = new Promise(resolve => {
          recorder.ondataavailable = event => {
            if (!event.data?.size || disposed) return
            chunks.push(event.data)
            if (chunks.reduce((size, part) => size + part.size, 0) >
                maxBytes) {
              captureError = failure('audio-capture',
                'Recording exceeded the model upload limit')
              context.onError?.({ code: captureError.code,
                reason: captureError.message })
              cancel()
              resolve()
            }
          }
          recorder.onerror = () => {
            captureError = failure('audio-capture',
              'Microphone recording failed')
            context.onError?.({ code: captureError.code,
              reason: captureError.message })
            cancel()
            resolve()
          }
          recorder.onstop = resolve
        })
        try { recorder.start(1000) } catch {
          release()
          throw failure('audio-capture', 'Microphone recorder failed to start')
        }
        context.onStart?.()
      }

      async function stop() {
        acquisition.abort()
        if (stopPromise) return stopPromise
        stopPromise = (async () => {
          if (!recorder || disposed) return
          try {
            if (recorder.state !== 'inactive') recorder.stop()
            release()
            await stopped
            if (disposed || signal?.aborted || sent) return
            if (captureError) throw captureError
            const config = settings()
            const mime = recorder.mimeType || 'audio/webm'
            const type = mime.includes('mp4') ? 'mp4'
              : mime.includes('ogg') ? 'ogg' : 'webm'
            const blob = new Blob(chunks, { type: mime })
            chunks = []
            if (!blob.size) throw failure('audio-capture',
              'No recorded audio was available')
            const text = await requestTranscription(blob, 'speech.' + type,
              config, { signal })
            if (!disposed && !signal?.aborted && text) {
              sent = true
              context.onEvent?.({ type: 'final', id, text })
            }
          } catch (error) {
            if (!disposed && !signal?.aborted) {
              context.onError?.({
                code: error.code || 'unavailable',
                reason: error.message,
              })
            }
          } finally {
            release()
            chunks = []
          }
        })()
        return stopPromise
      }

      return {
        start, stop,
        dispose() {
          signal?.removeEventListener?.('abort', cancel)
          cancel()
        },
      }
    },
  }
}

export { createAudioApiProvider, transcriptionUrl }
