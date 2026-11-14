// adapters/recognition/whistle/file-transcribe.js

import { resample } from './capture.js'

const chunkSeconds = 24
const maxFileBytes = 60 * 1024 * 1024
const maxDurationSeconds = 10 * 60

function audioFileError(message) {
  const error = new Error(message)
  error.code = 'audio-file'
  return error
}

function checkAborted(signal) {
  if (signal?.aborted) {
    const error = audioFileError('File transcription cancelled')
    error.name = 'AbortError'
    throw error
  }
}

function monoChunk(audio, start, end) {
  const length = end - start
  const mono = new Float32Array(length)
  for (let channel = 0; channel < audio.numberOfChannels; channel++) {
    const samples = audio.getChannelData(channel)
    for (let i = 0; i < length; i++)
      mono[i] += samples[start + i] / audio.numberOfChannels
  }
  for (let i = 0; i < length; i++)
    mono[i] = Math.max(-1, Math.min(1, mono[i]))
  return mono
}

async function transcribeWhistleFile(file, {
  scope = globalThis, language = '', keywords = [],
  createRuntime, signal, onProgress = () => {}, onDiagnostic = null,
} = {}) {
  if (!file || typeof file.arrayBuffer !== 'function' ||
      !file.size || file.size > maxFileBytes) {
    throw audioFileError('Choose an audio file smaller than 60 MB')
  }
  const AudioContext = scope.AudioContext || scope.webkitAudioContext
  if (typeof AudioContext !== 'function' ||
      typeof createRuntime !== 'function') {
    throw audioFileError('Audio file decoding is unavailable')
  }
  checkAborted(signal)
  const context = new AudioContext()
  let runtime
  let released = false
  const cancel = () => {
    if (!runtime || released) return
    released = true
    void runtime.dispose()
  }
  signal?.addEventListener?.('abort', cancel, { once: true })
  try {
    onProgress({ phase: 'reading', completed: 0, total: 0 })
    const encoded = await file.arrayBuffer()
    checkAborted(signal)
    onProgress({ phase: 'decoding', completed: 0, total: 0 })
    const audio = await context.decodeAudioData(encoded)
    checkAborted(signal)
    if (!Number.isFinite(audio.sampleRate) || audio.sampleRate < 8000 ||
        audio.sampleRate > 96000 || !audio.length ||
        !audio.numberOfChannels || audio.numberOfChannels > 8 ||
        audio.length / audio.sampleRate > maxDurationSeconds) {
      throw audioFileError('Unsupported audio file or duration over 10 minutes')
    }
    const step = Math.floor(chunkSeconds * audio.sampleRate)
    const total = Math.ceil(audio.length / step)
    runtime = createRuntime({
      onProgress: progress => {
        if (signal?.aborted) return
        if (progress?.phase === 'assets') {
          onProgress({
            phase: 'loading', completed: 0, total,
            loadedBytes: progress.loadedBytes,
            totalBytes: progress.totalBytes,
          })
        } else if (progress?.phase === 'initializing') {
          onProgress({ phase: 'initializing', completed: 0, total })
        }
      },
    })
    onProgress({ phase: 'loading', completed: 0, total })
    await runtime.load()
    const fragments = []
    for (let index = 0; index < total; index++) {
      checkAborted(signal)
      onProgress({ phase: 'transcribing', completed: index, total })
      const start = index * step
      const end = Math.min(audio.length, start + step)
      const started = onDiagnostic ? performance.now() : 0
      const mono = monoChunk(audio, start, end)
      const pcm = resample(mono, audio.sampleRate)
      mono.fill(0)
      const prepared = onDiagnostic ? performance.now() : 0
      try {
        const result = await runtime.refine(pcm, language,
          'file-chunk-' + (index + 1), keywords)
        checkAborted(signal)
        if (onDiagnostic) {
          try {
            onDiagnostic({
              phase: 'file',
              sampleRate: audio.sampleRate,
              audioMs: pcm.length / 16,
              resampleMs: prepared - started,
              requestMs: performance.now() - prepared,
              inferenceMs: result?.inferenceMs,
              textChars: result?.text?.length,
              signalRmsPpm: Math.sqrt(pcm.reduce(
                (sum, sample) => sum + sample * sample, 0
              ) / pcm.length) * 1000000,
              wasmMemoryBytes: result?.wasmMemoryBytes,
            })
          } catch {}
        }
        if (result?.text?.trim()) fragments.push(result.text.trim())
      } finally {
        pcm.fill(0)
      }
      onProgress({ phase: 'transcribing', completed: index + 1, total })
    }
    return fragments.join(' ').trim()
  } finally {
    signal?.removeEventListener?.('abort', cancel)
    if (runtime && !released)
      await Promise.resolve(runtime.dispose()).catch(() => {})
    await Promise.resolve(context.close?.()).catch(() => {})
  }
}

export {
  transcribeWhistleFile, monoChunk, chunkSeconds, maxFileBytes,
}
