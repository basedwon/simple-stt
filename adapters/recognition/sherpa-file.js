// adapters/recognition/sherpa-file.js

import { connection, TranscriptProtocol } from './streaming-protocol.js'
import { monoChunk, maxFileBytes } from './whistle/file-transcribe.js'
import { resample } from './whistle/capture.js'

const maxSeconds = 600
const frameSamples = 1600

function cancelled() {
  return Object.assign(new Error('File transcription cancelled'), {
    name: 'AbortError', code: 'audio-file',
  })
}

export async function transcribeSherpaFile(file, {
  scope = globalThis, endpoint, signal, beforeStart,
  onProgress = () => {},
} = {}) {
  if (!file?.size || file.size > maxFileBytes ||
      typeof file.arrayBuffer !== 'function') {
    throw new Error('Choose an audio file smaller than 60 MB')
  }
  const AudioContext = scope.AudioContext || scope.webkitAudioContext
  if (!AudioContext || !scope.WebSocket)
    throw new Error('Audio file decoding is unavailable')
  const check = () => { if (signal?.aborted) throw cancelled() }
  check()
  const settings = connection({ id: 'sherpa', endpoint })
  const context = new AudioContext()
  try {
    onProgress({ phase: 'reading', completed: 0, total: 0 })
    const encoded = await file.arrayBuffer()
    check()
    onProgress({ phase: 'decoding', completed: 0, total: 0 })
    const audio = await context.decodeAudioData(encoded)
    check()
    if (!Number.isInteger(audio.sampleRate) || audio.sampleRate < 8000 ||
        audio.sampleRate > 96000 || !audio.length ||
        !audio.numberOfChannels || audio.numberOfChannels > 8 ||
        audio.length / audio.sampleRate > maxSeconds) {
      throw new Error('Unsupported audio file or duration over 10 minutes')
    }
    const step = 24 * audio.sampleRate
    const total = Math.ceil(audio.length / step)
    onProgress({ phase: 'requesting', completed: 0, total: 0 })
    await beforeStart?.()
    check()
    return await new Promise((resolve, reject) => {
      const socket = new scope.WebSocket(settings.url)
      const fragments = []
      let timer, settled = false, ending = false
      const finish = (error, text) => {
        if (settled) return
        settled = true
        scope.clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
        try { socket.close() } catch {}
        if (error) reject(error)
        else resolve(text)
      }
      const abort = () => finish(cancelled())
      const watchdog = () => {
        scope.clearTimeout(timer)
        timer = scope.setTimeout(() => finish(new Error(
          'Sherpa file recognition did not respond')), 60000)
      }
      const protocol = new TranscriptProtocol('sherpa', (type, _, text) => {
        if (type === 'final' && text.trim()) fragments.push(text.trim())
      }, () => {
        if (!ending) return finish(new Error('Sherpa ended before all audio'))
        onProgress({ phase: 'transcribing', completed: total, total })
        finish(null, fragments.join(' '))
      })
      signal?.addEventListener('abort', abort, { once: true })
      socket.onmessage = event => {
        if (settled) return
        watchdog()
        try { protocol.receive(event.data) } catch (error) { finish(error) }
      }
      socket.onerror = () => finish(new Error('Sherpa connection failed'))
      socket.onclose = event => finish(new Error(event?.code === 1013
        ? 'Sherpa is busy. Stop other dictation first.'
        : 'Sherpa closed before confirming file transcription'))
      socket.onopen = async () => {
        try {
          for (let index = 0; index < total && !settled; index++) {
            check()
            onProgress({ phase: 'requesting', completed: 0, total: 0 })
            const start = index * step
            const mono = monoChunk(audio, start,
              Math.min(audio.length, start + step))
            let pcm
            try {
              pcm = resample(mono, audio.sampleRate)
              for (let offset = 0; offset < pcm.length; offset += frameSamples) {
                // Bound outstanding browser sends; the server receives the
                // same PCM frames as microphone recognition.
                while (!settled && socket.bufferedAmount > 64000) {
                  await new Promise(r => scope.setTimeout(r, 10))
                }
                if (settled) return
                check()
                socket.send(settings.encode(pcm.subarray(offset,
                  offset + frameSamples)))
              }
            } finally { mono.fill(0); pcm?.fill(0) }
          }
          if (!settled) {
            ending = true
            onProgress({ phase: 'receiving', completed: 0, total: 0 })
            socket.send(settings.end)
          }
        } catch (error) { finish(error) }
      }
      watchdog()
      if (signal?.aborted) abort()
    })
  } finally {
    await Promise.resolve(context.close?.()).catch(() => {})
  }
}
